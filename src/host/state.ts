/**
 * What `agents` itself remembers of sessions, in its state folder: marks (parked, done), each
 * session's last event, and which ones ran when it was last looked. An older or newer version may
 * have written these files, so what cannot be read is left out.
 */

import path from 'node:path';

import * as harness from '../harness/index.ts';
import type { Classified, Lifecycle, LogPosition, Mark, RootRef, SessionClass, Sleep } from '../harness/index.ts';
import type { SessionEvent } from '../harness/index.ts';
import { readJson, writeJsonAtomic } from '../util/files.ts';
import { count, either, errorText, fields, isFields, isNumber, isText, items } from '../util/unknown.ts';
import { oneOf, shape, text, type Guard } from '../util/unknown.ts';
import { DEFAULT_ACCOUNT } from './config.ts';
import type { Host } from './context.ts';
import { roots } from './folders.ts';
import type { Answers } from './protocol.ts';

const isUnfinished = oneOf(harness.UNFINISHED);

/** Whether a session is of a class that may still have work left: any that sleeps and is not parked or done. */
export function unfinished(s: { class?: SessionClass | null }): boolean {
  return isUnfinished(s.class);
}

/** The name an account has in the state folder. The default one keeps its own when the config calls it something else, so that its marks stay. */
function stateName(h: Host, account: string): string {
  return account === h.config.defaultAccount ? DEFAULT_ACCOUNT : account;
}

/** The ids, short and whole, of the sessions of an account that have a process. */
export function liveIds(h: Host, root: RootRef): Set<string> {
  const live = harness.registry(root).filter((e) => h.isLive(e.pid));
  return new Set(live.flatMap((e) => [e.id, e.sessionId]).filter((id) => id !== null));
}

function lifecycleFile(h: Host, root: RootRef): string {
  return path.join(h.stateDir, 'lifecycle', `${stateName(h, root.account)}.json`);
}

const isLogPosition: Guard<LogPosition> = shape({ ino: isNumber, headLen: isNumber, head: isText, offset: isNumber });
const isShutdown = shape({ cause: isText, at: isText });
const isSessionEvent: Guard<SessionEvent> = either(
  either(
    shape({ event: oneOf(['started', 'killed']), at: isText }),
    shape({ event: oneOf(['ended']), at: isText, reason: isText }),
  ),
  either(
    shape({ event: oneOf(['retired']), at: isText, cause: isText, idle: isText }),
    shape({ event: oneOf(['killed-by-shutdown']), at: isText, cause: isText }),
  ),
);

/** A lifecycle record as it was saved. Without the events the log has to be read from its start again. */
function lifecycleIn(saved: unknown): Lifecycle {
  const { log, shutdown, sessions } = fields(saved);
  if (!isFields(sessions)) return { log: null, shutdown: null, sessions: {} };
  const rec: Lifecycle = {
    log: isLogPosition(log) ? log : null,
    shutdown: isShutdown(shutdown) ? shutdown : null,
    sessions: {},
  };
  for (const [id, event] of Object.entries(sessions)) if (isSessionEvent(event)) rec.sessions[id] = event;
  return rec;
}

/**
 * A root's lifecycle record: what `agents snapshot` saved, plus the log lines written since,
 * so it is current. With `save` the result is written back and sessions whose job folder is
 * gone are dropped from it.
 */
export function lifecycle(h: Host, root: RootRef, { save = false } = {}): Lifecycle {
  const file = lifecycleFile(h, root);
  const rec = lifecycleIn(readJson(file));
  harness.updateEvents(root, rec);
  if (save) {
    const kept = new Set(harness.jobIds(root));
    rec.sessions = Object.fromEntries(Object.entries(rec.sessions).filter(([id]) => kept.has(id)));
    rec.savedAt = new Date(h.now()).toISOString();
    writeJsonAtomic(file, rec);
  }
  return rec;
}

/** A root's lifecycle record for reading only; an empty one when the log or the record cannot be read. */
export function safeLifecycle(h: Host, root: RootRef): Lifecycle {
  try {
    return lifecycle(h, root);
  } catch {
    return { log: null, shutdown: null, sessions: {} };
  }
}

/** What the 5-minute snapshot records of the supervisors' logs, root by root; never throws, a root that fails is reported. */
export function recordLifecycle(h: Host): Answers['snapshot']['lifecycle'] {
  const out: Answers['snapshot']['lifecycle'] = [];
  try {
    for (const root of roots(h)) {
      try {
        out.push({
          account: root.account,
          sessions: Object.keys(lifecycle(h, root, { save: true }).sessions).length,
        });
      } catch (e) {
        out.push({ account: root.account, error: errorText(e) });
      }
    }
  } catch (e) {
    out.push({ error: errorText(e) });
  }
  return out;
}

/** A mark as it is kept, with the session it is on. */
export interface StoredMark extends Mark {
  id: string;
  sessionId: string | null;
  name: string | null;
  account: string;
  cwd: string | null;
}

const isMarkName = oneOf(harness.MARKS);

export function markFile(h: Host, account: string, id: string): string {
  return path.join(h.stateDir, 'marks', stateName(h, account), `${id}.json`);
}

