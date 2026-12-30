/** The message `agents send` writes: who it says it is from, and how it can be answered. */

import crypto from 'node:crypto';
import os from 'node:os';

import { harnesses, harnessOf } from '../harness/index.ts';
import type { HarnessId, Message, Self } from '../harness/index.ts';
import { roots } from '../host/folders.ts';
import type { Host } from '../host/context.ts';
import { usage } from '../util/errors.ts';
import { NAME_MAX, plainName, shq } from '../util/text.ts';

function safeUser(): string {
  try {
    return os.userInfo().username;
  } catch {
    return 'unknown';
  }
}

/** Who sends a message: a session, which can be answered, or somebody at a terminal. */
export type Sender = ({ kind: 'session'; host: string } & Self) | { kind: 'terminal'; host: string; user: string };

/** A message ready to be sent, and whether the sender's harness could have reached the receiver by itself. */
export interface Outgoing {
  message: Message;
  native: boolean;
}

/** Who is sending: the session this runs inside, whichever harness keeps it, or a terminal. */
export function senderIdentity(h: Host, hostName: string): Sender {
  for (const harness of harnesses) {
    const own = roots(h).filter((r) => harnessOf(r) === harness);
    const self = harness.self(h, own);
    if (self) return { kind: 'session', host: hostName, ...self };
  }
  return { kind: 'terminal', host: hostName, user: h.env.USER || h.env.USERNAME || safeUser() };
}

/**
 * The message for one receiver, from who sends it and where the receiver is. A session of the same harness on
 * the same host gives its address, so its harness can answer by itself. To any other the address means
 * nothing, so the command that answers comes instead. A terminal cannot be answered at all.
 */
export function build({
  sender,
  target,
  body,
  id = crypto.randomUUID(),
}: {
  sender: Sender;
  target: { host: string; account: string; harness: HarnessId };
  body: string;
  id?: string;
}): Outgoing {
  const text = body.replace(/\s+$/, '');
  if (!text) throw usage('the message is empty');
  if (sender.kind === 'terminal') {
    const from = { name: `terminal (${plainName(sender.user, 20)}@${sender.host})`, address: null, mode: null };
    const note = 'Sent with agents send from a terminal, not from a session, so there is no address to reply to.';
    return { message: { id, text, note, from }, native: false };
  }
  const { account, host, mode, ref } = sender;
  const sameHost = host === target.host;
  const sameHarness = harnessOf(sender) === harnessOf(target);
  const address = sameHost && sameHarness ? sender.address : null;
  const name = `${plainName(sender.name)} (${account} account${sameHost ? '' : `, ${host}`})`;
  const answer = `Reply with: agents send ${shq(ref)} --account ${account} --host ${host} "<your reply>"`;
  return {
    message: {
      id,
      text,
      note: address ? null : answer,
      from: { name: plainName(name, 2 * NAME_MAX), address, mode },
    },
    native: sameHost && sameHarness && account === target.account,
  };
}
