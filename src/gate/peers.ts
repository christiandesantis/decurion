/**
 * The machines that may ask this one for something, and what each may ask for. The list is read again for
 * every call and for every line that goes out, so whoever is taken off it is out at once.
 */

import fs from 'node:fs';
import path from 'node:path';

import { readJson, withLock, writeJsonAtomic } from '../util/files.ts';
import { count, fields, isFields, items, oneOf, text } from '../util/unknown.ts';
import { RIGHTS, type Right } from './calls.ts';
import { isKey } from './keys.ts';

const UNUSED_MS = 30 * 86400000; // a machine that has not called for so long has to be paired again
const SEEN_EVERY_MS = 60000; // how exact the time of the last call is

export interface Peer {
  key: string;
  name: string; // what the person here calls it
  rights: readonly Right[];
  accounts: readonly string[] | null; // the only ones it knows of; null for all
  added: number;
}

const isRight = oneOf(RIGHTS);

const peersFile = (folder: string) => path.join(folder, 'peers.json');
const seenFile = (folder: string) => path.join(folder, 'seen.json');

function peerIn(v: unknown): Peer | null {
  const { key, rights, accounts, added, ...rest } = fields(v);
  const name = text(rest.name);
  if (!isKey(key) || name === null) return null;
  return {
    key,
    name,
    // A right that this version does not know gives nothing.
    rights: items(rights).filter(isRight),
    // Only a plain null means all: a limit that cannot be read lets nothing through.
    accounts: accounts === null ? null : items(accounts).filter((a) => typeof a === 'string'),
    added: count(added) ?? 0,
  };
}

export function readPeers(folder: string): Peer[] {
  return items(fields(readJson(peersFile(folder))).peers).flatMap((p) => peerIn(p) ?? []);
}

/** When a machine last called; 0 when it never did. */
export function lastSeen(folder: string, key: string): number {
  return count(fields(readJson(seenFile(folder)))[key]) ?? 0;
}

/** Whether a machine has not called for so long that it is let in no more. */
export function isUnused(folder: string, peer: Peer, now: number): boolean {
  return now - Math.max(peer.added, lastSeen(folder, peer.key)) >= UNUSED_MS;
}

/** The peer with that key; null when there is none, or when it has not called for too long. */
export function peerWith(folder: string, key: string, now: number): Peer | null {
  const peer = readPeers(folder).find((p) => p.key === key);
  return peer && !isUnused(folder, peer, now) ? peer : null;
}

export function noteSeen(folder: string, key: string, now: number): void {
  if (now - lastSeen(folder, key) < SEEN_EVERY_MS) return;
  const known = new Set(readPeers(folder).map((p) => p.key));
  const seen = Object.entries(fields(readJson(seenFile(folder)))).filter(([k]) => known.has(k));
  writeJsonAtomic(seenFile(folder), { ...Object.fromEntries(seen), [key]: now }, 0o600);
}

function writePeers(folder: string, peers: readonly Peer[]): void {
  // Whoever was on a list that cannot be read would be gone after this.
  if (fs.existsSync(peersFile(folder)) && !isFields(readJson(peersFile(folder))))
    throw new Error(`${peersFile(folder)} cannot be read; put it right or delete it first`);
  writeJsonAtomic(peersFile(folder), { peers }, 0o600);
}

/** Let a machine in, or change what it may do. */
export function savePeer(folder: string, peer: Peer): void {
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  withLock(peersFile(folder), () => {
    writePeers(folder, [...readPeers(folder).filter((p) => p.key !== peer.key), peer]);
  });
}

/** Take a machine off the list, which also ends what it has open; false when it was not on it. */
export function removePeer(folder: string, key: string): boolean {
  if (!readPeers(folder).some((p) => p.key === key)) return false;
  withLock(peersFile(folder), () => {
    writePeers(
      folder,
      readPeers(folder).filter((p) => p.key !== key),
    );
  });
  return true;
}
