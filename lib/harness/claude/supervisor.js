'use strict';

/** The log of its supervisor, and what that says of why a session sleeps. */

const fs = require('node:fs');
const path = require('node:path');

const { isoOrNull, toMs } = require('../../util/text');

const LOG_READ_MAX = 4 * 1024 * 1024; // the most of a supervisor log read at once; older lines are skipped
const LOG_HEAD_BYTES = 64; // the log's first bytes, compared to tell a rotated or rewritten log from a grown one
const SHUTDOWN_KILL_WINDOW_MS = 60000; // a supervisor kills its workers moments after it logs its shutdown
const REAPED_KEYS = ['deadEpochReapedAt', 'reapedMidWorkAt', 'reapedUnsettledAt'];

/** The supervisor's log of an account. */
function logFile(root) {
  return path.join(root.dir, 'daemon.log');
}

/**
 * One line of a root's `daemon.log` as a lifecycle event, or null for a line that is not one:
 * `[ts] [supervisor] shutting down (cause=x, ...)`, a supervisor start, and the `[bg]` lines
 * `bg retire <id>: <cause>, idle <N>[, ...]`, `bg settled <id> (<reason>)` and
 * `bg claimed|claimed-spare|spawned <id>`. The format is Claude Code's own and may change.
 */
function parseLogLine(line) {
  const m = /^\[([^\]]+)\] \[(\w+)\] (.*)$/.exec(line);
  if (!m) return null;
  const [, at, who, msg] = m;
  if (who === 'supervisor') {
    const sd = /^shutting down \(cause=([^,)\s]+)/.exec(msg);
    if (sd) return { at, kind: 'shutdown', cause: sd[1] };
    if (/daemon start|^workers=/.test(msg)) return { at, kind: 'supervisor-start' };
    return null;
  }
  if (who !== 'bg') return null;
  let x = /^bg retire ([0-9a-f]{6,}): ([A-Za-z-]+), idle ([^,\s]+)/.exec(msg);
  if (x) return { at, kind: 'retire', id: x[1], cause: x[2], idle: x[3] };
  x = /^bg settled ([0-9a-f]{6,}) \(([^)]*)\)/.exec(msg);
  if (x) return { at, kind: 'settled', id: x[1], reason: x[2] };
  x = /^bg (?:claimed-spare|claimed|spawned) ([0-9a-f]{6,})/.exec(msg);
  if (x) return { at, kind: 'started', id: x[1] };
  return null;
}

/**
 * Fold one event into a root's record, which keeps each session's last lifecycle event:
 * `started`, `retired` (with its cause and idle time), `killed` (`claude stop`),
 * `killed-by-shutdown` (a kill within moments of a supervisor's shutdown line, with its cause)
 * or `ended` (it settled some other way). The settle that follows a retire stays part of the
 * retire. Folding the same lines twice gives the same record.
 */
function applyLogEvent(rec, e) {
  if (e.kind === 'shutdown') {
    rec.shutdown = { cause: e.cause, at: e.at };
    return;
  }
  if (e.kind === 'supervisor-start') {
    rec.shutdown = null;
    return;
  }
  if (e.kind === 'started') {
    // A claim means a supervisor is running again.
    rec.shutdown = null;
    rec.sessions[e.id] = { event: 'started', at: e.at };
    return;
  }
  if (e.kind === 'retire') {
    rec.sessions[e.id] = { event: 'retired', at: e.at, cause: e.cause, idle: e.idle };
    return;
  }
  if (e.reason === 'killed') {
    const sd = rec.shutdown;
    const gap = sd ? Date.parse(e.at) - Date.parse(sd.at) : NaN;
    rec.sessions[e.id] =
      gap >= 0 && gap <= SHUTDOWN_KILL_WINDOW_MS
        ? { event: 'killed-by-shutdown', at: e.at, cause: sd.cause }
        : { event: 'killed', at: e.at };
    return;
  }
  const prev = rec.sessions[e.id];
  if (prev && prev.event === 'retired') {
    prev.settled = e.reason;
    return;
  }
  rec.sessions[e.id] = { event: 'ended', at: e.at, reason: e.reason };
}

/**
 * The whole lines a log gained since `saved` (`{ ino, head, headLen, offset }`), and where the
 * next read starts. A log that was replaced, truncated or rewritten (another inode, a size
 * below the offset, or other first bytes) is read from its start; more than LOG_READ_MAX is
 * cut to its tail. A last line still being written is left for the next read. Null when the
 * log does not exist.
 */
