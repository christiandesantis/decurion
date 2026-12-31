/** The command line as a command, its words and its flags. */

import { usage } from '../util/errors.ts';

// By the name on the command line, what the commands call it.
const VALUE_FLAGS = {
  host: 'host',
  name: 'name',
  worktree: 'worktree',
  model: 'model',
  effort: 'effort',
  account: 'account',
  project: 'project',
  path: 'path',
  lines: 'lines',
  turns: 'turns',
  limit: 'limit',
  offset: 'offset',
  prompts: 'prompts',
  note: 'note',
  handoff: 'handoff',
  from: 'from',
  interval: 'interval',
  origin: 'origin',
  timeout: 'timeout',
  allow: 'allow',
} as const;
const BOOL_FLAGS = {
  json: 'json',
  all: 'all',
  full: 'full',
  'dry-run': 'dryRun',
  help: 'help',
  version: 'version',
  tools: 'tools',
  yes: 'yes',
  unfinished: 'unfinished',
  self: 'self',
  verify: 'verify',
  print: 'print',
  'last-message': 'lastMessage',
  subagents: 'subagents',
  ended: 'ended',
  wake: 'wake',
  ssh: 'ssh',
  'remote-control': 'remoteControl',
  'no-remote-control': 'noRemoteControl',
} as const;
const SHORT: ReadonlyMap<string, string> = new Map([
  ['h', 'help'],
  ['n', 'name'],
  ['v', 'version'],
  ['w', 'worktree'],
]);

type ValueFlag = keyof typeof VALUE_FLAGS;
type BoolFlag = keyof typeof BOOL_FLAGS;

/** The flags of a command line. `letters` are the one-letter flags of hosts. */
export type Options = Partial<Record<(typeof VALUE_FLAGS)[ValueFlag], string | undefined>> &
  Partial<Record<(typeof BOOL_FLAGS)[BoolFlag], true | undefined>> & { letters?: string[] };

/** A command line, taken apart. Everything after `--` is in `after`, as it was. */
export interface CommandLine {
  cmd: string | null;
  positional: string[];
  opts: Options;
  after: string[];
}

function isValueFlag(name: string): name is ValueFlag {
  return Object.hasOwn(VALUE_FLAGS, name);
}

function isBoolFlag(name: string): name is BoolFlag {
  return Object.hasOwn(BOOL_FLAGS, name);
}

/**
 * `[command] [positionals] [--flag value | --flag=value | --bool | -r] [-- text...]`.
 * Flags go anywhere. Everything after `--` is kept verbatim, for a prompt that starts with a dash.
 * `hostFlags` are the one-letter flags the config gives its hosts.
 */
export function parse(
  argv: readonly string[],
  { hostFlags = [] }: { hostFlags?: readonly string[] } = {},
): CommandLine {
  const words = [...argv];
  const opts: Options = {};
  const positional: string[] = [];
  let after: string[] = [];
  for (let word = words.shift(); word !== undefined; word = words.shift()) {
    if (word === '--') {
      after = words.splice(0);
      break;
    }
    const [, long, value] = /^--([a-z][a-z-]+)(?:=([\s\S]*))?$/.exec(word) ?? [];
    const [, letter] = /^-([A-Za-z])$/.exec(word) ?? [];
    if (letter !== undefined && hostFlags.includes(letter)) {
      (opts.letters ??= []).push(letter);
      continue;
    }
    if (long === undefined && letter === undefined) {
      if (/^--[a-z](=|$)/.test(word)) throw usage(`unknown flag ${word}`);
      positional.push(word);
      continue;
    }
    const name = long ?? SHORT.get(letter ?? '');
    if (name === undefined) throw usage(`unknown flag ${word}`);
    if (isBoolFlag(name)) {
      if (value !== undefined) throw usage(`--${name} takes no value`);
      opts[BOOL_FLAGS[name]] = true;
    } else if (isValueFlag(name)) {
      const given = value ?? words.shift();
      if (given === undefined) throw usage(`--${name} needs a value`);
      opts[VALUE_FLAGS[name]] = given;
    } else {
      throw usage(`unknown flag --${name}`);
    }
  }
  const [cmd = null, ...rest] = positional;
  return { cmd, positional: rest, opts, after };
}