/** The mark on a session (`parked` or `done`), kept by `agents` on this host; null when none. */
export function readMark(h: Host, account: string, id: string | null): StoredMark | null {
  if (!id || !/^[0-9a-f]{6,}$/.test(id)) return null;
  return markIn(readJson(markFile(h, account, id)), account, id);
}

/** What a mark's file says; null for one that this version does not know. */
export function markIn(saved: unknown, account: string, id: string): StoredMark | null {
  const m = fields(saved);
  const { mark } = m;
  const at = text(m.at);
  if (!isMarkName(mark) || at === null) return null;
  return {
    mark,
    at,
    id,
    sessionId: text(m.sessionId),
    name: text(m.name),
    account,
    cwd: text(m.cwd),
    handoff: text(m.handoff),
    note: text(m.note),
    auto: m.auto === true,
    wokenAt: text(m.wokenAt),
  };
}

/** Keep a mark. That it was set by itself, or its session woken, is in the file only when it is so. */
export function saveMark(h: Host, mark: StoredMark): void {
  const { auto, wokenAt, ...rest } = mark;
  writeJsonAtomic(markFile(h, mark.account, mark.id), {
    ...rest,
    ...(auto ? { auto } : {}),
    ...(wokenAt ? { wokenAt } : {}),
  });
}

/** Note on a session's mark that it was woken through `agents`, so the mark no longer counts; its handoff stays readable. */
export function markWoken(h: Host, account: string, id: string): StoredMark | null {
  const mark = readMark(h, account, id);
  if (!mark || mark.wokenAt) return mark;
  mark.wokenAt = new Date(h.now()).toISOString();
  saveMark(h, mark);
  return mark;
}

/** What `ls` carries for a sleeping session: its class's details, the mark cut to what a reader needs. */
export function sleepFields(c: Omit<Classified, 'class'>): Sleep {
  const { claim, since, cause, state, needs, mark: m } = c;
  const mark = m && { mark: m.mark, at: m.at, handoff: m.handoff, note: m.note, wokenAt: m.wokenAt, auto: m.auto };
  return { claim, since, cause, state, needs, mark };
}

/** Which sessions ran, account by account, when it was last looked. */
export interface Snapshot {
  savedAt: number;
  roots: Record<string, { id: string; sessionId: string | null; name: string | null }[]>; // the background ones, by config folder
  others: Record<string, string[]>; // the conversations of all the rest
}

export function snapshotFile(h: Host): string {
  return path.join(h.stateDir, 'running.json');
}

export function readSnapshot(h: Host): Snapshot | null {
  const saved = readJson(snapshotFile(h));
  if (!isFields(saved)) return null;
  const snap: Snapshot = { savedAt: count(saved.savedAt) ?? 0, roots: {}, others: {} };
  for (const [dir, list] of Object.entries(fields(saved.others)))
    snap.others[dir] = items(list).flatMap((id) => text(id) ?? []);
  for (const [dir, list] of Object.entries(fields(saved.roots)))
    snap.roots[dir] = items(list)
      .map(fields)
      .flatMap((e) => {
        const id = text(e.id);
        return id ? [{ id, sessionId: text(e.sessionId), name: text(e.name) }] : [];
      });
  return snap;
}

const RESTARTS_KEPT = 20;

/** A start of this machine, and the conversations that ran shortly before it and did not come back by themselves. */
export interface Restart {
  at: number;
  roots: Record<string, string[]>; // by config folder
}

function restartsFile(h: Host): string {
  return path.join(h.stateDir, 'restarts.json');
}

/** The starts of this machine that were noted, the latest first. */
export function readRestarts(h: Host): Restart[] {
  return items(fields(readJson(restartsFile(h))).restarts)
    .map(fields)
    .flatMap((r) => {
      const at = count(r.at);
      if (at === null) return [];
      const roots: Restart['roots'] = {};
      for (const [dir, ids] of Object.entries(fields(r.roots))) roots[dir] = items(ids).flatMap((id) => text(id) ?? []);
      return [{ at, roots }];
    });
}

/** Note what ran before this start of the machine and is no background session, which nothing brings back. */
export function noteRestart(h: Host, at: number, before: Snapshot | null): void {
  if (!before || before.savedAt >= at || !Object.values(before.others).some((ids) => ids.length)) return;
  const known = readRestarts(h).filter((r) => r.at < at - 1000 || r.at > at + 1000);
  writeJsonAtomic(restartsFile(h), { restarts: [{ at, roots: before.others }, ...known].slice(0, RESTARTS_KEPT) });
}

/**
 * The name the last snapshot saw a background session run under on a root, or null. A session
 * that already came back nameless runs under its id, which is no name.
 */
export function snapshotName(snap: Snapshot | null, root: RootRef, id: string): string | null {
  const name = snap?.roots[root.dir]?.find((x) => x.id === id)?.name;
  return name && name !== id ? name : null;
}

/** What to say when a background job keeps no name, or another one, so a restart shows it under that instead. */
export function renameHint(id: string, stored: string | null, name: string): string {
  return `its background job keeps ${stored ? `the name ${stored}` : 'no name'}, so a restart shows it as ${stored ?? id}, not ${name}; to fix that: agents open ${id}, then /rename ${name}`;
}
