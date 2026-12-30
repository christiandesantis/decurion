'use strict';

/** Acting on a session: stop, park, finish, wake and message it. */

const fs = require('node:fs');
const path = require('node:path');

const harness = require('../harness');
const { Failure } = require('../util/errors');
const { readJson, writeJsonAtomic } = require('../util/files');
const { requireBackground, resolve } = require('./find');
const { expandHome, roots } = require('./folders');
const { abilities, elsewhere } = require('./list');
const { markFile, markWoken, renameHint, sleepFields, snapshotName } = require('./state');

const STOP_WAIT_MIN_MS = 3000; // a session stopping itself waits at least this long
const STOP_WAIT_MAX_MS = 180000; // and at most this long for its reply to finish
const VERIFY_WAIT_MS = 10000; // how long --verify looks for the message in the receiver's transcript

/** A session's row as it is once it has been stopped, or marked and stopped. */
function stoppedRow(h, s, cls, claim, mark = null) {
  const at = new Date(h.now()).toISOString();
  return {
    ...s,
    running: false,
    pid: null,
    status: null,
    waitingFor: null,
    rc: false,
    class: cls,
    elsewhere: [],
    can: abilities({ ...s.can, message: false, stop: false, wake: s.can.attach }),
    sleep: sleepFields({ claim, since: at, cause: 'killed', state: s.state, needs: s.needs, mark }),
  };
}

/** Stop a background session (its conversation is kept). */
function stop(h, query, opts = {}) {
  const t = resolve(h, query, opts);
  const s = t.session;
  requireBackground(s, 'agents stops');
  if (!s.running) return { ...t, stopped: false, note: 'it was not running' };
  const failed = harness.stopBackground(h, t.root, s.id);
  if (failed) throw new Failure(failed);
  return { ...t, session: stoppedRow(h, s, 'stopped-by-hand', 'stopped by hand'), stopped: true };
}

/**
 * Put a mark on a background session, then stop it: `parked` (with an optional
 * handoff file, which must exist on this host, and note) or `done`. Only `agents` reads the
 * mark; nothing is written into Claude Code's files. A session stopping itself (`self`) is
 * stopped by a detached process once its reply has finished (see stopWhenIdle), so the
 * command returns at once and the reply is not cut off.
 * @param {{ query: string, account?: string, mark: 'parked'|'done', note?: string, handoff?: string, self?: boolean }} req
 */
function markAndStop(h, req) {
  if (!['parked', 'done'].includes(req.mark)) throw new Failure(`unknown mark ${req.mark}`, 'usage');
  const t = resolve(h, req.query, req);
  const s = t.session;
  const verb = req.mark === 'parked' ? 'park' : 'done';
  requireBackground(s, `agents ${verb} marks and stops`);
  let handoff = null;
  if (req.handoff) {
    handoff = path.resolve(expandHome(h, String(req.handoff)));
    if (!fs.existsSync(handoff)) throw new Failure(`no handoff file ${handoff} on this host`, 'not-found');
  }
  const root = roots(h).find((r) => r.account === t.root.account);
  const mark = {
    mark: req.mark,
    at: new Date(h.now()).toISOString(),
    id: s.id,
    sessionId: s.sessionId,
    name: s.name,
    account: root.account,
    cwd: s.cwd,
    handoff,
    note: req.note ? String(req.note) : null,
  };
  writeJsonAtomic(markFile(h, root.account, s.id), mark);
  const after = () => stoppedRow(h, s, req.mark, req.mark, mark);
  if (!s.running)
    return { ...t, session: after(), mark, stopped: false, stopsLater: false, note: 'it was already asleep' };
  if (req.self) {
    // Only a session here can stop itself. A host this was sent to has no file to run again (lib/reach/bundle.js).
    if (!__dirname) throw new Failure('a session can stop itself only on its own host', 'refused');
    const job = Buffer.from(
      JSON.stringify({ op: 'stopWhenIdle', query: s.id, account: root.account, since: h.now() }),
    ).toString('base64');
    h.spawnDetached(
      process.execPath,
      ['-e', `require(${JSON.stringify(path.join(__dirname, 'index.js'))}).cli([${JSON.stringify(job)}])`],
      { env: harness.rootEnv(h, root), cwd: h.home },
    );
    return { ...t, mark, stopped: false, stopsLater: true };
  }
  const failed = harness.stopBackground(h, root, s.id);
  if (failed) throw new Failure(`marked ${req.mark}, but ${failed}`);
  return { ...t, session: after(), mark, stopped: true, stopsLater: false };
}

