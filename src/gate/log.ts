/** What was asked of this machine, by whom, and whether it was done: one line of JSON for each call. */

import fs from 'node:fs';
import path from 'node:path';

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