function readLogSince(file, saved) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    const st = fs.fstatSync(fd);
    const headLen = saved && saved.headLen <= st.size ? saved.headLen : Math.min(LOG_HEAD_BYTES, st.size);
    const headBuf = Buffer.alloc(headLen);
    fs.readSync(fd, headBuf, 0, headLen, 0);
    const head = headBuf.toString('base64');
    const same = saved && saved.ino === st.ino && saved.head === head && saved.offset <= st.size;
    let start = same ? saved.offset : 0;
    let cut = false;
    if (st.size - start > LOG_READ_MAX) {
      start = st.size - LOG_READ_MAX;
      cut = true;
    }
    const buf = Buffer.alloc(st.size - start);
    if (buf.length) fs.readSync(fd, buf, 0, buf.length, start);
    const end = buf.lastIndexOf(0x0a) + 1;
    // A cut lands mid-line; that first part is not a line.
    const from = cut ? Math.min(end, buf.indexOf(0x0a) + 1) : 0;
    const fullHeadLen = Math.min(LOG_HEAD_BYTES, st.size);
    const next = { ino: st.ino, headLen, head, offset: start + end };
    // Once the log is long enough, keep the full head for later comparisons.
    if (headLen < fullHeadLen) {
      const b = Buffer.alloc(fullHeadLen);
      fs.readSync(fd, b, 0, fullHeadLen, 0);
      next.headLen = fullHeadLen;
      next.head = b.toString('base64');
    }
    return {
      text: buf.subarray(from, end).toString('utf8'),
      log: next,
      reset: Boolean(saved && saved.offset && !same),
    };
  } finally {
    fs.closeSync(fd);
  }
}

/** Whether a mark still holds: not woken through `agents`, and the session has not started again since. */
function markHolds(mark, ev) {
  if (!mark || mark.wokenAt || !['parked', 'done'].includes(mark.mark)) return false;
  return !(ev && ev.event === 'started' && Date.parse(ev.at) > Date.parse(mark.at));
}

/**
 * The class of a background session, from its live process, its mark, its last
 * lifecycle event and its job state. First match wins:
 *
 * | class | when |
 * |---|---|
 * | running | a live process |
 * | done, parked | a mark that holds |
 * | interrupted | reaped by Claude Code (a reaped marker newer than the last event), killed by a supervisor shutdown, or started with no settle and no process (its supervisor died) |
 * | asleep-waiting-for-you | state `blocked`, a question in `needs`, or retired with cause `idle-prompt` |
 * | asleep-stuck | retired with cause `abandoned-stale` |
 * | stopped-by-hand | killed with no shutdown (`claude stop`), or no event and state `stopped` |
 * | asleep-says-finished | retired with cause `settled` and state `done` |
 * | asleep-other | anything else: another retire cause, an end from outside, no record |
 *
 * @param {{ kind: string, running: boolean, state?: string }} s
 * @param {{ ev?: object|null, st?: object|null, mark?: object|null }} facts
 * @returns {{ class: string, claim: string, since: string|null, cause: string|null, state: string|null, needs: string|null, mark: object|null }|null}
 */
function classify(s, { ev = null, st = null, mark = null } = {}) {
  if (s.kind !== 'background') return null;
  const state = (st && st.state) || s.state || null;
  const base = { state, needs: (st && st.needs) || null, mark: mark || null };
  if (s.running) return { class: 'running', claim: 'running', since: null, cause: null, ...base };
  const evAt = ev ? toMs(ev.at) : NaN;
  const updated = st ? toMs(st.updatedAt) : NaN;
  const sinceEv = isoOrNull(Number.isFinite(evAt) ? evAt : updated);
  const out = (cls, claim, cause, since = sinceEv) => ({ class: cls, claim, since, cause, ...base });
  if (markHolds(mark, ev)) return out(mark.mark, mark.mark, null, mark.at);
  const reaped = Math.max(...REAPED_KEYS.map((k) => toMs(st && st[k])).filter(Number.isFinite));
  if (Number.isFinite(reaped) && !(evAt > reaped))
    return out('interrupted', 'interrupted', 'reaped', isoOrNull(reaped));
  if (ev && ev.event === 'killed-by-shutdown')
    return out('interrupted', 'interrupted', `supervisor shutdown (${ev.cause})`);
  if (ev && ev.event === 'started')
    return out(
      'interrupted',
      'interrupted',
      'its supervisor ended',
      isoOrNull(Math.max(evAt, Number.isFinite(updated) ? updated : -Infinity)),
    );
  const retired = ev && ev.event === 'retired' ? ev.cause : null;
  if (state === 'blocked' || base.needs || retired === 'idle-prompt')
    return out('asleep-waiting-for-you', 'waiting for you', retired || (ev && ev.event) || state);
  if (retired === 'abandoned-stale') return out('asleep-stuck', 'stuck', retired);
  if ((ev && ev.event === 'killed') || (!ev && state === 'stopped'))
    return out('stopped-by-hand', 'stopped by hand', 'killed');
  if (retired === 'settled' && state === 'done') return out('asleep-says-finished', 'says finished', retired);
  if (retired) return out('asleep-other', `retired (${retired}${state ? `, ${state}` : ''})`, retired);
  if (ev && ev.event === 'ended') return out('asleep-other', `ended (${ev.reason})`, ev.reason);
  return out('asleep-other', 'no record', null);
}

/** Bring a record of each session's last event up to date with what the log gained since. */
function updateEvents(root, rec) {
  const read = readLogSince(logFile(root), rec.log);
  if (!read) return;
  for (const line of read.text.split(/\r?\n/)) {
    const e = parseLogLine(line);
    if (e) applyLogEvent(rec, e);
  }
  rec.log = read.log;
}

module.exports = { updateEvents, parseLogLine, applyLogEvent, readLogSince, markHolds, classify };
