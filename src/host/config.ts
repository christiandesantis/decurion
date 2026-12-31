/** The config file, checked, and where state is kept. */

import fs from 'node:fs';
import path from 'node:path';

import { Failure } from '../util/errors.ts';
import { isDir } from '../util/files.ts';
import type { Env } from '../util/programs.ts';
import { relayProblem } from '../util/relay.ts';
import { HARNESSES, type HarnessId } from '../harness/types.ts';
import { errorCode, errorText, isFields, oneOf, parseJson, type Fields } from '../util/unknown.ts';

export const APP = 'decurion'; // names the config and state folders and what `agents service` installs
export const FORMER = 'session-herd'; // the same up to 0.2.0, whose folders go on being used where they are
export const DEFAULT_ACCOUNT = 'default';
const CONFIG_KEYS = [
  'remoteControl',
  'claude',
  'codex',
  'projectsRoot',
  'defaultFolder',
  'defaultAccount',
  'accounts',
  'hosts',
  'autoDoneAfterDays',
  'link',
];
const ACCOUNT_KEYS = ['name', 'harness', 'configDir', 'folders'];
const isHarness = oneOf(HARNESSES);
const LINK_KEYS = ['relay'];
const HOST_KEYS = ['name', 'ssh', 'flag', 'hostnames', 'away', 'reports'];
const ACCOUNT_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const RESERVED_FLAGS = ['h', 'n', 'v', 'w']; // one-letter flags the command uses itself

/**
 * Where the config file is: AGENTS_CONFIG, else `decurion/config.json` in the XDG config folder, on
 * Windows in %APPDATA%. One under the former name is read where it lies while there is none here.
 */
export function configPath(home: string, env: Env, platform: NodeJS.Platform = process.platform): string {
  const usual =
    platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming') : path.join(home, '.config');
  if (env.AGENTS_CONFIG) return env.AGENTS_CONFIG;
  const fileOf = (name: string) => path.join(env.XDG_CONFIG_HOME || usual, name, 'config.json');
  const now = fileOf(APP);
  const former = fileOf(FORMER);
  return !fs.existsSync(now) && fs.existsSync(former) ? former : now;
}

/**
 * Where marks, snapshots and logs are kept: AGENTS_STATE_DIR, else `decurion` in the XDG state
 * folder. On Windows it is `decurion-agents` in %LOCALAPPDATA%, where another program of that name
 * keeps its data. A folder under the former name stays in use: marks hold paths into it, and an
 * older `agents` may still write there.
 */
export function statePath(home: string, env: Env, platform: NodeJS.Platform = process.platform): string {
  const usual =
    platform === 'win32' ? env.LOCALAPPDATA || path.join(home, 'AppData', 'Local') : path.join(home, '.local/state');
  if (env.AGENTS_STATE_DIR) return env.AGENTS_STATE_DIR;
  const base = env.XDG_STATE_HOME || usual;
  const now = path.join(base, platform === 'win32' && !env.XDG_STATE_HOME ? `${APP}-agents` : APP);
  const former = path.join(base, FORMER);
  return !isDir(now) && isDir(former) ? former : now;
}

/**
 * Where the link keeps what it needs, in the state folder. The worker has a folder of its own, because on some
 * machines it is another user than the gate.
 */
export function linkFolders(stateDir: string): { gate: string; worker: string; machines: string; agreed: string } {
  const base = path.join(stateDir, 'link');
  return {
    gate: path.join(base, 'gate'),
    worker: path.join(base, 'worker'),
    machines: path.join(base, 'machines.json'),
    agreed: path.join(base, 'agreed.json'),
  };
}

function objectOf(v: unknown, allowed: readonly string[], at: string): Fields {
  if (!isFields(v)) throw new Error(`${at} must be an object`);
  const extra = Object.keys(v).filter((k) => !allowed.includes(k));
  if (extra.length)
    throw new Error(
      `${at} has unknown ${extra.length === 1 ? 'key' : 'keys'} ${extra.map((k) => `"${k}"`).join(', ')}; it takes ${allowed.join(', ')}`,
    );
  return v;
}

