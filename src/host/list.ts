/**
 * Every session of this host, whatever harness keeps it, each with its key and, where it is known, the
 * restart of this machine that ended it.
 */

import { harnesses, harnessOf, USUAL } from '../harness/index.ts';
import type { Found, Harness, HarnessId, Root, Sessions } from '../harness/index.ts';
import { isoOrNull, toMs } from '../util/text.ts';
import { errorText } from '../util/unknown.ts';
import type { Host } from './context.ts';
import { rootRef, roots } from './folders.ts';
import type { AccountError, Answers, Asked, LocalKey, Row } from './protocol.ts';
import { readMark, readRestarts, readSnapshot, snapshotName, type Restart } from './state.ts';

/** Do something with the sessions of an account, which are let go of afterwards. */
export async function withSessions<T>(h: Host, root: Root, use: (sessions: Sessions) => T | Promise<T>): Promise<T> {
  const sessions = await harnessOf(root).open(h, root, {
    mark: (id) => readMark(h, root.account, id),
    name: (id) => snapshotName(readSnapshot(h), root, id),
  });
  try {
    return await use(sessions);
  } finally {
    sessions.close();
  }
}

/**
 * Give each row of an account its `key`: account and conversation, to which the caller puts its
 * name for the host. A conversation that is open twice has two rows. The background session, or
 * else the process that came first, has the plain key, and any other adds its pid.
 */
export function withKeys(found: readonly Found[]): Row[] {
  const rows: Row[] = found.map(({ former, ...s }) => ({
    ...s,
    key: null,
    formerKey: former ? `${s.account}/${former}` : null,
  }));
  const taken = new Set<string>();
  const first = [...rows].sort(
    (a, b) =>
      Number(b.kind === 'background') - Number(a.kind === 'background') || (a.startedAt ?? 0) - (b.startedAt ?? 0),
  );
  for (const s of first) {
    if (!s.sessionId) continue;
    const plain: LocalKey = `${s.account}/${s.sessionId}`;
    s.key = taken.has(plain) ? `${plain}+${s.pid ?? s.id}` : plain;
    taken.add(plain);
  }
  return rows;
}

/** The start of this machine that ended a conversation: it ran shortly before, and nothing was said in it since. */
function restartOf(restarts: readonly Restart[], root: Root, s: Found): string | null {
  const said = toMs(s.since);
  const ended = restarts.findLast((r) => r.at > said && r.roots[root.dir]?.includes(s.sessionId ?? ''));
  return ended ? isoOrNull(ended.at) : null;
}

/** The rows of an account from what its harness found. */
export function rowsOf(h: Host, root: Root, found: readonly Found[]): Row[] {
  const restarts = found.some((s) => s.found) ? readRestarts(h) : [];
  return withKeys(found).map((s) => {
    const since = s.found ? restartOf(restarts, root, s) : null;
    return since ? { ...s, rest: { state: 'ended', why: 'restart', since }, since } : s;
  });
}

/** The harnesses that this host has accounts of; the usual one always, so that it is missed when it is not there. */
export function harnessesHere(h: Host): Harness[] {
  const used = new Set<HarnessId>([USUAL, ...roots(h).map((r) => r.harness)]);
  return harnesses.filter((x) => used.has(x.id));
}

/** What tells the sessions of a host apart from one list to the next. A background one keeps its short id while its conversation, and so its key, is not known yet. */
export function rowId(s: Pick<Row, 'account' | 'id' | 'sessionId'> & { key: string | null }): string {
  return s.id ? `${s.account} ${s.id}` : (s.key ?? `${s.account} ${s.sessionId}`);
}

/** Every session on every account of this host; an account that fails is reported, not fatal. */
export async function list(h: Host, extra: Asked['list'] = {}): Promise<Answers['list']> {
  for (const harness of harnessesHere(h)) harness.require(h);
  const rs = roots(h);
  const sessions: Row[] = [];
  const errors: AccountError[] = [];
  for (const root of rs) {
    try {
      sessions.push(...rowsOf(h, root, await withSessions(h, root, (all) => all.list(extra))));
    } catch (e) {
      errors.push({ account: root.account, error: errorText(e) });
    }
  }
  return { home: h.home, platform: h.platform, roots: rs.map(rootRef), sessions, errors };
}
