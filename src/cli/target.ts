/** Which session, host and folder a command line means. */

import os from 'node:os';
import path from 'node:path';

import { originText, shortRef } from '../host/find.ts';
import type { Answers, Asked, FarOp, Match, Refused, Request } from '../host/protocol.ts';
import { fanOut, hostFlag, hostOrder, pickHost, run, type HostReply } from '../reach/index.ts';
import { onlyReports } from '../reach/report.ts';
import { Failure, usage } from '../util/errors.ts';
import type { Options } from './args.ts';
import type { Deps } from './deps.ts';

/** What a host answered instead of a result, as an error; it names the host unless that is this one. */
export function fail(res: Refused, host: string, { here }: { here: string }): Failure {
  return new Failure(host === here ? res.error : `${host}: ${res.error}`, res.code);
}

/** A session that a command line means, and where it is. */
export interface Found extends Match {
  host: string;
}

const KEY = /^(.+)\/([A-Za-z0-9][\w-]*)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\+\w+)?)$/;

/** A session's key (docs/json.md, "A session") as its host and the rest; null for a name or id. */
function readKey(query: string, opts: Options, deps: Deps): { host: string; query: string } | null {
  const [, host, account, conversation] = KEY.exec(query) ?? [];
  if (!host || !account) return null;
  if (!hostOrder(deps).includes(host))
    throw new Failure(
      `no host ${host} here, which the key ${query} names; hosts are ${hostOrder(deps).join(', ')}`,
      'not-found',
    );
  const picked = pickHost(opts, deps);
  if ((picked && picked !== host) || (opts.account && opts.account !== account))
    throw usage(
      `the key names the ${account} account on ${host}; leave out --host and --account, or give the ones it names`,
    );
  return { host, query: `${account}/${conversation}` };
}

const RANKS = ['id', 'name', 'part'] as const;

/** The best kind of match that any host has, and all of that kind: an id over an exact name over part of a name. */
function bestOf(found: readonly HostReply<'find'>[]): { host: string; match: Match }[] {
  for (const by of RANKS) {
    const hits = found.flatMap((r) =>
      r.ok && r.result.by === by ? r.result.matches.map((match) => ({ host: r.host, match })) : [],
    );
    if (hits.length) return hits;
  }
  return [];
}

/**
 * The host and session a key, name or id means. A key says which host. With a host given, only there. Otherwise an id
 * found here is taken at once; a name is looked for on every host at the same time, and the
 * best kind of match wins (an id over an exact name over part of a name). More than one is
 * refused with the matches, so the caller picks with --host, --account or the id.
 */
export async function findTarget(
  query: string | undefined,
  opts: Options,
  deps: Deps,
  { ended }: { ended?: boolean } = {},
): Promise<Found> {
  if (!query) throw usage('a session name or id is needed');
  const key = readKey(query, opts, deps);
  const req: Request<'find'> = { op: 'find', query: key?.query ?? query, account: opts.account, ended };
  const chosen = key?.host ?? pickHost(opts, deps);
  let found = await fanOut([chosen ?? deps.here], req, deps);
  const [first] = found;
  const foundHere = first?.ok && first.result.by === 'id' && first.result.matches.length === 1;
  if (!chosen && !foundHere) found = [...found, ...(await fanOut(hostOrder(deps).slice(1), req, deps))];

  const hits = bestOf(found);
  const [hit, another] = hits;
  const refused = found.filter((r) => !r.ok);
  // Part of a name may mean another session on a host that could not look at all of its own.
  const unsure = refused.find((r) => r.code === 'failed');
  if (hit && unsure && found.every((r) => !r.ok || r.result.by === 'part' || r.result.by === null))
    throw fail(unsure, unsure.host, deps);
  if (hit && !another) {
    const { host, match } = hit;
    if (match.session.reported) throw new Failure(`refused: ${onlyReports(host, match.session)}`, 'refused');
    return { host, ...match };
  }
  const down = refused.filter((r) => r.code === 'unreachable');
  const downNote = down.length ? ` (not reachable: ${down.map((r) => r.host).join(', ')})` : '';
  if (hit) {
    const lines = hits.map(
      ({ host, match: { root, session: s } }) =>
        `  ${host}  ${root.account}  ${s.name ?? '(unnamed)'}  ${shortRef(s)}  ${originText(s)}${s.running ? '' : ', stopped'}`,
    );
    throw new Failure(
      `"${query}" matches ${hits.length} sessions; pick one with --host or --account, or give the id${downNote}:\n${lines.join('\n')}`,
      'ambiguous',
    );
  }
  const failed = refused.find((r) => r.code !== 'unreachable') ?? (chosen ? down[0] : undefined);
  if (failed) throw fail(failed, failed.host, deps);
  const looked = found.filter((r) => r.ok).map((r) => r.host);
  throw new Failure(
    `no session "${query}"${opts.account ? ` on the ${opts.account} account` : ''} on ${looked.join(', ') || 'any host'}${downNote}`,
    'not-found',
  );
}

/** The operations that are about one session. */
type OnSession = { [O in FarOp]: Asked[O] extends { query: string } ? O : never }[FarOp];

/** Run an operation on the host a session is on, naming the session exactly; throws what it answers with when it fails. */
export async function onTarget<O extends OnSession>(
  t: Found,
  ask: (which: { query: string; account: string }) => Request<O>,
  deps: Deps,
): Promise<Answers[O] & { host: string; hostFlag: string }> {
  const query = t.session.key ?? t.session.id ?? t.session.sessionId;
  if (!query) throw new Failure(`${t.session.name ?? 'the session'} on ${t.host} has no id yet`);
  const res = await run(t.host, ask({ query, account: t.root.account }), deps);
  if (!res.ok) throw fail(res, t.host, deps);
  return { ...res.result, host: t.host, hostFlag: hostFlag(t.host, deps) };
}

/** Where a new session or a trust question goes: the host, and the folder as that host should read it. */
export function placeRequest(opts: Options, deps: Deps): { target: string; place: Asked['trustPlan'] } {
  if (opts.project !== undefined && opts.path !== undefined) throw usage('give --project or --path, not both');
  const target = pickHost(opts, deps) ?? deps.here;
  const { account, project } = opts;
  if (target === deps.here) return { target, place: { account, project, path: opts.path, cwd: deps.cwd } };
  // The caller's shell turned ~ into this machine's home; on another host it means that host's.
  const home = deps.hostDeps?.home ?? os.homedir();
  const inHome = opts.path === home || opts.path?.startsWith(`${home}${path.sep}`);
  const there = inHome ? `~${opts.path?.slice(home.length).split(path.sep).join('/')}` : opts.path;
  return { target, place: { account, project, path: there } };
}

export function wholeNumber(v: string | undefined, flag: string): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw usage(`${flag} takes a whole number`);
  return n;
}
