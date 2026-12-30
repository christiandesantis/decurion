'use strict';

/**
 * Every session of this host as one kind of row, with its key, where it comes from and what can be
 * done with it.
 */

const harness = require('../harness');
const { roots } = require('./folders');
const { readMark, safeLifecycle, sleepFields } = require('./state');

/**
 * What can be done with a session from here. This is what the commands go by too, so a program
 * that shows only what is true here never offers something that is then refused.
 *
 * | ability | the command |
 * |---|---|
 * | read | `summary`, `search`, `read` |
 * | message | `send`, as another session's words |
 * | attach | `open`, in a terminal |
 * | prompt, answer | typing the person's own words, or the answer to a question, in that terminal |
 * | stop | `stop`, `park` and `done` ending its process |
 * | wake | `wake` |
 */
function abilities({ read = false, message = false, attach = false, stop = false, wake = false } = {}) {
  return { read, message, prompt: attach, answer: attach, attach, stop, wake };
}

/** Where else a session can be reached than through `agents`. */
function elsewhere(link) {
  return link ? [{ where: 'remote-control', link }] : [];
}

/**
 * Give each row of an account its `key`: account and conversation, to which the caller puts its
 * name for the host. A conversation that is open twice has two rows. The background session, or
 * else the process that came first, has the plain key, and any other adds its pid.
 */
function setKeys(rows) {
  const taken = new Set();
  const first = [...rows].sort(
    (a, b) =>
      Number(b.kind === 'background') - Number(a.kind === 'background') || (a.startedAt || 0) - (b.startedAt || 0),
  );
  for (const s of first.filter((x) => x.sessionId)) {
    const plain = `${s.account}/${s.sessionId}`;
    s.key = taken.has(plain) ? `${plain}+${s.pid || s.id}` : plain;
    taken.add(plain);
  }
  return rows;
}

/**
 * One account's sessions as Claude Code lists them, with stale pids dropped (an exited
 * interactive session goes; a background session stays, as not running), where each comes from
 * and its Remote Control from the registry, and each background session's class. `lastMessage`
 * adds the end of each conversation, `subagents` the subagents of the running sessions, `ended`
 * the conversations that Claude Code no longer lists (see endedRows).
 * @param {{ lastMessage?: boolean, subagents?: boolean, ended?: boolean }} [extra]
 */
function listRoot(h, root, extra = {}) {
  const entries = harness.listed(h, root);
  const reg0 = harness.registry(root);
  const byPid = new Map(reg0.map((e) => [e.pid, e]));
  // A conversation a live process holds (open in a terminal, say) is not asleep, whatever its old job says.
  const holders = reg0.filter((e) => e.sessionId && h.isLive(e.pid));
  const rows = [];
  let rec = null;
  for (const e of entries) {
    const background = e.kind === 'background';
    const live = Boolean(e.pid) && h.isLive(e.pid);
    if (e.pid && !live && !background) continue;
    const reg = live ? byPid.get(e.pid) : null;
    // Its own process can take a moment to end after it is no longer listed, and is no other holder.
    const held =
      background && !live && holders.some((x) => x.sessionId === e.sessionId && !(x.background && x.id === e.id));
    const st = background ? harness.jobState(root, e.id) : null;
    let sleepInfo = null;
    if (background && !live && !held) {
      // The log is read once per account, and only when a session there is asleep.
      rec = rec || safeLifecycle(h, root);
      sleepInfo = harness.classify(
        { kind: 'background', running: false, state: e.state },
        { ev: e.id ? rec.sessions[e.id] : null, st, mark: readMark(h, root.account, e.id) },
      );
    }
    const waitingFor = live ? e.waitingFor || null : null;
    const row = {
      account: root.account,
      id: e.id || null,
      sessionId: e.sessionId || null,
      name: e.name || null,
      key: null,
      kind: background ? 'background' : 'interactive',
      origin: background ? 'background' : reg ? reg.origin : 'unknown',
      running: background ? live : true,
      pid: live ? e.pid : null,
      status: live ? e.status || null : null,
      state: e.state || null,
      waitingFor,
      needs:
        live && (e.state === 'blocked' || e.status === 'waiting')
          ? (st && (st.needs || st.detail)) || waitingFor
          : (sleepInfo && sleepInfo.needs) || null,
      cwd: e.cwd || null,
      startedAt: e.startedAt || null,
      rc: Boolean(reg && reg.link),
      link: reg ? reg.link : harness.savedLink(st),
      job: harness.jobFields(st),
      class: background ? (live || held ? 'running' : sleepInfo.class) : null,
      heldElsewhere: held,
      sleep: sleepInfo ? sleepFields(sleepInfo) : null,
      found: false,
    };
    const transcript = harness.transcriptFile(root, row, st);
    row.wontOpen = background ? harness.wontOpen(row, st, transcript) : null;
    row.elsewhere = elsewhere(row.rc && row.link);
    row.can = abilities({
      read: Boolean(transcript),
      message: live && !harness.inboxProblem(h, root, reg, harness.selfSocket(h.env)),
      attach: background && !row.wontOpen,
      stop: background && live,
      wake: background && !live && !row.wontOpen,
    });
    if (extra.lastMessage) row.lastMessage = row.sessionId ? harness.lastMessage(transcript) : null;
    if (extra.subagents) row.subagents = row.running ? harness.subagents(transcript, row, reg && reg.startedAt) : [];
    rows.push(row);
  }
  if (extra.ended) rows.push(...endedRows(root, rows, extra));
  return setKeys(rows);
}