/**
 * Stop a session once its reply has finished: wait at least STOP_WAIT_MIN_MS, then until its
 * registry entry says idle with a status newer than the request, at most STOP_WAIT_MAX_MS,
 * then `claude stop`. Run by the detached process markAndStop starts; logs to park.log.
 * @param {{ query: string, account: string, since?: number, minMs?: number, maxMs?: number }} req
 */
function stopWhenIdle(h, req) {
  const root = roots(h).find((r) => r.account === req.account);
  if (!root) throw new Failure(`no account ${req.account} on this host`, 'refused');
  const since = req.since || h.now();
  const minUntil = since + (req.minMs === undefined ? STOP_WAIT_MIN_MS : req.minMs);
  const maxUntil = since + (req.maxMs === undefined ? STOP_WAIT_MAX_MS : req.maxMs);
  let result;
  for (;;) {
    const now = h.now();
    const e = harness.registry(root).find((x) => x.id === req.query && h.isLiveNow(x.pid));
    if (!e) {
      result = { stopped: false, why: 'it had already ended' };
      break;
    }
    const idle = e.status === 'idle' && !(e.statusAt !== null && e.statusAt < since);
    if ((now >= minUntil && idle) || now >= maxUntil) {
      const error = harness.stopBackground(h, root, req.query);
      result = { stopped: !error, why: idle ? 'its reply finished' : 'it was still busy at the longest wait', error };
      break;
    }
    h.sleep(1000);
  }
  try {
    fs.mkdirSync(h.stateDir, { recursive: true });
    fs.appendFileSync(
      path.join(h.stateDir, 'park.log'),
      `${new Date(h.now()).toISOString()} ${root.account} ${req.query}: ${result.stopped ? 'stopped' : 'not stopped'}, ${result.why}${result.error ? ` (${result.error})` : ''}\n`,
    );
  } catch {}
  return result;
}

/**
 * Wake a sleeping background session without attaching: `claude respawn <id>` on its root,
 * which keeps its session id and Remote Control link, then wait for the link as `start` does.
 * A mark on it is noted as woken. A running session is left alone.
 * @param {{ query: string, account?: string, waitMs?: number }} req
 */
