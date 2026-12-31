/** The link between machines: switching it on and off, and seeing who is paired and what they did. */

import path from 'node:path';
import { setTimeout as pauseFor } from 'node:timers/promises';

import { RIGHTS, type Right } from '../../gate/calls.ts';
import { isKey } from '../../gate/keys.ts';
import { lastCalls } from '../../gate/log.ts';
import { isUnused, lastSeen, readPeers, removePeer, savePeer } from '../../gate/peers.ts';
import { linkFolders } from '../../host/config.ts';
import { context, type Host } from '../../host/context.ts';
import { roots } from '../../host/folders.ts';
import { changeMachines, readMachines } from '../../link/machines.ts';
import * as json from '../../output/json.ts';
import { ABOUT_LINK, linkView, onView, unpairedView, allowedView } from '../../output/link-text.ts';
import type { LinkAnswer } from '../../output/schema.ts';
import { pickHost } from '../../reach/index.ts';
import { askRights } from '../../reach/link.ts';
import { askServer } from '../../road/control.ts';
import { keepRunning } from '../../road/keep.ts';
import { loadRoad } from '../../road/load.ts';
import { startServer } from '../../road/server.ts';
import * as services from '../../service/index.ts';
import { Failure, usage } from '../../util/errors.ts';
import { ownFolder, readJson, writeJsonAtomic } from '../../util/files.ts';
import { partOf } from '../../util/parts.ts';
import { count, errorText, fields, oneOf, text } from '../../util/unknown.ts';
import type { CommandLine } from '../args.ts';
import type { Deps } from '../deps.ts';
import { emit, out } from '../output.ts';
import { isYes, onlyThePerson } from '../person.ts';
import { interactive } from '../terminal.ts';
import { AGENTS, VERSION } from './upkeep.ts';

const STARTS_MS = 15000; // until the server answers
const isRight = oneOf(RIGHTS);

/** The package with the road. @throws with how to install it */
const roadFor = (deps: Deps) => (deps.road ? deps.road() : loadRoad(VERSION));

export async function link(parsed: CommandLine, deps: Deps): Promise<number> {
  const [verb = 'status', ...more] = parsed.positional;
  if (pickHost(parsed.opts, deps)) throw usage('agents link works on this machine only; run it on the other one');
  const h = context(deps.hostDeps);
  if (more.length && verb !== 'allow') throw usage(`agents link ${verb} takes nothing more`);
  switch (verb) {
    case 'status':
      return showStatus(parsed, h);
    case 'on':
      return switchOn(parsed, h, deps);
    case 'off':
      return switchOff(parsed, h);
    case 'run':
      return run(parsed, h, deps);
    case 'allow':
      return allow(parsed, h, deps);
    default:
      throw usage(`unknown link command "${verb}"; agents link [on | off | run | allow <name> <rights>]`);
  }
}

/** What runs and who is paired, from the files, and from the server when there is one. */
async function statusOf(h: Host): Promise<LinkAnswer> {
  const { gate, machines } = linkFolders(h.stateDir);
  const server = await askServer(gate, 'status').catch(() => null);
  const road = fields(server?.road);
  const peers = readPeers(gate);
  const { byKey, codeTwiceAt } = lastCalls(
    gate,
    peers.map((p) => p.key),
  );
  const key = fields(readJson(`${gate}/key.json`)).id;
  return json.answer({
    running: server !== null,
    key: isKey(key) ? key : null,
    relay: server ? text(road.relay) : null,
    problem: server ? text(road.problem) : null,
    version: text(server?.version),
    peers: peers.map((p) => ({
      name: p.name,
      key: p.key,
      rights: [...p.rights],
      accounts: p.accounts && [...p.accounts],
      added: new Date(p.added).toISOString(),
      seen: count(lastSeen(gate, p.key)) ? new Date(lastSeen(gate, p.key)).toISOString() : null,
      unused: isUnused(gate, p, h.now()),
      last: byKey.get(p.key) ?? null,
    })),
    machines: readMachines(machines).map((m) => ({
      name: m.host ?? m.name,
      key: m.key,
      rights: [...m.rights],
      host: m.host,
      added: new Date(m.added).toISOString(),
    })),
    codeTwiceAt,
  });
}

