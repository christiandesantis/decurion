/** The machines that this one may ask over the link: what a pairing left behind on the side that asked for it. */

import fs from 'node:fs';
import path from 'node:path';

import { RIGHTS } from '../gate/calls.ts';
import { isKey } from '../gate/keys.ts';
import { ownFolder, readJson, withLock, writeJsonAtomic } from '../util/files.ts';
import { fields, isNumber, isText, listOf, needed, oneOf, orNull, shape, type Guarded } from '../util/unknown.ts';

const isLinked = shape({
  key: needed(isKey),
  name: needed(isText), // what it is called here
  relay: orNull(isText),
  rights: listOf(oneOf(RIGHTS)), // what it said that this one may ask for
  host: orNull(isText), // the host in the config that is the same machine
  added: isNumber,
});

export type Linked = Guarded<typeof isLinked>;

const isMachines = shape({ machines: listOf(isLinked) });

export function readMachines(file: string): Linked[] {
  return isMachines.read(fields(readJson(file)))?.machines ?? [];
}

/** Change the list. @throws when what is there cannot be read, because it would be gone after this */
export function changeMachines(file: string, change: (machines: readonly Linked[]) => readonly Linked[]): void {
  ownFolder(path.dirname(file));
  withLock(file, () => {
    if (fs.existsSync(file) && readJson(file) === null)
      throw new Error(`${file} cannot be read; put it right or delete it first`);
    writeJsonAtomic(file, { machines: change(readMachines(file)) }, 0o600);
  });
}

export function saveMachine(file: string, machine: Linked): void {
  changeMachines(file, (all) => [...all.filter((m) => m.key !== machine.key), machine]);
}

/** A name for a machine: what it calls itself in plain letters, and a number when another key has that name. */
export function nameFor(key: string, wanted: string, others: readonly { key: string; name: string }[]): string {
  const known = others.find((o) => o.key === key);
  if (known) return known.name;
  const plain =
    wanted
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+/, '')
      .slice(0, 32)
      .replace(/-+$/, '') || 'machine';
  const taken = new Set(others.map((o) => o.name));
  if (!taken.has(plain)) return plain;
  for (let n = 2; ; n++) if (!taken.has(`${plain}-${n}`)) return `${plain}-${n}`;
}