function safeRows(h, root) {
  try {
    return listRoot(h, root);
  } catch {
    return [];
  }
}

/** The row of a session that started a moment ago and that Claude Code does not list yet. */
function newRow(root, id, dir) {
  return {
    account: root.account,
    id,
    sessionId: null,
    name: null,
    kind: 'background',
    running: true,
    pid: null,
    status: null,
    state: null,
    waitingFor: null,
    needs: null,
    cwd: dir,
    startedAt: null,
    rc: false,
    link: null,
    job: null,
    class: 'running',
    heldElsewhere: false,
    sleep: null,
    key: null,
    origin: 'background',
    found: false,
    wontOpen: null,
    elsewhere: [],
    can: abilities({ attach: true, stop: true }),
  };
}

/** The row of a conversation that only its transcript tells of; null for a transcript nothing was said in. */
function endedRow(root, sessionId, file, extra = {}) {
  const facts = harness.transcriptFacts(file);
  if (!facts) return null;
  const { origin, name, cwd, startedAt, endedAt } = facts;
  return {
    account: root.account,
    id: null,
    sessionId,
    name,
    key: `${root.account}/${sessionId}`,
    kind: origin === 'background' ? 'background' : 'interactive',
    origin,
    running: false,
    pid: null,
    status: null,
    state: null,
    waitingFor: null,
    needs: null,
    cwd,
    startedAt,
    rc: false,
    link: null,
    job: null,
    class: null,
    heldElsewhere: false,
    sleep: { claim: 'ended', since: endedAt, cause: null, state: null, needs: null, mark: null },
    found: true,
    wontOpen: null,
    elsewhere: [],
    can: abilities({ read: true }),
    ...(extra.lastMessage ? { lastMessage: harness.lastMessage(file) } : {}),
    ...(extra.subagents ? { subagents: [] } : {}),
  };
}

/** The conversations of an account that ended and that no row is about, the latest first. */
function endedRows(root, rows, extra) {
  const listed = new Set(rows.map((s) => s.sessionId));
  return [...harness.transcripts(root)]
    .filter(([id]) => !listed.has(id))
    .map(([id, file]) => endedRow(root, id, file, extra))
    .filter(Boolean)
    .sort((a, b) => String(b.sleep.since).localeCompare(String(a.sleep.since)));
}

/** Every session on every account of this host; an account that fails is reported, not fatal. */
function list(h, extra = {}) {
  harness.requireProgram(h);
  const rs = roots(h);
  const sessions = [];
  const errors = [];
  for (const root of rs) {
    try {
      sessions.push(...listRoot(h, root, extra));
    } catch (e) {
      errors.push({ account: root.account, error: e.message });
    }
  }
  return {
    home: h.home,
    platform: h.platform,
    program: h.program,
    roots: rs.map((r) => ({ account: r.account, dir: r.dir, plain: r.plain })),
    sessions,
    errors,
  };
}

module.exports = { abilities, elsewhere, safeRows, newRow, endedRow, list };
