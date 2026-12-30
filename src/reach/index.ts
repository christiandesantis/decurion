/**
 * The hosts, and one request to one or all of them: this host in-process, another over ssh, and
 * one that only reports from its file.
 */

import os from 'node:os';

import type { HostConfig } from '../host/config.ts';
import type { HostDeps } from '../host/context.ts';
import { handle } from '../host/index.ts';
import { isAnswer, type Answers, type FarOp, type Request } from '../host/protocol.ts';
import { Failure, isCode, usage, type Code } from '../util/errors.ts';
import type { Env } from '../util/programs.ts';
import { fields, text, tryJson } from '../util/unknown.ts';
import { bundle } from './bundle.ts';
import { fromReport } from './report.ts';
import { remoteCommand, ssh, sshAlias, type Ssh } from './ssh.ts';

const LIST_TIMEOUT_MS = 25000;
// The operations that take longer than a list; a long transcript is a few hundred MB to scan.
const TIMEOUTS_MS: Partial<Record<FarOp, number>> = {
  summary: 60000,
  search: 60000,
  read: 60000,
  send: 60000,
  start: 120000,
  wake: 120000,
};

/** The hosts there are, and this one's name among them. */
export interface Fleet {
  hosts: readonly HostConfig[];
  here: string;
}

/** How they are reached; the last two are what a test replaces. */
export interface Reach extends Fleet {
  ssh?: Ssh | undefined;
  hostDeps?: HostDeps | undefined;
}

export interface Refused {
  ok: false;
  error: string;
  code: Code;
}

/** What a host answered, or why it did not. */
export type Reply<O extends FarOp> = { ok: true; result: Answers[O] } | Refused;

/** The same, with the host's name and whether it is often away. */
export type HostReply<O extends FarOp> = Reply<O> & { host: string; away: boolean };

/**
 * This host's name: AGENTS_HOST, else the configured host whose name or `hostnames` has this
 * machine's short hostname, else that hostname.
 */
export function thisHost(
  hosts: readonly HostConfig[],
  { env = process.env, hostname = os.hostname() }: { env?: Env; hostname?: string } = {},
): string {
  if (env.AGENTS_HOST) return env.AGENTS_HOST;
  const short = hostname.replace(/\..*$/s, '').toLowerCase() || 'localhost';
  return hosts.find((h) => h.name === short || h.hostnames.some((n) => n.toLowerCase() === short))?.name ?? short;
}

/** This host first, then the configured ones in order. */
export function hostOrder({ hosts, here }: Fleet): string[] {
  return [here, ...hosts.map((h) => h.name).filter((n) => n !== here)];
}

/**
 * The host a command line picks: `--host` (a name, or a prefix of one from three letters) or a
 * host's one-letter flag, which are in `letters`; null when it picks none.
 */
export function pickHost(
  opts: { host?: string | undefined; letters?: readonly string[] | undefined },
  fleet: Fleet,
): string | null {
  const picked = fleet.hosts.filter((h) => h.flag && opts.letters?.includes(h.flag));
  const [one, another] = picked;
  if (another) throw usage(`use ${picked.map((h) => `-${h.flag}`).join(' or ')}, not both`);
  if (opts.host !== undefined && one) throw usage(`use --host or -${one.flag}, not both`);
  if (one) return one.name;
  if (opts.host === undefined) return null;
  const names = hostOrder(fleet);
  const v = opts.host.toLowerCase();
  if (names.includes(v)) return v;
  const [near, second] = v.length >= 3 ? names.filter((n) => n.startsWith(v)) : [];
  if (near && !second) return near;
  throw usage(`unknown host "${opts.host}"; hosts are ${names.join(', ')}. Add one under "hosts" in the config file`);
}

/** How to name a host on the command line, for the hints the output gives; empty for this host. */
export function hostFlag(name: string, { hosts, here }: Fleet): string {
  if (name === here) return '';
  const flag = hosts.find((x) => x.name === name)?.flag;
  return flag ? `-${flag}` : `--host ${name}`;
}

/** The last line of what a host printed, as its reply; null when it is none. What it says is looked at before it is used. */
function replyIn<O extends FarOp>(op: O, stdout: string): Reply<O> | null {
  const { ok, result, error, code } = fields(tryJson(stdout.trim().split('\n').pop() ?? ''));
  if (ok === false) return { ok, error: text(error) ?? 'it did not say why', code: isCode(code) ? code : 'failed' };
  if (ok !== true) return null;
  const isResult = isAnswer[op];
  if (isResult(result)) return { ok, result };
  return { ok: false, error: `it answered ${op} with something that this version cannot read`, code: 'failed' };
}

/**
 * Run one operation on a host; `code: 'unreachable'` when ssh or node on that host did not answer. A
 * host that reports is never connected to: its report answers what can be looked at, and the rest is
 * refused.
 */
export async function run<O extends FarOp>(name: string, req: Request<O>, deps: Reach): Promise<Reply<O>> {
  if (name === deps.here) {
    try {
      return { ok: true, result: await handle(req, deps.hostDeps) };
    } catch (e) {
      const { message, code } = Failure.from(e);
      return { ok: false, error: message, code };
    }
  }
  const known = deps.hosts.find((h) => h.name === name);
  if (known?.reports) return fromReport(known.name, known.reports, req);
  const b64 = Buffer.from(JSON.stringify(req)).toString('base64');
  const timeout = TIMEOUTS_MS[req.op] ?? LIST_TIMEOUT_MS;
  const r = await (deps.ssh ?? ssh)(sshAlias(deps.hosts, name), remoteCommand(b64), bundle(), timeout);
  const why = r.stderr.trim().split('\n').filter(Boolean).pop() ?? `ssh exit ${r.code}`;
  return replyIn(req.op, r.stdout) ?? { ok: false, error: why, code: 'unreachable' };
}

/** Run the same request on several hosts at once; results in host order. */
export async function fanOut<O extends FarOp>(
  names: readonly string[],
  req: Request<O>,
  deps: Reach,
): Promise<HostReply<O>[]> {
  const away = (n: string) => n !== deps.here && deps.hosts.some((h) => h.name === n && h.away);
  return Promise.all(names.map(async (n) => ({ host: n, away: away(n), ...(await run(n, req, deps)) })));
}