function wake(h, req) {
  const t = resolve(h, req.query, req);
  const s = t.session;
  requireBackground(s, 'agents wake respawns');
  if (!s.running && s.wontOpen) throw new Failure(`refused: ${s.name || s.id} ${s.wontOpen}`, 'refused');
  const root = roots(h).find((r) => r.account === t.root.account);
  if (!s.running) harness.requireLogin(h, root);
  const before = harness.jobState(root, s.id) || {};
  const oldLink = harness.savedLink(before) || s.link || null;
  if (s.running)
    return {
      ...t,
      woken: false,
      note: 'it is already running',
      link: s.link || oldLink,
      oldLink,
      sameLink: true,
      sessionId: s.sessionId,
      sameSession: true,
      notes: [],
    };
  // The respawn names it from its job alone; the last snapshot saw the name it ran under.
  const lostName = before.name ? null : snapshotName(readJson(path.join(h.stateDir, 'running.json')), root, s.id);
  const [bin, ...args] = harness.respawnArgv(h, s.id);
  const r = h.exec(bin, args, { env: harness.rootEnv(h, root), cwd: h.home, timeout: 90000 });
  if (r.code !== 0) throw new Failure(`claude respawn ${s.id} failed: ${harness.lastLine(r)}`);
  markWoken(h, root.account, s.id);
  let link = null;
  let sessionId = null;
  // One that never had a link only has to come back; one that had it gets time to reconnect.
  const until =
    h.now() +
    (req.waitMs === undefined ? (oldLink ? harness.RC_LINK_WAIT_MS : harness.SESSION_ID_WAIT_MS) : req.waitMs);
  for (;;) {
    const e = harness.registry(root).find((x) => x.id === s.id && h.isLiveNow(x.pid));
    if (e) sessionId = e.sessionId || sessionId;
    if (e && e.link) link = e.link;
    // It can register under another id for a moment, before it takes up its conversation.
    const back = sessionId && (!s.sessionId || sessionId === s.sessionId);
    if ((back && (link || !oldLink)) || h.now() >= until) break;
    h.sleep(500);
  }
  const notes = [];
  if (!link && oldLink) notes.push('no Remote Control link yet; `agents ls` shows it once it connects');
  if (lostName) notes.push(renameHint(s.id, null, lostName));
  const reg = harness.registry(root).find((e) => e.id === s.id && h.isLiveNow(e.pid));
  const row = {
    ...s,
    running: true,
    status: 'idle',
    class: 'running',
    sleep: null,
    rc: Boolean(link),
    link: link || oldLink,
    sessionId: sessionId || s.sessionId,
    elsewhere: elsewhere(link),
    can: abilities({ ...s.can, message: !harness.inboxProblem(h, root, reg), stop: true, wake: false }),
  };
  if (row.sessionId !== s.sessionId) row.key = `${root.account}/${row.sessionId}`;
  return {
    ...t,
    session: row,
    woken: true,
    link,
    oldLink,
    sameLink: link === oldLink,
    sessionId: row.sessionId,
    sameSession: row.sessionId === s.sessionId,
    notes,
  };
}

/**
 * Deliver a cross-session message to a live session on this host, as Claude Code's own
 * SendMessage does: one JSON line (the frame the caller built) written to the socket the
 * session's registry entry names, then closed; on Windows that is a named pipe, and a line with
 * its key goes first (see harness.pipeAuth). Refused for a session that is asleep, has no
 * socket, speaks another peer protocol, or is the sender itself. With `verify`, waits a few
 * seconds for the message's id to show up in the session's transcript.
 * @param {{ query: string, account?: string, frame: object, selfSocket?: string, verify?: boolean, waitMs?: number }} req
 */
async function send(h, req) {
  const t = resolve(h, req.query, req);
  const s = t.session;
  const who = `${s.name || s.id || s.sessionId} (${t.root.account} account)`;
  if (s.found) throw new Failure(`refused: ${who} has ended, so nothing is listening`, 'refused');
  if (!s.running) {
    throw new Failure(
      `refused: ${who} is asleep, so nothing is listening; wake it with agents wake ${s.id} (or agents open ${s.id}), then send again`,
      'refused',
    );
  }
  const root = roots(h).find((r) => r.account === t.root.account);
  const reg = harness.registry(root).find((e) => e.pid === s.pid);
  const problem = harness.inboxProblem(h, root, reg, req.selfSocket);
  if (problem) throw new Failure(`refused: ${who} ${problem}`, 'refused');
  const frame = req.frame || {};
  try {
    await harness.deliver(h, root, reg, frame);
  } catch (e) {
    throw new Failure(`could not deliver to ${who} through ${reg.socket}: ${e.message}`);
  }
  const mode = harness.lastPermissionMode(
    harness.transcriptFile(root, s, s.kind === 'background' ? harness.jobState(root, s.id) : null),
  );
  const out = {
    session: s,
    root: t.root,
    socket: reg.socket,
    msgId: frame.msg_id || null,
    receiverMode: mode,
    seen: null,
  };
  if (req.verify) {
    const until = h.now() + (req.waitMs === undefined ? VERIFY_WAIT_MS : req.waitMs);
    out.seen = false;
    for (;;) {
      const file = harness.transcriptFile(root, s, s.kind === 'background' ? harness.jobState(root, s.id) : null);
      if (harness.hasMessage(file, frame.msg_id)) {
        out.seen = true;
        break;
      }
      if (h.now() >= until) break;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  return out;
}

module.exports = { stop, markAndStop, stopWhenIdle, wake, send };
