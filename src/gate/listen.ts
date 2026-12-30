/** Listening on a socket of this machine, or a pipe on Windows. */

import fs from 'node:fs';
import net from 'node:net';

import { errorCode } from '../util/unknown.ts';

const WHY: ReadonlyMap<string, string> = new Map([
  ['EADDRINUSE', 'something already listens there'],
  ['EINVAL', 'that is too long for a socket'],
]);

/** Whether something answers on a socket, or only its file was left behind. */
function answers(socket: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.connect(socket);
    probe.once('connect', () => {
      probe.destroy();
      resolve(true);
    });
    probe.once('error', () => {
      resolve(false);
    });
  });
}

/**
 * Listen until the process ends. Only the user may connect, and with `shared` the group of the socket.
 * @throws when another process already listens there
 */
export async function listenOn(
  socket: string,
  shared: boolean,
  connected: (stream: net.Socket) => void,
): Promise<net.Server> {
  const isFile = process.platform !== 'win32';
  if (isFile && fs.existsSync(socket)) {
    if (await answers(socket)) throw new Error(`${socket}: ${WHY.get('EADDRINUSE')}`);
    fs.unlinkSync(socket);
  }
  const server = net.createServer(connected);
  await new Promise<void>((resolve, reject) => {
    server.once('error', (e) => {
      const why = WHY.get(errorCode(e) ?? '');
      reject(why ? new Error(`${socket}: ${why}`) : e);
    });
    // Nobody but the user gets in between this and the line after it.
    const before = isFile ? process.umask(0o177) : 0;
    server.listen(socket, resolve);
    if (isFile) process.umask(before);
  });
  if (isFile && shared) fs.chmodSync(socket, 0o660);
  return server;
}
