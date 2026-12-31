/** `pair`: let a machine in, or be let in by one. Each pairing goes one way. */

import { isKey, loadKey } from '../../gate/keys.ts';
import { invitationText, readInvitation, type Invited } from '../../gate/invitation.ts';
import type { Asking, Ended, Grant } from '../../gate/pairing.ts';
import { readPeers } from '../../gate/peers.ts';
import { RIGHTS, type Right } from '../../gate/calls.ts';
import { linkFolders } from '../../host/config.ts';
import { context, type Host } from '../../host/context.ts';
import { talking } from '../../link/client.ts';
import { join } from '../../link/join.ts';
import { nameFor, readMachines, saveMachine, type Linked } from '../../link/machines.ts';
import * as json from '../../output/json.ts';
import * as view from '../../output/link-text.ts';
import type { PairLine } from '../../output/schema.ts';
import { bindHosts } from '../../reach/bind.ts';
import { pickHost } from '../../reach/index.ts';
import { askServer, roadThrough, talkToServer } from '../../road/control.ts';
import { Failure, usage } from '../../util/errors.ts';
import { relayProblem } from '../../util/relay.ts';
import { errorText, isNumber, isText, needed, oneOf, shape, text } from '../../util/unknown.ts';
import type { CommandLine } from '../args.ts';
import type { Deps } from '../deps.ts';
import { out } from '../output.ts';
import { ask, isYes, onlyThePerson } from '../person.ts';
import { interactive } from '../terminal.ts';
import { rightsIn } from './link.ts';

const WHY = 'decides which machine may reach which, so a session cannot use it. That is a rule and no wall';

/** Print one step: a line of JSON for a program, or the words for a person. */
function tell(parsed: CommandLine, line: PairLine, words: string): void {
  out(parsed.opts.json ? `${JSON.stringify(json.answer(line))}\n` : `${words}\n`);
}

export async function pair(parsed: CommandLine, deps: Deps): Promise<number> {
  if (pickHost(parsed.opts, deps)) throw usage('agents pair works on this machine only; run it on the other one too');
  onlyThePerson('pair', WHY, deps);
  const h = context(deps.hostDeps);
  // A terminal may have broken the text into several words.
  const pasted = parsed.positional.join('');
  if (pasted) return pasted === '-' ? beLetIn(parsed, h, deps, await ask('', deps)) : beLetIn(parsed, h, deps, pasted);
  return letIn(parsed, h, deps);
}

const isCode = shape({ code: needed(isText), until: needed(isNumber) });
const isAsking = shape({ asking: needed(shape({ key: needed(isKey), name: isText, number: needed(isText) })) });
const isEnded = shape({
  ended: needed(
    shape({}, { nobody: oneOf(['late', 'withdrawn', 'gone', 'no', 'twice']), paired: shape({ name: isText }) }),
  ),
});

/** This machine invites: print the text, wait for whoever brings it, and ask the person about them. */
async function letIn(parsed: CommandLine, h: Host, deps: Deps): Promise<number> {
  const given = parsed.opts.allow === undefined ? null : rightsIn(parsed.opts.allow);
  if (!given && (parsed.opts.json || !interactive(deps)))
    throw usage(
      `agents pair asks before it lets a machine in, so it needs a terminal, or --allow with ${RIGHTS.join(', ')}`,
    );
  const { gate, machines } = linkFolders(h.stateDir);
  const { id: key, relay } = await fromServer(askServer(gate, 'status'));
  if (!isKey(key)) throw new Failure('the link on this machine did not say its key');
  const server = await fromServer(talkToServer(gate, 'invite', { name: deps.here }));
  const over = new AbortController();
  try {
    const { code, until } = isCode.read(await fromServer(server.next())) ?? {};
    if (code === undefined || until === undefined) throw new Failure('the link on this machine gave no code');
    const invitation = invitationText({ key, code, relay: text(relay) });
    tell(
      parsed,
      { event: 'invitation', text: invitation, until: new Date(until).toISOString() },
      view.invitationView(invitation),
    );
    let next = await fromServer(server.next());
    const asking = isAsking.read(next)?.asking;
    if (asking) {
      const names = [...readPeers(gate), ...readMachines(machines), ...others(deps)];
      const who = { ...asking, name: nameFor(asking.key, asking.name, names) };
      tell(parsed, { event: 'asking', name: who.name, key: who.key, number: who.number }, view.askingView(who));
      const ended = server.next();
      ended.then(
        () => over.abort(),
        () => over.abort(),
      );
      const grant = await decide(who, given, parsed, deps, over.signal);
      // When the other machine is gone already, nobody listens to the answer.
      await server.say({ grant }).catch(() => {});
      next = await fromServer(ended);
    }
    const ended = isEnded.read(next)?.ended;
    return finish(parsed, ended?.paired ? { paired: ended.paired } : { nobody: ended?.nobody ?? 'gone' }, gate);
  } finally {
    server.close();
  }
}