async function showStatus(parsed: CommandLine, h: Host): Promise<number> {
  const status = await statusOf(h);
  emit(parsed.opts, linkView(status, h.now(), VERSION), status);
  return 0;
}

/** What has to be said once, before anything of it runs. It is said again when the relay is another one. */
async function agree(parsed: CommandLine, h: Host, deps: Deps): Promise<void> {
  const { agreed } = linkFolders(h.stateDir);
  const { relay } = h.config;
  const before = fields(readJson(agreed));
  if (before.link === true && before.relay === relay) return;
  const about = ABOUT_LINK(relay);
  if (parsed.opts.yes) process.stderr.write(`${about}\n`);
  else {
    if (!interactive(deps))
      throw new Failure(`refused: this needs a yes first, at a terminal or with --yes.\n${about}`, 'refused');
    out(`${about}\n\n`);
    if (!(await isYes('Switch it on?', deps))) throw new Failure('refused: not switched on', 'refused');
  }
  ownFolder(path.dirname(agreed)); // before anything else is in it
  writeJsonAtomic(agreed, { link: true, relay, at: new Date(h.now()).toISOString() }, 0o600);
}

async function switchOn(parsed: CommandLine, h: Host, deps: Deps): Promise<number> {
  onlyThePerson('link on', 'lets other machines reach this one, so a session cannot use it', deps);
  await roadFor(deps); // before a question is asked for nothing
  await agree(parsed, h, deps);
  const service = services.installLink(h, { script: AGENTS });
  if (!service) {
    emit(parsed.opts, onView(null), await statusOf(h));
    return 0;
  }
  const until = Date.now() + STARTS_MS;
  let status = await statusOf(h);
  while (!status.running && Date.now() < until) {
    await pauseFor(250);
    status = await statusOf(h);
  }
  if (!status.running) throw new Failure(`the link was set up but does not answer; see why with: ${service.log}`);
  emit(parsed.opts, `${onView(service)}\n\n${linkView(status, h.now(), VERSION)}`, status);
  return 0;
}

async function switchOff(parsed: CommandLine, h: Host): Promise<number> {
  const removed = services.uninstallLink(h);
  const status = await statusOf(h);
  const words = status.running
    ? 'it still runs in a window; end it there with Ctrl+C'
    : removed.length
      ? 'off. Nobody can reach this machine over the link, and it reaches nobody. The pairings are kept: agents link on brings them back, agents unpair takes one away'
      : 'it was off';
  emit(parsed.opts, words, status);
  return 0;
}

/** The server itself, until it is ended. The service runs this too. */
async function run(parsed: CommandLine, h: Host, deps: Deps): Promise<number> {
  onlyThePerson('link run', 'lets other machines reach this one, so a session cannot use it', deps);
  const { openRoad } = await roadFor(deps);
  await agree(parsed, h, deps);
  const { gate, worker } = linkFolders(h.stateDir);
  const say = (line: string) => process.stderr.write(`agents: ${line}\n`);
  const server = await startServer({ folder: gate, worker, relay: h.config.relay, openRoad, version: VERSION });
  const stop = keepRunning(partOf('worker.js'), [worker], say);
  const ended = new Promise<void>((resolve) => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
      process.once(signal, () => {
        resolve();
      });
  });
  emit(
    parsed.opts,
    `the link runs until you end it with Ctrl+C. ${readPeers(gate).length ? '' : 'Nobody may ask this machine: agents pair lets one in, in another window'}`,
    await statusOf(h),
  );
  await ended;
  stop();
  await server.close();
  return 0;
}

/** The rights in a word such as `list,read`. */
export function rightsIn(words: string): Right[] {
  const wanted = words
    .split(',')
    .map((w) => w.trim())
    .filter(Boolean);
  const rights = wanted.filter(isRight);
  if (!rights.length || rights.length < wanted.length)
    throw usage(`the rights are ${RIGHTS.join(', ')}, with a comma between them`);
  return [...new Set(rights)];
}

