/**
 * What `agents` itself remembers of sessions, in its state folder: marks (parked, done), and which ones ran
 * when it was last looked. An older or newer version may
 * have written these files, so what cannot be read is left out.
 */

import path from 'node:path';

import { MARKS, UNFINISHED } from '../harness/index.ts';
import type { Mark, Ran, RootRef, SessionClass } from '../harness/index.ts';
import { readJson, writeJsonAtomic } from '../util/files.ts';
import { count, fields, isFields, items, oneOf, text } from '../util/unknown.ts';
import type { Host } from './context.ts';

const isUnfinished = oneOf(UNFINISHED);

/** Whether a session is of a class that may still have work left: any that sleeps and is not parked or done. */
export function unfinished(s: { class?: SessionClass | null }): boolean {
  return isUnfinished(s.class);
}

/** A mark as it is kept, with the session it is on. */
export interface StoredMark extends Mark {
  id: string;
  sessionId: string | null;
  name: string | null;
  account: string;
  cwd: string | null;
}

const isMarkName = oneOf(MARKS);

export function markFile(h: Host, account: string, id: string): string {
  return path.join(h.stateDir, 'marks', h.stateName(account), `${id}.json`);
}

/** The mark on a session (`parked` or `done`), kept by `agents` on this host; null when none. */
export function readMark(h: Host, account: string, id: string | null): StoredMark | null {
  if (!id || !/^[0-9a-f][0-9a-f-]{5,}$/.test(id)) return null;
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

/** Which sessions ran, account by account, when it was last looked. */
export interface Snapshot {
  savedAt: number;
  roots: Record<string, (Ran & { id: string })[]>; // those that can be brought back, by account folder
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
  roots: Record<string, string[]>; // by account folder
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
