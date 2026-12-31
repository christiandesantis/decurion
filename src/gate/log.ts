/** What was asked of this machine, by whom, and whether it was done: one line of JSON for each call. */

import fs from 'node:fs';
import path from 'node:path';

import { plainName } from '../util/text.ts';
import { fields, isText, text, tryJson } from '../util/unknown.ts';

const MAX_BYTES = 1024 * 1024; // then a new file is begun; the one before is kept
const STRANGERS_EVERY_MS = 60000;

export interface Entry {
  peer: string;
  key: string;
  op: string;
  about: string | null; // the session that was meant, never what was said or searched for
  outcome: string;
  ms: number;
}

export interface Log {
  call: (entry: Entry) => void;
  stranger: (key: string) => void;
}

/** What another machine wrote, on one line. */
const plainOrNull = (s: string | null) => s && plainName(s, 80);

/** What a machine did last. */
export interface LastCall {
  at: string;
  op: string;
  about: string | null;
  outcome: string;
}

export const CODE_TWICE = 'the code came twice';

/** From the log: the last call of each machine by its key, and when two machines last came with one code. */
export function lastCalls(
  folder: string,
  keys: readonly string[],
): { byKey: Map<string, LastCall>; codeTwiceAt: string | null } {
  const byKey = new Map<string, LastCall>();
  let codeTwiceAt: string | null = null;
  for (const name of ['calls.log.1', 'calls.log']) {
    const file = path.join(folder, name);
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const { at, key, op, about, outcome } = fields(tryJson(line));
      if (!isText(at) || !isText(key) || !isText(op) || !isText(outcome)) continue;
      if (outcome === CODE_TWICE) codeTwiceAt = at;
      const whole = keys.find((k) => k.startsWith(key));
      if (whole !== undefined) byKey.set(whole, { at, op: plainName(op), about: plainOrNull(text(about)), outcome });
    }
  }
  return { byKey, codeTwiceAt };
}

const short = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}...` : s);

export function openLog(folder: string, now: () => number): Log {
  const file = path.join(folder, 'calls.log');
  const strangers = { since: 0, count: 0 };
  const write = (entry: object) => {
    try {
      if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_BYTES) fs.renameSync(file, `${file}.1`);
      fs.appendFileSync(file, `${JSON.stringify({ at: new Date(now()).toISOString(), ...entry })}\n`, { mode: 0o600 });
    } catch {
      // A full disk must not lock the owner out of the machine.
    }
  };
  return {
    call: ({ peer, key, op, about, outcome, ms }) => {
      write({ peer, key: key.slice(0, 8), op: short(op, 40), about: about && short(about, 80), outcome, ms });
    },
    // One line in a while for all of them, or somebody could push the rest out of the file.
    stranger: (key) => {
      strangers.count += 1;
      if (now() - strangers.since < STRANGERS_EVERY_MS) return;
      write({ strangers: strangers.count, key: key.slice(0, 8) });
      strangers.since = now();
      strangers.count = 0;
    },
  };
}
