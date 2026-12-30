/** The log of its supervisor, and what that says of why a session sleeps. */

import fs from 'node:fs';
import path from 'node:path';

import { isoOrNull, toMs } from '../../util/text.ts';
import type {
  Classified,
  JobState,
  Kind,
  Lifecycle,
  LogPosition,
  Mark,
  Reason,
  RootRef,
  SessionClass,
  SessionEvent,
  Sleep,
} from '../types.ts';

const LOG_READ_MAX = 4 * 1024 * 1024; // the most of a supervisor log read at once; older lines are skipped
const LOG_HEAD_BYTES = 64; // the log's first bytes, compared to tell a rotated or rewritten log from a grown one
const SHUTDOWN_KILL_WINDOW_MS = 60000; // a supervisor kills its workers moments after it logs its shutdown

/** The supervisor's log of an account. */
function logFile(root: RootRef): string {
  return path.join(root.dir, 'daemon.log');
}

/** What one line of the log says. */
type LogEvent =
  | { at: string; kind: 'shutdown'; cause: string }
  | { at: string; kind: 'supervisor-start' }
  | { at: string; kind: 'retire'; id: string; cause: string; idle: string }
  | { at: string; kind: 'settled'; id: string; reason: string }
  | { at: string; kind: 'started'; id: string };

/**
 * One line of a root's `daemon.log` as a lifecycle event, or null for a line that is not one:
 * `[ts] [supervisor] shutting down (cause=x, ...)`, a supervisor start, and the `[bg]` lines
 * `bg retire <id>: <cause>, idle <N>[, ...]`, `bg settled <id> (<reason>)` and
 * `bg claimed|claimed-spare|spawned <id>`. The format is Claude Code's own and may change.
 */
export function parseLogLine(line: string): LogEvent | null {
  const [, at, who, msg] = /^\[([^\]]+)\] \[(\w+)\] (.*)$/.exec(line) ?? [];
  if (at === undefined || msg === undefined) return null;
  if (who === 'supervisor') {
    const [, cause] = /^shutting down \(cause=([^,)\s]+)/.exec(msg) ?? [];
    if (cause !== undefined) return { at, kind: 'shutdown', cause };
    return /daemon start|^workers=/.test(msg) ? { at, kind: 'supervisor-start' } : null;
  }
  if (who !== 'bg') return null;
  const [, retired, why, idle] = /^bg retire ([0-9a-f]{6,}): ([A-Za-z-]+), idle ([^,\s]+)/.exec(msg) ?? [];
  if (retired !== undefined && why !== undefined && idle !== undefined)
    return { at, kind: 'retire', id: retired, cause: why, idle };
  const [, settled, reason] = /^bg settled ([0-9a-f]{6,}) \(([^)]*)\)/.exec(msg) ?? [];
  if (settled !== undefined && reason !== undefined) return { at, kind: 'settled', id: settled, reason };
  const [, started] = /^bg (?:claimed-spare|claimed|spawned) ([0-9a-f]{6,})/.exec(msg) ?? [];
  return started === undefined ? null : { at, kind: 'started', id: started };
}

/**
 * Fold one event into a root's record, which keeps each session's last lifecycle event:
 * `started`, `retired` (with its cause and idle time), `killed` (`claude stop`),
 * `killed-by-shutdown` (a kill within moments of a supervisor's shutdown line, with its cause)
 * or `ended` (it settled some other way). The settle that follows a retire stays part of the
 * retire. Folding the same lines twice gives the same record.
 */
export function applyLogEvent(rec: Lifecycle, e: LogEvent): void {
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
  const prev = rec.sessions[e.id];
  const last = prev?.event === 'started' ? prev.at : prev?.startedAt;
  const start = last === undefined ? {} : { startedAt: last };
  if (e.kind === 'retire') {
    rec.sessions[e.id] = { event: 'retired', at: e.at, cause: e.cause, idle: e.idle, ...start };
    return;
  }
  if (e.reason === 'killed') {
    const sd = rec.shutdown;
    const gap = sd ? Date.parse(e.at) - Date.parse(sd.at) : NaN;
    rec.sessions[e.id] =
      sd && gap >= 0 && gap <= SHUTDOWN_KILL_WINDOW_MS
        ? { event: 'killed-by-shutdown', at: e.at, cause: sd.cause, ...start }
        : { event: 'killed', at: e.at, ...start };
    return;
  }
  if (prev?.event === 'retired') {
    prev.settled = e.reason;
    return;
  }
  rec.sessions[e.id] = { event: 'ended', at: e.at, reason: e.reason, ...start };
}

/**
 * The whole lines a log gained since `saved` (`{ ino, head, headLen, offset }`), and where the
 * next read starts. A log that was replaced, truncated or rewritten (another inode, a size
 * below the offset, or other first bytes) is read from its start; more than LOG_READ_MAX is
 * cut to its tail. A last line still being written is left for the next read. Null when the
 * log does not exist.
 */
export function readLogSince(
  file: string,
  saved: LogPosition | null,
): { text: string; log: LogPosition; reset: boolean } | null {
  let fd: number;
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
    const same = saved?.ino === st.ino && saved.head === head && saved.offset <= st.size;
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
      reset: Boolean(saved?.offset && !same),
    };
  } finally {
    fs.closeSync(fd);
  }
}

const REASON_OF: Record<Exclude<SessionClass, 'running'>, Reason> = {
  parked: 'stopped',
  done: 'finished',
  'asleep-says-finished': 'finished',
  'asleep-waiting-for-you': 'asked',
  'asleep-stuck': 'interrupted',
  interrupted: 'interrupted',
  'stopped-by-hand': 'stopped',
  'asleep-other': 'unknown',
};

