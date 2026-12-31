/** The inbox of a session: the form of a message from another session, and delivering one. */

import crypto from 'node:crypto';
import net from 'node:net';
import path from 'node:path';

import { Failure } from '../../util/errors.ts';
import { readJson } from '../../util/files.ts';
import type { Env } from '../../util/programs.ts';
import { NAME_MAX, plainName } from '../../util/text.ts';
import { fields, text } from '../../util/unknown.ts';
import type { Machine } from '../contract.ts';
import type { AsksFirst, Message, Registered, RootRef } from '../types.ts';

const SEND_TIMEOUT_MS = 5000; // connecting and writing one line to a local socket

/**
 * The permission class the receiver weighs a message by: `bypass` for a sender in
 * bypassPermissions mode, `prompting` for any other mode, null when the mode is unknown.
 */
export function permissionClass(mode: string | null): AsksFirst {
  if (!mode) return null;
  return mode === 'bypassPermissions' ? 'bypass' : 'prompting';
}

/**
 * The `<cross-session-message>` wrapper, attributes in the order the receiver's parser expects
 * (from, from-name, from-mode); an attribute that is not given is left out.
 */
export function wrapper({
  from,
  fromName,
  fromMode,
  body,
}: {
  from: string | null;
  fromName: string;
  fromMode: AsksFirst;
  body: string;
}): string {
  const attrs = [
    from ? ` from="${from}"` : '',
    ` from-name="${plainName(fromName, 2 * NAME_MAX)}"`,
    fromMode ? ` from-mode="${fromMode}"` : '',
  ].join('');
  return `<cross-session-message${attrs}>\n${body}\n</cross-session-message>`;
}

/** A message in the keys and the order that SendMessage writes them, `from` only with an address to answer to. */
export interface Frame {
  msgV: 1;
  msg_id: string;
  type: 'user';
  message: { role: 'user'; content: string };
  priority: 'next';
  from?: string;
}

/**
 * What is written to the receiver's socket for a message. Nothing in its words can end the wrapper or
 * begin another one, wherever they come from.
 */
export function frameOf({ id, text, note, from: { name, address, mode } }: Message): Frame {
  const words = text.replace(/<(\/?cross-session-message)/gi, '&lt;$1');
  const body = note ? `${words}\n\n${note}` : words;
  return {
    msgV: 1,
    msg_id: id,
    type: 'user',
    message: { role: 'user', content: wrapper({ from: address, fromName: name, fromMode: mode, body }) },
    priority: 'next',
    ...(address ? { from: address } : {}),
  };
}

/**
 * The line that opens a connection to a session's named pipe on Windows. Claude Code keeps a key
 * for other sessions of the same user next to the registry entry, in `<pid>.<sha256 of the pipe
 * name in lower case>.key`, and drops a connection that does not start with it. That key is not
 * CLAUDE_CODE_MESSAGING_TOKEN, which marks a message as the receiving session's own and must not
 * be used here.
 * @returns null when there is no such key
 */
export function pipeAuth(root: RootRef, pid: number, socket: string): string | null {
  const name = crypto.createHash('sha256').update(socket.toLowerCase()).digest('hex');
  const token = text(fields(readJson(path.join(root.dir, 'sessions', `${pid}.${name}.key`))).peerToken);
  return token === null ? null : JSON.stringify({ type: 'auth', token });
}

/** The system took all of a message for a session, which did not read it in time. It still can. */
export class NotRead extends Error {}

/**
 * Write to a Unix socket or a Windows named pipe and close it; resolves once the far side has it, rejects on an error or after a timeout.
 * @throws {NotRead}
 */
function writeSocket(socketPath: string, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socketPath);
    const timer = setTimeout(() => {
      const why = `no answer within ${SEND_TIMEOUT_MS / 1000} s`;
      reject(c.writableFinished ? new NotRead(why) : new Error(why));
      c.destroy();
    }, SEND_TIMEOUT_MS);
    c.on('connect', () => c.end(text));
    c.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    c.on('close', (hadError) => {
      clearTimeout(timer);
      if (!hadError) resolve();
    });
  });
}

/** Why a running session cannot take a message from here, or null when it can. */
export function inboxProblem(
  h: Machine,
  root: RootRef,
  reg: Registered | null | undefined,
  selfSocket?: string,
): string | null {
  if (!reg?.socket) return 'has no messaging socket in its registry entry';
  if (reg.protocol !== 1) return `speaks peer protocol ${reg.protocol ?? '(none)'}; agents send writes version 1`;
  if (selfSocket && reg.socket === selfSocket) return 'is the session sending the message';
  if (h.platform === 'win32' && !(/^\\\\[.?]\\pipe\\/i.test(reg.socket) && pipeAuth(root, reg.pid, reg.socket)))
    return 'left no key for its message pipe that this can read, so it would drop the message';
  return null;
}

/** Write a message to a session's inbox; resolves once the session has it. */
export async function deliver(h: Machine, root: RootRef, reg: Registered, message: Frame): Promise<void> {
  if (!reg.socket) throw new Failure('it has no inbox');
  const auth = h.platform === 'win32' ? pipeAuth(root, reg.pid, reg.socket) : null;
  await writeSocket(reg.socket, `${auth ? `${auth}\n` : ''}${JSON.stringify(message)}\n`);
}

/** The session this process runs inside and its config folder, from what Claude Code sets in its environment; null outside one. */
export function selfOf(env: Env, home: string): { pid: number; socket: string; configDir: string } | null {
  const pid = Number(env.CLAUDE_PID);
  return Number.isInteger(pid) && pid > 0 && env.CLAUDE_CODE_MESSAGING_SOCKET
    ? {
        pid,
        socket: env.CLAUDE_CODE_MESSAGING_SOCKET,
        configDir: env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(home, '.claude'),
      }
    : null;
}

/** The inbox of the session this process runs inside; undefined outside one. */
export function selfSocket(env: Env): string | undefined {
  return env.CLAUDE_CODE_MESSAGING_SOCKET;
}

/** The conversation this process runs in; null outside one. */
export function selfSessionId(env: Env): string | null {
  return env.CLAUDE_CODE_SESSION_ID || null;
}

/** The address of a session's inbox for another session, or null when it has none that the receiver would read. */
export function addressOf(socket: string | null): string | null {
  // The receiver's parser takes only these characters.
  return socket && /^[A-Za-z0-9%:_/.\\-]+$/.test(socket) ? `uds:${socket}` : null;
}
