/**
 * The hosts, and one request to one or all of them: this host in-process, another over the link or over
 * ssh, and one that only reports from its file.
 */

import os from 'node:os';

import type { HostConfig } from '../host/config.ts';
import type { HostDeps } from '../host/context.ts';
import { handle } from '../host/index.ts';
import { answers } from '../host/protocol.ts';
import type { Answers, FarOp, Refused, Reply as AnyReply, Request } from '../host/protocol.ts';
import { Failure, isCode, usage } from '../util/errors.ts';
import type { Env } from '../util/programs.ts';
import { fields, text, tryJson } from '../util/unknown.ts';
import type { Linked } from '../link/machines.ts';
import { PLAIN, type Plain } from '../link/calls.ts';
import { oneOf } from '../util/unknown.ts';
import { bundle } from './bundle.ts';
import { askPlain, followOver, rightOf, sendOver, type LinkWay } from './link.ts';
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
  take: 120000,
};

/** The hosts there are, and this one's name among them. */
export interface Fleet {
  hosts: readonly HostConfig[];
  here: string;
  links?: readonly Linked[] | undefined; // the machines that this one may ask over the link
}

/** How they are reached. A test replaces `ssh`, `hostDeps` and `link`. */
export interface Reach extends Fleet {
  ssh?: Ssh | undefined;
  hostDeps?: HostDeps | undefined;
  link?: LinkWay | undefined;
  overSsh?: boolean | undefined; // the person chose ssh for this command
  whole?: boolean | undefined; // the command needs what was said in a session too
}

/** How a request gets to a host. */
export type Way = 'here' | 'link' | 'ssh' | 'report';

/** What a host answered to an operation, or why it did not. */
export type Reply<O extends FarOp> = AnyReply<Answers[O]>;

/** The same, with the host's name and whether it is often away. */
export type HostReply<O extends FarOp> = Reply<O> & { host: string; away: boolean; way: Way };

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

/**
 * The machine behind a name that the link reaches. A host of the config is one only when its key was asked over
 * ssh: the same name alone proves nothing.
 */
export function linkedAs(name: string, { hosts, links = [] }: Fleet): Linked | null {
  const isHost = hosts.some((h) => h.name === name);
  return links.find((l) => (isHost ? l.host === name : l.host === null && l.name === name)) ?? null;
}

/** This host first, then the configured ones in order, then those that only the link reaches. */
export function hostOrder(fleet: Fleet): string[] {
  const { hosts, here, links = [] } = fleet;
  const known = hosts.map((h) => h.name);
  const more = links.filter((l) => linkedAs(l.name, fleet) === l).map((l) => l.name);
  return [here, ...new Set([...known, ...more].filter((n) => n !== here))];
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

/** Which way a request goes to a host: the link for what it may, and ssh for the rest. */
export function wayTo(name: string, req: Request<FarOp>, deps: Reach): Way {
  if (name === deps.here) return 'here';
  const known = deps.hosts.find((h) => h.name === name);
  if (known?.reports) return 'report';
  const linked = linkedAs(name, deps);
  if (!linked || (deps.overSsh && known)) return 'ssh';
  if (!known) return 'link';
  const right = rightOf(req);
  const isShown = !deps.whole || linked.rights.includes('read');
  return right && linked.rights.includes(right) && isShown ? 'link' : 'ssh';
}

const isPlain = oneOf(PLAIN);

/** A request over the link. When it fails, ssh is named where there is one, and not taken. */
async function overLink<O extends FarOp>(name: string, req: Request<O>, deps: Reach): Promise<Reply<O>>;
async function overLink(name: string, req: Request<FarOp>, deps: Reach): Promise<Reply<FarOp>> {
  const linked = linkedAs(name, deps);
  const isHost = deps.hosts.some((h) => h.name === name);
  if (deps.overSsh)
    return no(`${name} is reached over the link only; for ssh it has to be under "hosts" in the config`);
  if (!linked || !deps.link) return { ok: false, error: `no way to ${name}`, code: 'unreachable' };
  const reply = isRequest(req, 'send')
    ? await sendOver(linked, req, deps.link)
    : isPlainRequest(req)
      ? await askPlain(linked, req, deps.link)
      : no(
          `the link to ${name} lets this machine look and send messages, and nothing else yet; do it on ${name}, or over ssh with that host in the config`,
        );
  if (reply.ok || reply.code !== 'unreachable' || !isHost) return reply;
  return { ...reply, error: `${reply.error}. This was over the link; --ssh asks ${name} over ssh` };
}

const no = (error: string): Refused => ({ ok: false, error, code: 'refused' });

function isRequest<O extends FarOp>(req: Request<FarOp>, op: O): req is Request<O> {
  return req.op === op;
}

function isPlainRequest(req: Request<FarOp>): req is Request<Plain> {
  return isPlain(req.op);
}

/** The last line of what a host printed, as its reply; null when it is none. What it says is looked at before it is used. */
function replyIn<O extends FarOp>(op: O, stdout: string): Reply<O> | null {
  const { ok, result, error, code } = fields(tryJson(stdout.trim().split('\n').pop() ?? ''));
  if (ok === false) return { ok, error: text(error) ?? 'it did not say why', code: isCode(code) ? code : 'failed' };
  if (ok !== true) return null;
  const read = answers[op].read(result);
  if (read !== undefined) return { ok, result: read };
  return { ok: false, error: `it answered ${op} with something that this version cannot read`, code: 'failed' };
}

/**
 * Run one operation on a host; `code: 'unreachable'` when the link, ssh or node on that host did not answer. A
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
  if (wayTo(name, req, deps) === 'link') return overLink(name, req, deps);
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
  return Promise.all(
    names.map(async (n) => ({ host: n, away: away(n), way: wayTo(n, req, deps), ...(await run(n, req, deps)) })),
  );
}

/** The list of a host as it changes, where it can be told of that; null for a host that has to be asked again and again. */
export function follow(
  name: string,
  req: Request<'list'>,
  deps: Reach,
  wait: (ms: number) => Promise<boolean>,
): AsyncGenerator<HostReply<'list'>, void> | null {
  const linked = linkedAs(name, deps);
  const { link } = deps;
  if (!linked || !link || wayTo(name, req, deps) !== 'link') return null;
  return (async function* () {
    for await (const reply of followOver(linked, req, link, wait))
      yield { host: name, away: false, way: 'link' as const, ...reply };
  })();
}
