/** Looking at everything: ls, watch, check, and the harness's own view. */

import { ORIGINS } from '../../harness/index.ts';
import { Failure, usage } from '../../util/errors.ts';
import { linkFolders } from '../../host/config.ts';
import { context } from '../../host/context.ts';
import { readMachines } from '../../link/machines.ts';
import { bindHosts } from '../../reach/bind.ts';
import { refreshRights } from './link.ts';
import { oneOf } from '../../util/unknown.ts';
import type { Answers, Request } from '../../host/protocol.ts';
import { fanOut, follow, hostOrder, pickHost, run, wayTo, type HostReply } from '../../reach/index.ts';
import type { CommandLine, Options } from '../args.ts';
import type { Deps } from '../deps.ts';
import { emit, out, pause } from '../output.ts';
import { fail } from '../target.ts';
import { interactive, terminalArgv } from '../terminal.ts';
import * as json from '../../output/json.ts';
import * as view from '../../output/text.ts';
import { watch } from '../../output/watch.ts';
import * as services from '../../service/index.ts';

const isOrigin = oneOf(ORIGINS);

/** What ls and watch ask each host for. */
function listRequest(opts: Options): Request<'list'> {
  return {
    op: 'list',
    lastMessage: opts.lastMessage ?? false,
    subagents: opts.subagents ?? false,
    ended: opts.ended ?? false,
  };
}

/** What a host answered, with only the sessions of that account. */
export function onAccount(res: HostReply<'list'>, account: string | undefined): HostReply<'list'> {
  if (!res.ok || !account) return res;
  const mine = (x: { account: string }) => x.account === account;
  const { sessions, errors } = res.result;
  return { ...res, result: { ...res.result, sessions: sessions.filter(mine), errors: errors.filter(mine) } };
}

async function* onAccounts(lists: AsyncIterable<HostReply<'list'>>, account: string | undefined) {
  for await (const list of lists) yield onAccount(list, account);
}

/** `ls`: every session on every host, the possibly unfinished ones first, done ones hidden unless --all. */
export async function ls(parsed: CommandLine, deps: Deps): Promise<number> {
  const { opts } = parsed;
  if (opts.origin !== undefined && !isOrigin(opts.origin)) throw usage(`--origin is one of ${ORIGINS.join(', ')}`);
  const chosen = pickHost(opts, deps);
  const replies = await fanOut(chosen ? [chosen] : hostOrder(deps), listRequest(opts), deps);
  const hosts = replies.map((h) => onAccount(h, opts.account));
  // A host among several is only noted; when the one host asked about cannot list, that is the answer.
  const [first, another] = hosts;
  if (first && !another && !first.ok && first.code !== 'unreachable') throw fail(first, first.host, deps);
  const sessions = hosts
    .flatMap((h) => (h.ok ? h.result.sessions.map((s) => ({ ...s, host: h.host })) : []))
    .filter((s) => !opts.origin || s.origin === opts.origin);
  const now = (deps.now ?? Date.now)();
  const arranged = view.arrange(sessions, { all: opts.all ?? false, unfinished: opts.unfinished ?? false });
  emit(
    opts,
    opts.unfinished
      ? view.unfinishedView(hosts, arranged, now)
      : view.listView(hosts, arranged, now, opts.json ? null : services.broken(context(deps.hostDeps))),
    json.listJson(deps.here, hosts, arranged, now),
  );
  return 0;
}

/** `check`: whether every host is ready to run sessions. Fails when one is not, but for a host that is away. */
export async function check(parsed: CommandLine, deps: Deps): Promise<number> {
  const chosen = pickHost(parsed.opts, deps);
  const { machines } = linkFolders(context(deps.hostDeps).stateDir);
  if (!chosen) {
    await refreshRights(deps);
    await bindHosts(readMachines(machines), machines, deps);
  }
  const now = { ...deps, links: chosen ? deps.links : readMachines(machines) };
  const asked = await fanOut(chosen ? [chosen] : hostOrder(now), { op: 'check' }, now);
  const fine = (r: Answers['check']) =>
    !('accounts' in r) || (r.accounts.every((a) => a.signedIn !== false) && r.harnesses.every((x) => !x.problem));
  const hosts = asked.map((h) => ({ ...h, ready: h.ok && fine(h.result) }));
  emit(parsed.opts, view.checkView(hosts), json.checkJson(hosts));
  return hosts.every((h) => h.ready || (h.away && !h.ok && h.code === 'unreachable')) ? 0 : 1;
}

/** `watch`: a JSON line for every change, until the reader goes away or the process is stopped. */
export async function watchSessions(parsed: CommandLine, deps: Deps): Promise<number> {
  const { opts } = parsed;
  const seconds = opts.interval === undefined ? undefined : Number(opts.interval);
  if (seconds !== undefined && !(seconds >= 1)) throw usage('--interval takes a number of seconds, 1 or more');
  const chosen = pickHost(opts, deps);
  const req = listRequest(opts);
  const wait = deps.wait ?? pause;
  if (!deps.wait) {
    process.stdout.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'EPIPE') process.exit(0);
      throw e;
    });
  }
  await watch({
    here: deps.here,
    names: chosen ? [chosen] : hostOrder(deps),
    seconds,
    now: deps.now,
    print: (line) => out(line),
    list: async (name) =>
      onAccount(
        { host: name, away: false, way: wayTo(name, req, deps), ...(await run(name, req, deps)) },
        opts.account,
      ),
    follow: (name) => {
      const lists = follow(name, req, deps, wait);
      return lists && onAccounts(lists, opts.account);
    },
    wait,
  });
  return 0;
}

export async function agentView(parsed: CommandLine, deps: Deps): Promise<number> {
  const target = pickHost(parsed.opts, deps) ?? deps.here;
  if (!interactive(deps)) throw new Failure('agent view needs a terminal; use `agents ls`', 'refused');
  const here = target === deps.here;
  const { account } = parsed.opts;
  const res = await run(target, { op: 'viewPlan', account, ...(here ? { cwd: deps.cwd } : {}) }, deps);
  if (!res.ok) throw fail(res, target, deps);
  const { dir, argv } = res.result;
  const [bin, ...args] = terminalArgv(target, argv, deps, dir);
  return deps.spawn(bin, args, here ? { cwd: dir } : {});
}
