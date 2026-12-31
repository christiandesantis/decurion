/**
 * The two ways to a Codex server, as texts that go there and come back: the socket of the one that all
 * programs share, which speaks WebSocket, and a server of our own on its stdin and stdout, for as long as
 * it is needed.
 */

import cp from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import type { Duplex } from 'node:stream';

import type { Env } from '../../util/programs.ts';

export interface Wire {
  send: (text: string) => void;
  close: () => void;
}

/** What is told of what comes back. `lost` is called once, unless this side closed it. */
export interface Ear {
  heard: (text: string) => void;
  lost: (why: string) => void;
}

const CONNECT_MS = 5000;
const END_MS = 2000; // that a server of our own has to end by itself
const [CONTINUED, TEXT, CLOSE, PING, PONG] = [0, 1, 8, 9, 10];

/** A WebSocket frame from a client, whose content has to be masked (RFC 6455). */
export function frame(kind: number, body: Buffer): Buffer {
  const mask = crypto.randomBytes(4);
  const size = body.length;
  let head: Buffer;
  if (size < 126) head = Buffer.from([0x80 | kind, 0x80 | size]);
  else if (size < 65536) {
    head = Buffer.from([0x80 | kind, 0x80 | 126, 0, 0]);
    head.writeUInt16BE(size, 2);
  } else {
    head = Buffer.alloc(10);
    head.writeUInt8(0x80 | kind, 0);
    head.writeUInt8(0x80 | 127, 1);
    head.writeBigUInt64BE(BigInt(size), 2);
  }
  return Buffer.concat([head, mask, body.map((byte, i) => byte ^ (mask[i & 3] ?? 0))]);
}

/** Takes the bytes of a server as they come and gives each whole frame of it. */
export function reader(whole: (kind: number, body: Buffer) => void): (bytes: Buffer) => void {
  let rest = Buffer.alloc(0);
  let parts: Buffer[] = [];
  return (bytes) => {
    rest = Buffer.concat([rest, bytes]);
    while (rest.length >= 2) {
      const [first = 0, second = 0] = rest;
      const short = second & 0x7f;
      const start = short === 126 ? 4 : short === 127 ? 10 : 2;
      if (rest.length < start) return;
      const size = short === 126 ? rest.readUInt16BE(2) : short === 127 ? Number(rest.readBigUInt64BE(2)) : short;
      if (rest.length < start + size) return;
      const body = rest.subarray(start, start + size);
      rest = rest.subarray(start + size);
      const kind = first & 0x0f;
      if (kind !== CONTINUED && kind !== TEXT) {
        whole(kind, body);
        continue;
      }
      parts.push(body);
      if (!(first & 0x80)) continue;
      whole(TEXT, Buffer.concat(parts));
      parts = [];
    }
  };
}

/** Connect to the server that listens on a socket. Rejects when none does. */
export function overSocket(socketPath: string, ear: Ear): Promise<Wire> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath,
      path: '/',
      timeout: CONNECT_MS,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
      },
    });
    req.on('timeout', () => req.destroy(new Error('it does not answer')));
    req.on('error', reject);
    req.on('response', (res) => {
      res.resume();
      reject(new Error(`it answered ${res.statusCode} instead of opening a connection`));
    });
    req.on('upgrade', (_res, stream: Duplex, head: Buffer) => {
      let open = true;
      const read = reader((kind, body) => {
        if (kind === TEXT) ear.heard(body.toString('utf8'));
        else if (kind === PING) stream.write(frame(PONG, body));
        else if (kind === CLOSE) stream.end();
      });
      stream.on('data', read);
      stream.on('error', () => {}); // its close says so too
      stream.on('close', () => {
        if (open) ear.lost('the Codex server is gone');
        open = false;
      });
      if (head.length) read(head);
      resolve({
        send: (text) => stream.write(frame(TEXT, Buffer.from(text))),
        close: () => {
          open = false;
          // Not left to the other side, or a command would wait for it before it ends.
          stream.end(frame(CLOSE, Buffer.alloc(0)), () => stream.destroy());
        },
      });
    });
    req.end();
  });
}

/** Run a server of our own. It ends when its stdin does, or is ended, so nothing is left running. */
export function overProgram(bin: string, args: readonly string[], env: Env, ear: Ear): Wire {
  const child = cp.spawn(bin, args, { env, stdio: ['pipe', 'pipe', 'ignore'] });
  let open = true;
  let rest = '';
  const lost = (why: string) => {
    if (open) ear.lost(why);
    open = false;
  };
  child.on('error', (e) => {
    lost(e.message);
  });
  child.on('exit', (code) => {
    lost(`its server ended (${code})`);
  });
  child.stdin.on('error', () => {}); // its exit says so too
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    const lines = (rest + text).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) if (line) ear.heard(line);
  });
  return {
    send: (text) => child.stdin.write(`${text}\n`),
    close: () => {
      open = false;
      child.stdin.end();
      const timer = setTimeout(() => child.kill('SIGKILL'), END_MS);
      child.once('exit', () => {
        clearTimeout(timer);
      });
      if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) clearTimeout(timer);
    },
  };
}
