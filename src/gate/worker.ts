/**
 * The way from the gate to the worker, which does what was asked: a socket in the worker's folder. The
 * two may run as different users. Then the folder belongs to a group that both are in, and nobody else
 * can reach the socket or read the token beside it, which every call starts with.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import type { Fields } from '../util/unknown.ts';
import { PROTOCOL } from './envelope.ts';
import { linesOf } from './lines.ts';
import type { Peer } from './peers.ts';

export const MAX_ANSWER = 8 * 1024 * 1024; // of one line; a longer conversation is read in parts

/** Where the worker listens. Windows has no sockets in folders but pipes, which any user can find: hence the token. */
export function workerSocket(folder: string): string {
  if (process.platform !== 'win32') return path.join(folder, 'worker.sock');
  const name = crypto.createHash('sha256').update(path.resolve(folder).toLowerCase()).digest('hex');
  return `\\\\.\\pipe\\${PROTOCOL}-${name.slice(0, 32)}`;
}

export function tokenFile(folder: string): string {
  return path.join(folder, 'worker.token');
}

/** What the gate says of the machine that asks. The worker goes by this and by nothing in the request. */
export type Asker = Pick<Peer, 'name' | 'rights' | 'accounts'>;

/**
 * Hand a call to the worker and give what it says, line by line, until it is done or `signal` ends it.
 * @throws when there is no worker
 */
export async function* askWorker(
  folder: string,
  call: { op: string; ask: Fields; peer: Asker },
  signal: AbortSignal,
): AsyncGenerator<string, void> {
  const token = fs.readFileSync(tokenFile(folder), 'utf8').trim();
  const socket = net.connect({ path: workerSocket(folder), signal });
  try {
    socket.write(`${JSON.stringify({ token, ...call })}\n`);
    yield* linesOf(socket, MAX_ANSWER);
  } finally {
    socket.destroy();
  }
}