/** The class of a sleeping session in the words that fit any kind of session. */
export function reasonOf(c: Pick<Classified, 'class' | 'state' | 'needs'>): Reason {
  if (c.class === 'running') return 'unknown';
  // Claude Code calls it blocked too when it only waits for the next prompt.
  if (c.class === 'asleep-waiting-for-you' && !c.needs) return 'idle';
  const why = REASON_OF[c.class];
  return why === 'unknown' && c.state === 'failed' ? 'failed' : why;
}

const STARTING_MS = 10000; // from the line in the log until the session has a process that is listed

const OVER = new Set(['done', 'failed', 'stopped']); // the states of a job that has come to an end

/** Whether a session began or woke a moment ago, so that it only has no process yet. */
export function starting(ev: SessionEvent | null | undefined, state: string | null, now: number): boolean {
  return ev?.event === 'started' && now - toMs(ev.at) < STARTING_MS && !OVER.has(state ?? '');
}

/** Whether a mark still holds: not woken through `agents`, and the session has not started again since. */
export function markHolds(mark: Mark | null, ev: SessionEvent | null | undefined): mark is Mark {
  if (!mark || mark.wokenAt) return false;
  const started = ev?.event === 'started' ? ev.at : ev?.startedAt;
  return !(started !== undefined && Date.parse(started) > Date.parse(mark.at));
}

interface Asleep {
  running: boolean;
  state?: string | null;
}

interface Facts {
  ev?: SessionEvent | null | undefined;
  st?: Pick<JobState, 'state' | 'needs' | 'updatedAt' | 'reapedAt'> | null;
  mark?: Mark | null;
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
 * | stopped-by-hand | killed with no shutdown (`claude stop`), or state `stopped` with no event since it started |
 * | asleep-says-finished | retired with cause `settled` and state `done` |
 * | asleep-other | anything else: another retire cause, an end from outside, no record |
 *
 * Null for any other session.
 */
export function classify(s: Asleep & { kind: 'background' }, facts?: Facts): Classified;
export function classify(s: Asleep & { kind: Kind }, facts?: Facts): Classified | null;
export function classify(s: Asleep & { kind: Kind }, { ev = null, st = null, mark = null }: Facts = {}) {
  if (s.kind !== 'background') return null;
  const state = st?.state ?? s.state ?? null;
  const base = { state, needs: st?.needs ?? null, mark };
  if (s.running) return { class: 'running', claim: 'running', since: null, cause: null, ...base };
  const evAt = ev ? toMs(ev.at) : NaN;
  const updated = st ? toMs(st.updatedAt) : NaN;
  const sinceEv = isoOrNull(Number.isFinite(evAt) ? evAt : updated);
  const out = (cls: SessionClass, claim: string, cause: string | null, since = sinceEv): Classified => ({
    class: cls,
    claim,
    since,
    cause,
    ...base,
  });
  if (markHolds(mark, ev)) return out(mark.mark, mark.mark, null, mark.at);
  const reaped = st?.reapedAt ?? null;
  if (reaped !== null && !(evAt > reaped)) return out('interrupted', 'interrupted', 'reaped', isoOrNull(reaped));
  if (ev?.event === 'killed-by-shutdown') return out('interrupted', 'interrupted', `supervisor shutdown (${ev.cause})`);
  // Claude Code notes this in the job before it ends the process, and in its log a moment after that.
  if (ev?.event === 'started' && state === 'stopped')
    return out('stopped-by-hand', 'stopped by hand', 'killed', isoOrNull(Number.isFinite(updated) ? updated : evAt));
  if (ev?.event === 'started')
    return out(
      'interrupted',
      'interrupted',
      'its supervisor ended',
      isoOrNull(Math.max(evAt, Number.isFinite(updated) ? updated : -Infinity)),
    );
  const retired = ev?.event === 'retired' ? ev.cause : null;
  if (state === 'blocked' || base.needs || retired === 'idle-prompt')
    return out('asleep-waiting-for-you', 'waiting for you', retired ?? ev?.event ?? state);
  if (retired === 'abandoned-stale') return out('asleep-stuck', 'stuck', retired);
  if (ev?.event === 'killed' || (!ev && state === 'stopped'))
    return out('stopped-by-hand', 'stopped by hand', 'killed');
  if (retired === 'settled' && state === 'done') return out('asleep-says-finished', 'says finished', retired);
  if (retired) return out('asleep-other', `retired (${retired}${state ? `, ${state}` : ''})`, retired);
  if (ev?.event === 'ended') return out('asleep-other', `ended (${ev.reason})`, ev.reason);
  return out('asleep-other', 'no record', null);
}

/** What `ls` carries for a sleeping session: its class's details, the mark cut to what a reader needs. */
export function sleepFields(c: Omit<Classified, 'class'>): Sleep {
  const { claim, since, cause, state, needs, mark: m } = c;
  const mark = m && { mark: m.mark, at: m.at, handoff: m.handoff, note: m.note, wokenAt: m.wokenAt, auto: m.auto };
  return { claim, since, cause, state, needs, mark };
}

/** Bring a record of each session's last event up to date with what the log gained since. */
export function updateEvents(root: RootRef, rec: Lifecycle): void {
  const read = readLogSince(logFile(root), rec.log);
  if (!read) return;
  for (const line of read.text.split(/\r?\n/)) {
    const e = parseLogLine(line);
    if (e) applyLogEvent(rec, e);
  }
  rec.log = read.log;
}
