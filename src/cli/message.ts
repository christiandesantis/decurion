/** The message `agents send` writes: who it says it is from, and how it can be answered. */

import crypto from 'node:crypto';
import os from 'node:os';

import * as harness from '../harness/index.ts';
import { roots } from '../host/folders.ts';
import { usage } from '../util/errors.ts';
import { samePath } from '../util/files.ts';
import { shq } from '../util/text.ts';
import type { Frame, PermissionClass } from '../harness/index.ts';
import type { Host } from '../host/context.ts';

function safeUser(): string {
  try {
    return os.userInfo().username;
  } catch {
    return 'unknown';
  }
}

/** Who sends a message: a session, which can be answered, or somebody at a terminal. */
export type Sender =
  | {
      kind: 'session';
      host: string;
      account: string;
      name: string;
      ref: string; // what a command calls it
      socket: string;
      mode: string | null; // its permission mode
    }
  | { kind: 'terminal'; host: string; user: string };

/** A message ready to be delivered, and what it says of its sender. */
export interface Message {
  frame: Frame;
  msgId: string;
  fromName: string;
  from: string | null; // the address to answer to
  fromMode: PermissionClass | null;
  hint: string | null; // how to answer when there is no address
  native: boolean; // whether Claude Code's own SendMessage would reach the receiver too
}

/**
 * Who is sending: the Claude Code session this runs inside (its registry entry names it, its
 * socket and its permission mode), or a terminal.
 */
export function senderIdentity(h: Host, hostName: string): Sender {
  const env = h.env;
  const self = harness.selfOf(env, h.home);
  const terminal: Sender = { kind: 'terminal', host: hostName, user: env.USER || env.USERNAME || safeUser() };
  if (!self) return terminal;
  const root = roots(h).find((r) => samePath(r.dir, self.configDir));
  const reg = root && harness.registry(root).find((e) => e.pid === self.pid);
  if (!root || !reg) return terminal;
  const mode = harness.lastPermissionMode(harness.transcriptFile(root, reg, null));
  const ref = reg.name || reg.id || (reg.sessionId ?? '').slice(0, 8) || String(self.pid);
  return {
    kind: 'session',
    host: hostName,
    account: root.account,
    name: reg.name || ref,
    ref,
    socket: reg.socket || self.socket,
    mode,
  };
}

/**
 * The message for one receiver: the wrapper's attributes and any reply line, from who sends
 * it and where the receiver is. A session on the same host gives its socket as `from`, so a
 * plain SendMessage answers it; on another host that path means nothing, so the body ends with
 * the command that answers instead. A terminal has no address at all.
 */
export function build({
  sender,
  target,
  body,
  msgId = crypto.randomUUID(),
}: {
  sender: Sender;
  target: { host: string; account: string };
  body: string;
  msgId?: string;
}): Message {
  const text = body.replace(/\s+$/, '');
  if (!text) throw usage('the message is empty');
  const { from, fromMode, hint, ...said } = introduction(sender, sender.host === target.host);
  const fromName = harness.sanitizeName(said.fromName, 80);
  const content = harness.wrapper({ from, fromName, fromMode, body: hint ? `${text}\n\n${hint}` : text });
  const native = sender.kind === 'session' && sender.host === target.host && sender.account === target.account;
  return { frame: harness.frame({ msgId, content, from }), msgId, fromName, from, fromMode, hint, native };
}

/** How a sender presents itself, and how it can be answered. */
function introduction(sender: Sender, sameHost: boolean): Pick<Message, 'fromName' | 'from' | 'fromMode' | 'hint'> {
  if (sender.kind === 'terminal')
    return {
      fromName: `terminal (${harness.sanitizeName(sender.user, 20)}@${sender.host})`,
      from: null,
      fromMode: null,
      hint: 'Sent with agents send from a terminal, not from a session, so there is no address to reply to.',
    };
  const { account, host, socket } = sender;
  // The receiver's parser takes only these characters in a reply address.
  const from = sameHost && /^[A-Za-z0-9%:_/.\\-]+$/.test(socket) ? `uds:${socket}` : null;
  return {
    fromName: `${harness.sanitizeName(sender.name)} (${account} account${sameHost ? '' : `, ${host}`})`,
    from,
    fromMode: harness.permissionClass(sender.mode),
    hint: from ? null : `Reply with: agents send ${shq(sender.ref)} --account ${account} --host ${host} "<your reply>"`,
  };
}
