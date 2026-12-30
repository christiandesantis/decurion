/**
 * The way from a command to the server of the link on this machine: a socket, and a file in the folder of the
 * gate that says where it is and holds the token that every line starts with. Only the user can read that. A
 * command asks here for a road to another machine, since only the server knows how to get one, and for an
 * invitation.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';

import { firstLine, linesOf, writeLine } from '../gate/lines.ts';
import { PROTOCOL } from '../gate/envelope.ts';
import { readJson } from '../util/files.ts';
import { errorText, fields, isObject, isText, shape, text, tryJson, type Fields } from '../util/unknown.ts';

const MAX_LINE = 64 * 1024; // bytes
const LINE_MS = 5000;
const WRITE_MS = 10000;
const ROAD_MS = 30000; // to reach another machine

export const OFF = 'the link is not running on this machine; agents link on starts it';

const doorFile = (folder: string) => path.join(folder, 'control.json');

const isDoor = shape({ socket: isText, token: isText });

/** Where to listen. On Windows any user can find a pipe and take its name first, so nobody can guess it. */
export function newDoor(folder: string): { socket: string; token: string } {
  const token = crypto.randomBytes(32).toString('base64url');
  const pipe = `\\\\.\\pipe\\${PROTOCOL}-${crypto.randomBytes(16).toString('hex')}`;
  return { socket: process.platform === 'win32' ? pipe : path.join(folder, 'control.sock'), token };
}

/** Tell the commands of this user where the server listens, once it does. */
export function tellDoor(folder: string, door: { socket: string; token: string }): void {
  fs.rmSync(doorFile(folder), { force: true });
  fs.writeFileSync(doorFile(folder), `${JSON.stringify(door)}\n`, { mode: 0o600 });
}

export function forgetDoor(folder: string): void {
  fs.rmSync(doorFile(folder), { force: true });
}

const isAsk = shape({ token: isText, do: isText, what: isObject });

/** What was asked on a stream; null for anybody without the token. */
export async function controlAsk(stream: Duplex, token: string): Promise<{ do: string; what: Fields } | null> {
  const line = await firstLine(stream, MAX_LINE, LINE_MS);
  const ask = line === null ? null : tryJson(line);
  if (!isAsk(ask)) return null;
  const [a, b] = [ask.token, token].map((t) => crypto.createHash('sha256').update(t).digest());
  return a && b && crypto.timingSafeEqual(a, b) ? ask : null;
}

async function ask(folder: string, verb: string, what: object): Promise<net.Socket> {
  const door = readJson(doorFile(folder));
  if (!isDoor(door)) throw new Error(OFF);
  const socket = net.connect(door.socket);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', () => {
      reject(new Error(OFF));
    });
  });
  socket.on('error', () => {}); // whoever reads it is told
  await writeLine(socket, JSON.stringify({ token: door.token, do: verb, what }), WRITE_MS);
  return socket;
}

function wellSaid(line: string | undefined | null): Fields {
  const said = fields(tryJson(line ?? ''));
  if (said.ok === true) return said;
  throw new Error(text(said.error) ?? 'the link on this machine hung up');
}

/** One question to the server. @throws when it does not run, or says no */
export async function askServer(folder: string, verb: string, what: object = {}): Promise<Fields> {
  const socket = await ask(folder, verb, what);
  try {
    return wellSaid(await firstLine(socket, MAX_LINE, WRITE_MS));
  } finally {
    socket.destroy();
  }
}

/** A talk with the server in lines, both ways, until either ends it. */
export async function talkToServer(
  folder: string,
  verb: string,
  what: object,
): Promise<{ next: () => Promise<Fields>; say: (what: object) => Promise<void>; close: () => void }> {
  const socket = await ask(folder, verb, what);
  const lines = linesOf(socket, MAX_LINE);
  return {
    next: async () => wellSaid((await lines.next()).value ?? null),
    say: (more) => writeLine(socket, JSON.stringify(more), WRITE_MS),
    close: () => {
      socket.destroy();
    },
  };
}

/** A road to another machine: from the first answer on the socket is that road. */
export async function roadThrough(folder: string, to: { key: string; relay: string | null }): Promise<Duplex> {
  const socket = await ask(folder, 'road', to);
  try {
    wellSaid(await firstLine(socket, MAX_LINE, ROAD_MS));
    return socket;
  } catch (e) {
    socket.destroy();
    throw new Error(errorText(e), { cause: e });
  }
}
