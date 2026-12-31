/** Acting on a session: stop, park, finish, wake and message it. */

import fs from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';

import * as harness from '../harness/index.ts';
import type { Mark, SessionClass } from '../harness/index.ts';
import { Failure } from '../util/errors.ts';
import { isInstalled, partOf } from '../util/parts.ts';
import { errorText } from '../util/unknown.ts';
import type { Host } from './context.ts';
import { backgroundId, resolve } from './find.ts';
import { accountOf, expandHome, roots } from './folders.ts';
import { abilities, elsewhere } from './list.ts';
import type { Answers, Asked, Request, Row } from './protocol.ts';
import { markWoken, readSnapshot, renameHint, saveMark, sleepFields, snapshotName, type StoredMark } from './state.ts';

const STOP_WAIT_MIN_MS = 3000; // a session stopping itself waits at least this long
const STOP_WAIT_MAX_MS = 180000; // and at most this long for its reply to finish
const VERIFY_WAIT_MS = 10000; // how long --verify looks for the message in the receiver's transcript

/** A session's row as it is once it has been stopped, or marked and stopped. */
function stoppedRow(h: Host, s: Row, cls: SessionClass, claim: string, mark: Mark | null = null): Row {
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
    rest: { state: 'asleep', why: harness.reasonOf({ class: cls, state: s.state }), since: at },
    since: at,
  };
}

/** Stop a background session (its conversation is kept). */
export function stop(h: Host, req: Asked['stop']): Answers['stop'] {
  const t = resolve(h, req.query, req);
  const id = backgroundId(t.session, 'agents stops');
  if (!t.session.running) return { ...t, stopped: false, note: 'it was not running' };
  const failed = harness.stopBackground(h, t.root, id);
  if (failed) throw new Failure(failed);
  return { ...t, session: stoppedRow(h, t.session, 'stopped-by-hand', 'stopped by hand'), stopped: true };
}

/**
 * Put a mark on a background session, then stop it: `parked` (with an optional
 * handoff file, which must exist on this host, and note) or `done`. Only `agents` reads the
 * mark; nothing is written into Claude Code's files. A session stopping itself (`self`) is
 * stopped by a detached process once its reply has finished (see stopWhenIdle), so the
 * command returns at once and the reply is not cut off.
 */
export function markAndStop(h: Host, req: Asked['mark']): Answers['mark'] {
  const t = resolve(h, req.query, req);
  const s = t.session;
  const id = backgroundId(s, `agents ${req.mark === 'parked' ? 'park' : 'done'} marks and stops`);
  const handoff = req.handoff ? path.resolve(expandHome(h, req.handoff)) : null;
  if (handoff && !fs.existsSync(handoff)) throw new Failure(`no handoff file ${handoff} on this host`, 'not-found');
  const root = accountOf(h, t);
  const mark: StoredMark = {
    mark: req.mark,
    at: new Date(h.now()).toISOString(),
    id,
    sessionId: s.sessionId,
    name: s.name,
    account: root.account,
    cwd: s.cwd,
    handoff,
    note: req.note || null,
    auto: false,
    wokenAt: null,
  };
  saveMark(h, mark);
  if (s.running && req.self) {
    // Only a session here can stop itself. A host this was sent to has no file to run again (src/reach/bundle.ts).
    if (!isInstalled()) throw new Failure('a session can stop itself only on its own host', 'refused');
    const job: Request<'stopWhenIdle'> = { op: 'stopWhenIdle', query: id, account: root.account, since: h.now() };
    const packed = Buffer.from(JSON.stringify(job)).toString('base64');
    h.spawnDetached(process.execPath, [partOf('remote.cjs'), packed], {
      env: harness.rootEnv(h, root),
      cwd: h.home,
    });
    return { ...t, mark, stopped: false, stopsLater: true };
  }
  const failed = s.running ? harness.stopBackground(h, root, id) : null;
  if (failed) throw new Failure(`marked ${req.mark}, but ${failed}`);
  return {
    ...t,
    session: stoppedRow(h, s, req.mark, req.mark, mark),
    mark,
    stopped: s.running,
    stopsLater: false,
    ...(s.running ? {} : { note: 'it was already asleep' }),
  };
}

/**
 * Stop a session once its reply has finished: wait at least STOP_WAIT_MIN_MS, then until its
 * registry entry says idle with a status newer than the request, at most STOP_WAIT_MAX_MS,
 * then `claude stop`. Run by the detached process markAndStop starts; logs to park.log.
 */