/** The names that are taken on this machine, besides those of paired ones. */
function others(deps: Deps): { key: string; name: string }[] {
  return [deps.here, ...deps.hosts.map((x) => x.name)].map((name) => ({ key: '', name }));
}

async function fromServer<T>(what: Promise<T>): Promise<T> {
  try {
    return await what;
  } catch (e) {
    throw new Failure(errorText(e), 'refused', { cause: e });
  }
}

/** Ask the person whether that is the machine they mean, whose it is, and what it may. Null for a no. */
async function decide(
  who: Asking,
  given: Right[] | null,
  parsed: CommandLine,
  deps: Deps,
  signal: AbortSignal,
): Promise<Grant | null> {
  try {
    if (parsed.opts.json) {
      if (!/^y(es)?$/i.test((await ask('', deps, signal)).trim())) return null;
    } else if (!(await isYes(`Does ${who.name} show ${who.number}?`, deps, signal))) return null;
    const rights = given ?? (await choose(who.name, deps, signal));
    return rights.length ? { name: who.name, rights, accounts: null } : null;
  } catch (e) {
    if (signal.aborted) return null;
    throw e;
  }
}

async function choose(name: string, deps: Deps, signal: AbortSignal): Promise<Right[]> {
  const isOwn = await isYes(`Is ${name} a machine of your own?`, deps, signal);
  const chosen = new Set<Right>(isOwn ? RIGHTS : ['list']);
  for (;;) {
    out(`\n${view.rightsView(name, chosen)}\n`);
    const said = (await ask('Enter to allow what is ticked, a number to change one, n for no: ', deps, signal)).trim();
    if (!said) return RIGHTS.filter((r) => chosen.has(r));
    if (/^n(o)?$/i.test(said)) return [];
    for (const n of said.split(/[\s,]+/)) {
      const right = RIGHTS[Number(n) - 1];
      if (right && !chosen.delete(right)) chosen.add(right);
    }
  }
}

function finish(
  parsed: CommandLine,
  ended: { paired: { name: string } } | Extract<Ended, { nobody: string }>,
  gate: string,
): number {
  if ('paired' in ended) {
    const peer = readPeers(gate).find((p) => p.name === ended.paired.name);
    const { name } = ended.paired;
    const rights = [...(peer?.rights ?? [])];
    tell(parsed, { event: 'paired', name, rights, way: 'in' }, view.letInView(name, rights));
    return 0;
  }
  throw new Failure(view.NOBODY[ended.nobody], ended.nobody === 'late' ? 'timeout' : 'refused');
}

/** This machine was invited: go there with the text, show the number, and remember the machine once it said yes. */
async function beLetIn(parsed: CommandLine, h: Host, deps: Deps, pasted: string): Promise<number> {
  const invited = invitedBy(pasted, h);
  const { gate, machines } = linkFolders(h.stateDir);
  const own = loadKey(gate);
  if (invited.key === own.id) throw usage('that is the text of this machine; paste it on the other one');
  if (!parsed.opts.json) out(`${view.goingView(invited.relay)}\n`);
  const machine = { key: invited.key, open: () => roadThrough(gate, invited) };
  const answer = await join(machine, invited, deps.here, talking(own), ({ name, number }) => {
    const calls = nameFor(invited.key, name, []);
    tell(parsed, { event: 'number', name: calls, number }, view.numberView(calls, number));
  });
  if (!answer.ok) throw new Failure(answer.error, answer.code);
  const { rights } = answer.result;
  const names = [...readMachines(machines), ...readPeers(gate), ...others(deps)];
  const added = h.now();
  const linked: Linked = {
    key: invited.key,
    name: nameFor(invited.key, answer.result.name, names),
    relay: invited.relay,
    rights,
    host: null,
    added,
  };
  saveMachine(machines, linked);
  // The same machine may be in the config, for ssh. Only its key says so.
  const [bound = linked] = await bindHosts([linked], machines, deps);
  const name = bound.host ?? bound.name;
  tell(parsed, { event: 'paired', name, rights, way: 'out' }, view.wasLetInView(name, rights, bound.host !== null));
  return 0;
}

function invitedBy(pasted: string, h: Host): Invited {
  let invited: Invited;
  try {
    invited = readInvitation(pasted);
  } catch (e) {
    throw usage(errorText(e));
  }
  const problem = invited.relay === null ? null : relayProblem(invited.relay);
  if (problem !== null) throw usage(`the relay in that text cannot be used: ${problem}`);
  if (invited.relay === null && h.config.relay !== null)
    throw usage(
      'that machine is reached through the usual relays, and this one uses only its own. Name the same relay on both, under "link" in the config, or on neither',
    );
  return invited;
}
