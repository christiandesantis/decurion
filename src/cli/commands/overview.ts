/** Looking at everything: ls, watch, check, and the harness's own view. */

import * as harness from '../../harness/index.ts';
import { Failure, usage } from '../../util/errors.ts';
import { context } from '../../host/context.ts';
import { fanOut, hostOrder, pickHost, run } from '../../reach/index.ts';
import { emit, out, pause } from '../output.ts';
import { fail } from '../target.ts';
import { harnessArgv, interactive } from '../terminal.ts';
import * as json from '../../output/json.ts';
import * as view from '../../output/text.ts';
import { watch } from '../../output/watch.ts';
import * as services from '../../service/index.ts';

/** What ls and watch ask each host for. */
function listRequest(opts) {
  return {
    op: 'list',
    lastMessage: Boolean(opts.lastMessage),
    subagents: Boolean(opts.subagents),
    ended: Boolean(opts.ended),
  };
}

export function onAccount(res, account) {
  if (!res.ok || !account) return res;
  const mine = (x) => x.account === account;
  return {
    ...res,
    result: { ...res.result, sessions: res.result.sessions.filter(mine), errors: res.result.errors.filter(mine) },
  };
}

/** `ls`: every session on every host, the possibly unfinished ones first, done ones hidden unless --all. */
export async function ls(parsed, deps) {
  const { opts } = parsed;
  if (opts.origin !== undefined && !harness.ORIGINS.includes(opts.origin))
    throw usage(`--origin is one of ${harness.ORIGINS.join(', ')}`);
  const chosen = pickHost(opts, deps);
  const names = chosen ? [chosen] : hostOrder(deps);
  const hosts = (await fanOut(names, listRequest(opts), deps)).map((h) => onAccount(h, opts.account));
  // A host among several is only noted; when the one host asked about cannot list, that is the answer.
  if (hosts.length === 1 && !hosts[0].ok && hosts[0].code !== 'unreachable')
    throw fail(hosts[0], names[0] === deps.here ? null : names[0]);
  const sessions = hosts
    .filter((h) => h.ok)
    .flatMap((h) => h.result.sessions.map((s) => ({ host: h.host, ...s })))
    .filter((s) => !opts.origin || s.origin === opts.origin);
  const now = (deps.now || Date.now)();
  const arranged = view.arrange(sessions, { all: Boolean(opts.all), unfinished: Boolean(opts.unfinished) });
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
export async function check(parsed, deps) {
  const chosen = pickHost(parsed.opts, deps);
  const asked = await fanOut(chosen ? [chosen] : hostOrder(deps), { op: 'check' }, deps);
  const hosts = asked.map((h) => ({
    ...h,
    ready: h.ok && !(h.result.accounts || []).some((a) => a.signedIn === false),
  }));
  emit(parsed.opts, view.checkView(hosts), json.checkJson(hosts));
  return hosts.every((h) => h.ready || (h.away && h.code === 'unreachable')) ? 0 : 1;
}

/** `watch`: a JSON line for every change, until the reader goes away or the process is stopped. */
export async function watchSessions(parsed, deps) {
  const { opts } = parsed;
  const seconds = opts.interval === undefined ? undefined : Number(opts.interval);
  if (seconds !== undefined && !(seconds >= 1)) throw usage('--interval takes a number of seconds, 1 or more');
  const chosen = pickHost(opts, deps);
  const req = listRequest(opts);
  if (!deps.wait) {
    process.stdout.on('error', (e) => {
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
    list: async (name) => onAccount(await run(name, req, deps), opts.account),
    wait: deps.wait || pause,
  });
  return 0;
}

export async function agentView(parsed, deps) {
  const target = pickHost(parsed.opts, deps) || deps.here;
  if (!interactive(deps)) throw new Failure('agent view needs a terminal; use `agents ls`', 'refused');
  const req = { op: 'viewPlan', account: parsed.opts.account };
  if (target === deps.here) req.cwd = deps.cwd;
  const res = await run(target, req, deps);
  if (!res.ok) throw fail(res, target === deps.here ? null : target);
  const { dir, root, program, remoteControl } = res.result;
  const [bin, ...args] = harnessArgv(target, root, program, harness.agentViewArgs(remoteControl), deps, dir);
  return deps.spawn(bin, args, target === deps.here ? { cwd: dir } : {});
}
