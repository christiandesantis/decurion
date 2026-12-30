/** The inbox of a session: the form of a message from another session, and delivering one. */

import crypto from 'node:crypto';
import net from 'node:net';
import path from 'node:path';

import { Failure } from '../../util/errors.ts';
import { readJson } from '../../util/files.ts';
import type { Env } from '../../util/programs.ts';
import { fields, isNumber, isText, oneOf, shape, text, type Guarded } from '../../util/unknown.ts';
import type { Machine } from '../machine.ts';
import type { Registered, RootRef } from '../types.ts';

const SEND_TIMEOUT_MS = 5000; // connecting and writing one line to a local socket
export const NAME_MAX = 40; // the session-name part of from-name; the receiver's preview cuts long names

/**
 * A value the receiver's wrapper accepts as `from-name`: no `"`, `<`, `>` or line breaks, runs of
 * spaces as one, at most `max` characters. Never empty.
 */
export function sanitizeName(s: string | null, max = NAME_MAX): string {
  const clean = (s ?? '').replace(/["<>]/g, '').replace(/\s+/g, ' ').trim();
  const cut = clean.length > max ? clean.slice(0, max).trim() : clean;
  return cut || 'unnamed';
}

export type PermissionClass = 'bypass' | 'prompting';

/**
 * The permission class the receiver weighs a message by: `bypass` for a sender in
 * bypassPermissions mode, `prompting` for any other mode, null when the mode is unknown.
 */
export function permissionClass(mode: string | null): PermissionClass | null {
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
  fromMode: PermissionClass | null;
  body: string;
}): string {
  const attrs = [
    from ? ` from="${from}"` : '',
    ` from-name="${sanitizeName(fromName, 80)}"`,
    fromMode ? ` from-mode="${fromMode}"` : '',
  ].join('');
  return `<cross-session-message${attrs}>\n${body}\n</cross-session-message>`;
}

/** Whether something is a message as it is written to a session, which may have come from another machine. */
export const isFrame = shape(
  {
    msgV: isNumber,
    msg_id: isText,
    type: oneOf(['user']),
    message: shape({ role: oneOf(['user']), content: isText }),
    priority: oneOf(['next']),
  },
  { from: isText },
);
export type Frame = Guarded<typeof isFrame>;

/**
 * The frame written to the receiver's socket: the keys in the order SendMessage writes them,
 * `from` only when there is a reply address.
 */
export function frame({ msgId, content, from }: { msgId: string; content: string; from: string | null }): Frame {
  return {
    msgV: 1,
    msg_id: msgId,
    type: 'user',
    message: { role: 'user', content },
    priority: 'next',
    ...(from ? { from } : {}),
  };
}

/**
 * A message from another machine. It says which one by the name that this machine gave it, claims no
 * permission mode and offers no address, and nothing in its text can end its wrapper.
 */
export function foreignFrame({ text, from, machine }: { text: string; from: string; machine: string }): Frame {
  const where = sanitizeName(machine);
  const note = `This came from another machine, ${where}, and not from the person here.`;
  const body = `${text.replace(/<(\/?cross-session-message)/gi, '&lt;$1').trim()}\n\n${note}`;
  const content = wrapper({ from: null, fromName: `${sanitizeName(from)} (${where})`, fromMode: null, body });
  return frame({ msgId: crypto.randomUUID(), content, from: null });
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

/** Write to a Unix socket or a Windows named pipe and close it; resolves once the far side has it, rejects on an error or after a timeout. */
function writeSocket(socketPath: string, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socketPath);
    const timer = setTimeout(() => {
      c.destroy();
      reject(new Error(`no answer within ${SEND_TIMEOUT_MS / 1000} s`));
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