export function stopWhenIdle(h: Host, req: Asked['stopWhenIdle']): Answers['stopWhenIdle'] {
  const root = roots(h).find((r) => r.account === req.account);
  if (!root) throw new Failure(`no account ${req.account} on this host`, 'refused');
  const { since = h.now(), minMs = STOP_WAIT_MIN_MS, maxMs = STOP_WAIT_MAX_MS } = req;
  const look = (): Answers['stopWhenIdle'] | null => {
    const now = h.now();
    const e = harness.registry(root).find((x) => x.id === req.query && h.isLiveNow(x.pid));
    if (!e) return { stopped: false, why: 'it had already ended' };
    const idle = e.status === 'idle' && !(e.statusAt !== null && e.statusAt < since);
    if (!(now >= since + minMs && idle) && now < since + maxMs) return null;
    const error = harness.stopBackground(h, root, req.query);
    return { stopped: !error, why: idle ? 'its reply finished' : 'it was still busy at the longest wait', error };
  };
  let result = look();
  while (!result) {
    h.sleep(1000);
    result = look();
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
 */
export function wake(h: Host, req: Asked['wake']): Answers['wake'] {
  const t = resolve(h, req.query, req);
  const s = t.session;
  const id = backgroundId(s, 'agents wake respawns');
  if (!s.running && s.wontOpen) throw new Failure(`refused: ${s.name ?? id} ${s.wontOpen}`, 'refused');
  const root = accountOf(h, t);
  if (!s.running) harness.requireLogin(h, root);
  const before = harness.jobState(root, id);
  const oldLink = before?.link ?? s.link;
  if (s.running)
    return {
      ...t,
      woken: false,
      note: 'it is already running',
      link: s.link ?? oldLink,
      oldLink,
      sameLink: true,
      sessionId: s.sessionId,
      sameSession: true,
      notes: [],
    };
  // The respawn names it from its job alone; the last snapshot saw the name it ran under.
  const lostName = before?.name ? null : snapshotName(readSnapshot(h), root, id);
  const [bin, ...args] = harness.respawnArgv(h, id);
  const r = h.exec(bin, args, { env: harness.rootEnv(h, root), cwd: h.home, timeout: 90000 });
  if (r.code !== 0) throw new Failure(`claude respawn ${id} failed: ${harness.lastLine(r)}`);
  markWoken(h, root.account, id);
  const registered = () => harness.registry(root).find((x) => x.id === id && h.isLiveNow(x.pid));
  let link: string | null = null;
  let sessionId: string | null = null;
  // One that never had a link only has to come back; one that had it gets time to reconnect.
  const until = h.now() + (req.waitMs ?? (oldLink ? harness.RC_LINK_WAIT_MS : harness.SESSION_ID_WAIT_MS));
  for (;;) {
    const e = registered();
    sessionId = e?.sessionId ?? sessionId;
    link = e?.link ?? link;
    // It can register under another id for a moment, before it takes up its conversation.
    const back = sessionId && (!s.sessionId || sessionId === s.sessionId);
    if ((back && (link || !oldLink)) || h.now() >= until) break;
    h.sleep(500);
  }
  const notes: string[] = [];
  if (!link && oldLink) notes.push('no Remote Control link yet; `agents ls` shows it once it connects');
  if (lostName) notes.push(renameHint(id, null, lostName));
  const now = sessionId ?? s.sessionId;
  const row: Row = {
    ...s,
    key: now === s.sessionId ? s.key : `${root.account}/${now}`,
    running: true,
    status: 'idle',
    class: 'running',
    sleep: null,
    rest: null,
    since: new Date(h.now()).toISOString(),
    rc: link !== null,
    link: link ?? oldLink,
    sessionId: now,
    elsewhere: elsewhere(link),
    can: abilities({ ...s.can, message: !harness.inboxProblem(h, root, registered()), stop: true, wake: false }),
  };
  return {
    ...t,
    session: row,
    woken: true,
    link,
    oldLink,
    sameLink: link === oldLink,
    sessionId: now,
    sameSession: now === s.sessionId,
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
 */
export async function send(h: Host, req: Asked['send']): Promise<Answers['send']> {
  const t = resolve(h, req.query, req);
  const s = t.session;
  const who = `${s.name ?? s.id ?? s.sessionId} (${t.root.account} account)`;
  if (s.found) throw new Failure(`refused: ${who} has ended, so nothing is listening`, 'refused');
  if (!s.running) {
    throw new Failure(
      `refused: ${who} is asleep, so nothing is listening; wake it with agents wake ${s.id} (or agents open ${s.id}), then send again`,
      'refused',
    );
  }
  const root = accountOf(h, t);
  const reg = harness.registry(root).find((e) => e.pid === s.pid);
  const problem = harness.inboxProblem(h, root, reg, req.selfSocket);
  if (problem || !reg?.socket) throw new Failure(`refused: ${who} ${problem}`, 'refused');
  try {
    await harness.deliver(h, root, reg, req.frame);
  } catch (e) {
    throw new Failure(`could not deliver to ${who} through ${reg.socket}: ${errorText(e)}`);
  }
  const transcript = () =>
    harness.transcriptFile(root, s, s.kind === 'background' ? harness.jobState(root, s.id) : null);
  return {
    session: s,
    root: t.root,
    socket: reg.socket,
    msgId: req.frame.msg_id,
    receiverMode: harness.lastPermissionMode(transcript()),
    seen: req.verify ? await seen(h, transcript, req.frame.msg_id, req.waitMs) : null,
  };
}

/** Whether a message shows up in a conversation before the time is over. */
async function seen(h: Host, transcript: () => string | null, msgId: string, waitMs = VERIFY_WAIT_MS) {
  const until = h.now() + waitMs;
  for (;;) {
    if (harness.hasMessage(transcript(), msgId)) return true;
    if (h.now() >= until) return false;
    await setTimeout(500);
  }
}
