/** What both kinds of service files need. */

import { harnesses } from '../harness/index.ts';
import type { Host } from '../host/context.ts';
import type { Env } from '../util/programs.ts';

// What they need from the shell that installs them; systemd and launchd start with a bare environment.
const KEPT_ENV = [
  'PATH',
  ...harnesses.map((x) => x.folderVar),
  'XDG_CONFIG_HOME',
  'XDG_STATE_HOME',
  'AGENTS_CONFIG',
  'AGENTS_STATE_DIR',
  'AGENTS_CLAUDE_BIN',
  'AGENTS_CODEX_BIN',
  'AGENTS_HOST',
];

/** The variables that are set and can stand in such a file. */
export function keptEnv(env: Env): [name: string, value: string][] {
  return KEPT_ENV.flatMap((name) => {
    const value = env[name];
    return value && !/[\n\r]/.test(value) ? [[name, value]] : [];
  });
}

/** What the files are made from. */
export interface Runs {
  node: string;
  script: string; // agents.js
  env: Env;
  log: string; // takes what goes wrong, where the system keeps no log of its own
}

/** The server of the link as a service of its own, beside those that bring sessions back. */
export interface LinkManager {
  name: string; // its file
  atLogin: boolean;
  log: (runs: Runs) => string; // the command that shows what it said
  file: (runs: Runs) => string;
  on: (h: Host, dir: string) => void;
  off: (h: Host) => void;
}

/** What a system has to start programs by itself: systemd, or launchd. */
export interface Manager {
  names: readonly string[]; // its files
  former: readonly string[]; // those that an earlier version wrote
  shown: readonly string[]; // those a person wants to know about
  atLogin: boolean; // whether it starts them at login and not at boot
  dir: (h: Host) => string;
  files: (runs: Runs) => Record<string, string>;
  node: (h: Host, node: string) => string; // the Node to write into them
  ready: (h: Host) => void; // refuses when it does not answer
  on: (h: Host, dir: string) => void;
  off: (h: Host, present: readonly string[]) => void;
  removed: (h: Host) => void;
  enabled: (h: Host, name: string) => boolean;
  linger: (h: Host) => boolean | null; // whether they start without a login; null when that is no question
}
