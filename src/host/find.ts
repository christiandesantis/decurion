/** The one session that a key, an id or a name means, and why some cannot be opened or ended. */

import type { Origin, Root } from '../harness/index.ts';
import { Failure } from '../util/errors.ts';
import type { Host } from './context.ts';
import { rootRef, roots } from './folders.ts';
import { list, rowsOf, withSessions } from './list.ts';
import type { Answers, Match, Row, Target } from './protocol.ts';

const WHOLE_ID = /^(?:([A-Za-z0-9][\w-]*)\/)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/; // of a conversation, or a key without its host

/** A conversation that ended, by its whole id or key; none for anything else, since a name could mean many. */
async function endedById(h: Host, rs: readonly Root[], query: string, account?: string): Promise<Row[]> {
  const [, on, sessionId] = WHOLE_ID.exec(query) ?? [];
  if (!sessionId) return [];
  const rows: Row[] = [];
  for (const root of rs.filter((r) => (!account || r.account === account) && (!on || r.account === on))) {
    const ended = await withSessions(h, root, (all) => all.ended(sessionId));
    if (ended) rows.push(...rowsOf(h, root, [ended]));
  }
  return rows;
}

/** Where to look. `ended` looks for a name among the conversations that ended too, which takes longer. */
interface Which {
  account?: string | undefined;
  ended?: boolean | undefined;
}

/** How a session was found: by its key or id, by its whole name, or by part of that. */
type By = Answers['find']['by'];

/** The rows of a list that a key, an id or a name can mean, and by which of these it was found (see find). */
export function matching(all: readonly Row[], q: string, account?: string): { by: By; hits: Row[] } {
  const sessions = account ? all.filter((s) => s.account === account) : all;
  const isId = (id: string | null) =>
    id === q ||
    (q.length >= 6 && (id?.startsWith(q) ?? false)) ||
    (q.length === 12 && (id?.endsWith(`-${q}`) ?? false));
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
 *
 * Part of a name is refused while an account cannot be listed, because the session that was meant may be there.
 */
export async function find(
  h: Host,
  query: string,
  { account, ended: withEnded = false }: Which = {},
): Promise<Answers['find'] & { home: string }> {
  if (!query) throw new Failure('a session name or id is needed', 'usage');
  const rs = roots(h);
  const { sessions, errors } = await list(h, { ended: withEnded });
  const { by, hits } = matching(sessions, query, account);
  const ended = by ? [] : await endedById(h, rs, query, account);
  const unseen = errors.map((e) => e.account).filter((a) => !account || a === account);
  if (unseen.length && (by === 'part' || (!by && !ended.length)))
    throw new Failure(
      `cannot tell which session "${query}" means: the sessions of the ${unseen.join(' and the ')} account cannot be listed, and agents ls says why; give an id, a whole name, or --account`,
    );
  const matches = [...hits, ...ended].flatMap((session): Match[] => {
    const root = rs.find((r) => r.account === session.account);
    return root ? [{ session, root: rootRef(root) }] : [];
  });
  return { by: ended.length ? 'id' : by, matches, home: h.home };
}

/** Where a session comes from, or what Claude Code calls it when that is not known. */
export function originText(s: Pick<Row, 'origin' | 'kind'>): string {
  return s.origin === 'unknown' ? s.kind : s.origin;
}

// An id of this version begins with the time, so two of the same minute begin alike; the end differs.
const BY_TIME = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-([0-9a-f]{12})$/;

/** What a person types to mean a session: its short id, or else the conversation's, or the end of that. */
export function refOf({ id, sessionId }: Pick<Row, 'id' | 'sessionId'>): string {
  return id ?? BY_TIME.exec(sessionId ?? '')?.[1] ?? sessionId ?? '';
}

/** The same, cut to fit into a list. */
export function shortRef(s: Pick<Row, 'id' | 'sessionId'>): string {
  const ref = refOf(s);
  return s.id || BY_TIME.test(s.sessionId ?? '') ? ref : ref.slice(0, 8);
}

/** One line per match, for a refusal that asks the caller to pick. */
function matchLines(matches: readonly Match[]): string {
  return matches
    .map((m) => {
      const s = m.session;
      const kind = `${originText(s)}${s.running ? '' : ', stopped'}`;
      return `  ${m.root.account}  ${s.name || '(unnamed)'}  ${shortRef(s)}  ${kind}`;
    })
    .join('\n');
}

/** The one session a name or id means on this host (see find); refuses none or several. */
export async function resolve(h: Host, query: string, opts: Which = {}): Promise<Target> {
  const f = await find(h, query, opts);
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
  return { ...match, home: f.home };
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

/** Refuse a session that its harness does not run in the background itself, for what works only with those. */
export function backgroundOnly(s: Row, does: string): void {
  const why = notOurs(s);
  if (why !== null) throw new Failure(`refused: ${why}; ${does} only background sessions`, 'refused');
}