/** Whoever is called that among some; the first signs of its key do too. */
export function named<T extends { name: string; key: string }>(name: string, among: readonly T[]): T | undefined {
  return among.find((x) => x.name === name) ?? among.find((x) => name.length >= 8 && x.key.startsWith(name));
}

function allow(parsed: CommandLine, h: Host, deps: Deps): number {
  onlyThePerson('link allow', 'decides what another machine may do, so a session cannot use it', deps);
  const [, name, words, ...more] = parsed.positional;
  if (!name || !words || more.length) throw usage('agents link allow <name> <rights> [--account A,B]');
  const { gate } = linkFolders(h.stateDir);
  const peers = readPeers(gate);
  const peer = named(name, peers);
  if (!peer) throw notPaired(name, peers);
  const rights = rightsIn(words);
  const accounts = parsed.opts.account === undefined ? peer.accounts : accountsIn(parsed.opts.account, h);
  // One that has not asked for too long is off the list. This yes counts from now, as a new one does.
  const added = isUnused(gate, peer, h.now()) ? h.now() : peer.added;
  savePeer(gate, { ...peer, rights, accounts, added });
  emit(parsed.opts, allowedView(peer.name, rights, accounts), json.answer({ name: peer.name, rights, accounts }));
  return 0;
}

/** The accounts that a machine is limited to; null for `all`. */
function accountsIn(words: string, h: Host): string[] | null {
  if (words === 'all') return null;
  const known = roots(h).map((r) => r.account);
  const wanted = words.split(',').map((w) => w.trim());
  const wrong = wanted.find((w) => !known.includes(w));
  if (wrong !== undefined) throw usage(`no account ${wrong} here; the accounts are ${known.join(', ')}, or all`);
  return wanted;
}

function notPaired(name: string, known: readonly { name: string }[]): Failure {
  const names = known.map((k) => k.name).join(', ');
  return new Failure(`no paired machine ${name}${names ? `; there are ${names}` : '; there is none'}`, 'not-found');
}

/**
 * `unpair`: take back what a machine may ask here, and forget what this one may ask there. Here first; then the
 * other machine is told, if it can be.
 */
export async function unpair(parsed: CommandLine, deps: Deps): Promise<number> {
  const [name, ...more] = parsed.positional;
  if (!name || more.length) throw usage('agents unpair <name>');
  const { gate, machines } = linkFolders(context(deps.hostDeps).stateDir);
  const [peers, links] = [readPeers(gate), readMachines(machines)];
  // One machine can have two names here, its own and that of a host in the config. Its key is the same for both.
  const meant = [named(name, peers), links.find((l) => l.host === name) ?? named(name, links)];
  const keys = new Set(meant.flatMap((m) => m?.key ?? []));
  if (!keys.size) throw notPaired(name, [...new Set([...peers, ...links])]);
  const off = peers.filter((p) => keys.has(p.key));
  const left = links.filter((l) => keys.has(l.key));
  for (const { key } of off) removePeer(gate, key);
  let told: boolean | null = null;
  if (left.length) {
    changeMachines(machines, (all) => all.filter((m) => !keys.has(m.key)));
    if (deps.link) {
      const { client, open } = deps.link;
      const answers = await Promise.all(left.map((l) => client().leave({ key: l.key, open: () => open(l) })));
      told = answers.every((a) => a.ok);
    }
  }
  const r = { name: off[0]?.name ?? left[0]?.name ?? name, peer: off.length > 0, machine: left.length > 0, told };
  emit(parsed.opts, unpairedView(r), json.answer(r));
  return 0;
}

/** Ask every machine again what this one may do there. A machine that does not answer keeps what is known of it. */
export async function refreshRights(deps: Deps): Promise<void> {
  const { link: way, links = [] } = deps;
  if (way) await Promise.all(links.map((l) => askRights(l, way).catch((e: unknown) => errorText(e))));
}
