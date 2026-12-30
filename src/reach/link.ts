/**
 * The way to another machine over the link. It carries what a right is named for: looking, reading and a
 * message. When it fails that is said, and nothing changes over to another way by itself.
 */

import type { Duplex } from 'node:stream';

import { rightFor, type Right } from '../gate/calls.ts';
import { loadKey } from '../gate/keys.ts';
import type { Answers, FarOp, Reply, Request } from '../host/protocol.ts';
import { PLAIN, type Plain } from '../link/calls.ts';
import { createClient, type Client } from '../link/client.ts';
import type { Linked } from '../link/machines.ts';
import { roadThrough } from '../road/control.ts';
import { oneOf } from '../util/unknown.ts';

/** How this machine goes to others over the link. */
export interface LinkWay {
  client: () => Client;
  open: (to: Linked) => Promise<Duplex>;
  /** A machine said what this one may ask for, which was another thing before. */
  learned: (to: Linked, rights: readonly Right[]) => void;
}

/** Through the server of the link on this machine. The key is only made and read when it is needed. */
export function linkWay(folder: string, learned: LinkWay['learned']): LinkWay {
  let client: Client | null = null;
  return {
    client: () => (client ??= createClient(loadKey(folder))),
    open: ({ key, relay }) => roadThrough(folder, { key, relay }),
    learned,
  };
}

const isPlain = oneOf(PLAIN);

/** The right that a request needs; null for one that the link does not carry. */
export function rightOf(req: Request<FarOp>): Right | null {
  if (req.op === 'send') return 'message';
  return isPlain(req.op) ? rightFor(req.op, { ...req }) : null;
}

type Said<O extends FarOp> = Reply<Answers[O]>;

function machineOf(to: Linked, way: LinkWay) {
  return { key: to.key, open: () => way.open(to) };
}

/** What a machine says now that this one may ask for; it is told to `learned` when that is another thing than before. */
export async function askRights(to: Linked, way: LinkWay): Promise<Reply<{ rights: Right[] }>> {
  const now = await way.client().may(machineOf(to, way));
  if (now.ok && now.result.rights.join() !== to.rights.join()) way.learned(to, now.result.rights);
  return now;
}

/** A plain question, as it is. */
export async function askPlain<O extends Plain>(to: Linked, req: Request<O>, way: LinkWay): Promise<Said<O>> {
  const reply = await way.client().call(machineOf(to, way), req.op, req);
  if (!reply.ok && reply.code === 'refused') await askRights(to, way);
  return reply;
}

/** A message. Which session it is, is asked before, so that nothing can fail once it was delivered. */
export async function sendOver(to: Linked, req: Request<'send'>, way: LinkWay): Promise<Said<'send'>> {
  const { query, account, verify, message } = req;
  const found = await askPlain(to, { op: 'resolve', query, account }, way);
  if (!found.ok) return found;
  const { session, root } = found.result;
  const words = { query, account, verify, text: message.text, from: message.from.name };
  const sent = await way.client().message(machineOf(to, way), words);
  if (!sent.ok) return sent;
  return { ok: true, result: { ...sent.result, session, root, notes: [] } };
}

const AGAIN_MS = 5000; // after a list that broke off

/** The list of a machine, each time it changes, and again from its start after the way broke off, until `wait` answers false. */
export async function* followOver(
  to: Linked,
  { lastMessage, subagents }: Request<'list'>,
  way: LinkWay,
  wait: (ms: number) => Promise<boolean>,
): AsyncGenerator<Said<'list'>, void> {
  do yield* way.client().watch(machineOf(to, way), { lastMessage, subagents });
  while (await wait(AGAIN_MS));
}