/** Whether a path starts at the home folder: `~`, `~/x`, or on Windows `~\x`. */
export function underHome(p: string): boolean {
  return p === '~' || p.startsWith('~/') || p.startsWith(`~${path.sep}`);
}

function pathIn(home: string, v: unknown, at: string, what = 'folder path'): string {
  if (typeof v !== 'string' || !(underHome(v) || path.isAbsolute(v)))
    throw new Error(
      `${at} must be a ${what} that starts with ${path.sep === '/' ? '/' : 'a drive, such as C:/,'} or ~/`,
    );
  return path.resolve(underHome(v) ? path.join(home, v.slice(2)) : v);
}

function listOf(v: unknown, at: string): readonly unknown[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new Error(`${at} must be a list`);
  return v;
}

/** Another account, beside the default one. */
export interface AccountConfig {
  name: string;
  harness: HarnessId;
  configDir: string;
  folders: readonly string[];
}

/** Another machine. */
export interface HostConfig {
  name: string;
  ssh: string; // the destination
  flag: string | null; // its one-letter flag
  hostnames: readonly string[];
  away: boolean; // often not reachable, which is then no fault
  reports: string | null; // the file its report is in, for one that is never connected to
}

export interface Config {
  remoteControl: boolean;
  claude: string | null;
  codex: string | null;
  projectsRoot: string;
  defaultFolder: string | null;
  defaultAccount: string;
  accounts: readonly AccountConfig[];
  hosts: readonly HostConfig[];
  autoDoneAfterDays: number | null;
  relay: string | null; // for the link; null for the usual ones
}

/** The accounts of the config; the names in `kept` are those of the default account, whose state stays under the first (see stateName). */
function accountsIn(raw: unknown, home: string, kept: readonly string[]): AccountConfig[] {
  const names = new Set(kept);
  return listOf(raw, '"accounts"').map((entry, i) => {
    const at = `accounts[${i}]`;
    const a = objectOf(entry, ACCOUNT_KEYS, at);
    const name = a.name;
    if (typeof name !== 'string' || !ACCOUNT_NAME.test(name))
      throw new Error(`${at} needs a "name" of letters, digits, - and _`);
    if (names.has(name))
      throw new Error(
        `${at}: the name ${name} is ${kept.includes(name) ? 'kept for the default account' : 'used twice'}`,
      );
    names.add(name);
    const harness = a.harness ?? 'claude';
    if (!isHarness(harness)) throw new Error(`${at}.harness must be one of ${HARNESSES.join(', ')}`);
    // The usual folder of Claude Code is the default account's. Codex has none such, so it is named here.
    const dir = a.configDir === undefined && harness === 'codex' ? '~/.codex' : a.configDir;
    return {
      name,
      harness,
      configDir: pathIn(home, dir, `${at}.configDir`),
      folders: listOf(a.folders, `${at}.folders`).map((f) => pathIn(home, f, `${at}.folders`)),
    };
  });
}

