/** The one session that a key, an id or a name means, and why some cannot be opened or ended. */

import * as harness from '../harness/index.ts';
import type { Origin, Root } from '../harness/index.ts';
import { Failure } from '../util/errors.ts';
import type { Host } from './context.ts';
import { rootRef, roots } from './folders.ts';
import { endedRow, list } from './list.ts';
import type { Answers, Match, Row, Target } from './protocol.ts';
import { readRestarts } from './state.ts';

const WHOLE_ID = /^(?:([A-Za-z0-9][\w-]*)\/)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/; // of a conversation, or a key without its host

/** A conversation that ended, by its whole id or key; none for anything else, since a name could mean many. */
function endedById(h: Host, rs: readonly Root[], query: string, account?: string): Row[] {
  const [, on, sessionId] = WHOLE_ID.exec(query) ?? [];
  if (!sessionId) return [];
  return rs
    .filter((root) => (!account || root.account === account) && (!on || root.account === on))
    .flatMap((root) => {
      const file = harness.transcriptFile(root, { sessionId }, null);
      return (file && endedRow(root, sessionId, file, readRestarts(h))) || [];
    });
}

/** How a session was found: by its key or id, by its whole name, or by part of that. */
type By = Answers['find']['by'];

/** The rows of a list that a key, an id or a name can mean, and by which of these it was found (see find). */
export function matching(all: readonly Row[], q: string, account?: string): { by: By; hits: Row[] } {
  const sessions = account ? all.filter((s) => s.account === account) : all;
  const isId = (id: string | null) => id === q || (q.length >= 6 && (id?.startsWith(q) ?? false));
  const ways: [Exclude<By, null>, (s: Row) => boolean][] = [
    ['id', (s) => s.key === q],
    ['id', (s) => isId(s.id) || isId(s.sessionId)],
    ['name', (s) => s.name === q],
    ['part', (s) => s.name?.toLowerCase().includes(q.toLowerCase()) ?? false],
  ];
  for (const [by, means] of ways) {
    const hits = sessions.filter(means);
    if (hits.length) return { by, hits: withoutCopies(hits) };
  }
  return { by: null, hits: [] };
}

/** Copies of one conversation are one: its running background session, else any background one, else the first. */
function withoutCopies(hits: Row[]): Row[] {
  if (new Set(hits.map((s) => s.sessionId ?? s.id)).size !== 1) return hits;
  const background = hits.filter((s) => s.kind === 'background');
  const running = background.filter((s) => s.running);
  const one = (running.length === 1 ? running[0] : null) ?? background[0] ?? hits[0];
  return one ? [one] : [];
}

/**
 * The sessions a key, an id or a name can mean on this host, on one account when `account` is
 * given: a key (without its host) is exactly one; else an id or session id (or a prefix of one
 * from 6 characters), else an exact name, else part of a name, else the whole id of a
 * conversation that ended. Copies of one conversation collapse to one: a running background session
 * wins over its own stopped or interactive copies.
 */
export function find(
  h: Host,
  query: string,
  { account }: { account?: string | undefined } = {},
): Answers['find'] & { program: string; home: string } {
  if (!query) throw new Failure('a session name or id is needed', 'usage');
  const rs = roots(h);
  const { by, hits } = matching(list(h).sessions, query, account);
  const ended = by ? [] : endedById(h, rs, query, account);
  const matches = [...hits, ...ended].flatMap((session): Match[] => {
    const root = rs.find((r) => r.account === session.account);
    return root ? [{ session, root: rootRef(root) }] : [];
  });
  return { by: ended.length ? 'id' : by, matches, program: h.program, home: h.home };
}

/** Where a session comes from, or what Claude Code calls it when that is not known. */
export function originText(s: Pick<Row, 'origin' | 'kind'>): string {
  return s.origin === 'unknown' ? s.kind : s.origin;
}

/** One line per match, for a refusal that asks the caller to pick. */
function matchLines(matches: readonly Match[]): string {
  return matches
    .map((m) => {
      const s = m.session;
      const kind = `${originText(s)}${s.running ? '' : ', stopped'}`;
      return `  ${m.root.account}  ${s.name || '(unnamed)'}  ${s.id || (s.sessionId || '').slice(0, 8)}  ${kind}`;
    })
    .join('\n');
}

/** The one session a name or id means on this host (see find); refuses none or several. */
export function resolve(h: Host, query: string, opts: { account?: string | undefined } = {}): Target {
  const f = find(h, query, opts);
  const [match, another] = f.matches;
  if (!match)
    throw new Failure(
      `no session "${query}"${opts.account ? ` on the ${opts.account} account` : ''} on this host`,
      'not-found',
    );
  if (another) {
    throw new Failure(
      `"${query}" matches ${f.matches.length} sessions; give the id, or --account to pick an account:\n${matchLines(f.matches)}`,
      'ambiguous',
    );
  }
  return { ...match, program: f.program, home: f.home };
}

const WHOSE: Record<Origin, string> = {
  terminal: 'is open in a terminal, not a background session',
  desktop: 'belongs to the Claude Desktop app, not a background session',
  editor: 'is open in an editor, not a background session',
  script: 'belongs to a script or program, not a background session',
  cloud: 'runs in the cloud, not as a background session',
  background: 'is not a background session',
  unknown: 'is not a background session',
};

/** Whose a session is that `agents` cannot open or end, in words that follow a refusal; null for a background one. */
export function notOurs(s: Row): string | null {
  const who = s.name || s.sessionId;
  if (s.found) return `${who} has ended, and only its conversation is left`;
  return s.kind === 'background' ? null : `${who} ${WHOSE[s.origin]}`;
}

/** The short id of a background session; refuses any other, for what works only with those. */
export function backgroundId(s: Row, does: string): string {
  const why = notOurs(s) ?? (s.id === null ? `${s.name ?? s.sessionId} has no id yet` : null);
  if (why !== null || s.id === null) throw new Failure(`refused: ${why}; ${does} only background sessions`, 'refused');
  return s.id;
}