function hostsIn(raw: unknown, home: string): HostConfig[] {
  const seen = new Set<string>();
  const flags = new Set<string>(RESERVED_FLAGS);
  return listOf(raw, '"hosts"').map((entry, i) => {
    const at = `hosts[${i}]`;
    const { name, ssh, flag, hostnames, away, reports } = objectOf(entry, HOST_KEYS, at);
    if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(name))
      throw new Error(`${at} needs a "name" of lower-case letters, digits and -`);
    if (seen.has(name)) throw new Error(`${at}: ${name} is listed twice`);
    seen.add(name);
    if (ssh !== undefined && (typeof ssh !== 'string' || !ssh || ssh.startsWith('-') || /\s/.test(ssh)))
      throw new Error(`${at}.ssh must be an ssh destination, such as an alias from ~/.ssh/config`);
    if (flag !== undefined && (typeof flag !== 'string' || !/^[a-z]$/.test(flag) || flags.has(flag)))
      throw new Error(`${at}.flag must be a free single letter (${RESERVED_FLAGS.join(', ')} are taken)`);
    if (flag) flags.add(flag);
    const names = listOf(hostnames, `${at}.hostnames`);
    if (!names.every((n) => typeof n === 'string')) throw new Error(`${at}.hostnames must be a list of names`);
    if (away !== undefined && typeof away !== 'boolean') throw new Error(`${at}.away must be true or false`);
    if (reports !== undefined && ssh) throw new Error(`${at} only reports, so it takes no ssh`);
    return {
      name,
      ssh: ssh ?? name,
      flag: flag ?? null,
      hostnames: names,
      away: away === true,
      reports: reports === undefined ? null : pathIn(home, reports, `${at}.reports`, 'path'),
    };
  });
}

function relayIn(raw: unknown): string | null {
  if (raw === undefined) return null;
  const { relay } = objectOf(raw, LINK_KEYS, '"link"');
  if (relay === undefined) return null;
  const problem = typeof relay === 'string' ? relayProblem(relay) : 'it must be a text';
  if (problem !== null || typeof relay !== 'string') throw new Error(`"link.relay": ${problem}`);
  return relay;
}

/**
 * Check a parsed config file and fill in the defaults. Every key is optional.
 * @param home what `~` means
 * @throws {Error} naming the key that is wrong
 */
export function checkConfig(file: unknown, home: string): Config {
  const raw = objectOf(file, CONFIG_KEYS, 'the config');
  const remoteControl = raw.remoteControl;
  if (remoteControl !== undefined && typeof remoteControl !== 'boolean')
    throw new Error('"remoteControl" must be true or false');
  const days = raw.autoDoneAfterDays ?? null;
  if (days !== null && !(typeof days === 'number' && Number.isInteger(days) && days >= 1))
    throw new Error('"autoDoneAfterDays" must be a whole number of days, 1 or more, or null for off');
  const defaultAccount = raw.defaultAccount === undefined ? DEFAULT_ACCOUNT : raw.defaultAccount;
  if (typeof defaultAccount !== 'string' || !ACCOUNT_NAME.test(defaultAccount))
    throw new Error('"defaultAccount" must be a name of letters, digits, - and _');
  const pathOr = <T>(key: string, otherwise: T, what?: string) =>
    raw[key] === undefined ? otherwise : pathIn(home, raw[key], `"${key}"`, what);
  return {
    remoteControl: remoteControl === true,
    claude: pathOr('claude', null, 'path'),
    codex: pathOr('codex', null, 'path'),
    projectsRoot: pathOr('projectsRoot', home),
    defaultFolder: pathOr('defaultFolder', null),
    defaultAccount,
    accounts: accountsIn(raw.accounts, home, [DEFAULT_ACCOUNT, defaultAccount]),
    hosts: hostsIn(raw.hosts, home),
    autoDoneAfterDays: days,
    relay: relayIn(raw.link),
  };
}

/**
 * This host's checked config; the defaults when there is no config file.
 * @throws {Failure} code `config`, naming the file and what is wrong with it
 */
export function loadConfig(home: string, env: Env, platform: NodeJS.Platform = process.platform): Config {
  const file = configPath(home, env, platform);
  let text = '{}';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (errorCode(e) !== 'ENOENT' || env.AGENTS_CONFIG)
      throw new Failure(`${file} cannot be read (${errorCode(e) ?? errorText(e)})`, 'config');
  }
  let raw: unknown;
  try {
    raw = parseJson(text);
  } catch (e) {
    throw new Failure(`${file} is not valid JSON: ${errorText(e)}`, 'config');
  }
  try {
    return checkConfig(raw, home);
  } catch (e) {
    throw new Failure(`${file}: ${errorText(e)}`, 'config');
  }
}
