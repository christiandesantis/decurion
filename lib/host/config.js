'use strict';

/** The config file, checked, and where state is kept. */

const fs = require('node:fs');
const path = require('node:path');

const { Failure } = require('../util/errors');
const { isDir } = require('../util/files');

const APP = 'decurion'; // names the config and state folders and what `agents service` installs
const FORMER = 'session-herd'; // the same up to 0.2.0, whose folders go on being used where they are
const DEFAULT_ACCOUNT = 'default';
const CONFIG_KEYS = [
  'remoteControl',
  'claude',
  'projectsRoot',
  'defaultFolder',
  'defaultAccount',
  'accounts',
  'hosts',
  'autoDoneAfterDays',
];
const ACCOUNT_KEYS = ['name', 'configDir', 'folders'];
const HOST_KEYS = ['name', 'ssh', 'flag', 'hostnames', 'away', 'reports'];
const ACCOUNT_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const RESERVED_FLAGS = ['h', 'n', 'v', 'w']; // one-letter flags the command uses itself

/**
 * Where the config file is: AGENTS_CONFIG, else `decurion/config.json` in the XDG config folder, on
 * Windows in %APPDATA%. One under the former name is read where it lies while there is none here.
 */
function configPath(home, env, platform = process.platform) {
  const usual =
    platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming') : path.join(home, '.config');
  if (env.AGENTS_CONFIG) return env.AGENTS_CONFIG;
  const [now, former] = [APP, FORMER].map((name) => path.join(env.XDG_CONFIG_HOME || usual, name, 'config.json'));
  return !fs.existsSync(now) && fs.existsSync(former) ? former : now;
}

/**
 * Where marks, snapshots and logs are kept: AGENTS_STATE_DIR, else `decurion` in the XDG state
 * folder. On Windows it is `decurion-agents` in %LOCALAPPDATA%, where another program of that name
 * keeps its data. A folder under the former name stays in use: marks hold paths into it, and an
 * older `agents` may still write there.
 */
function statePath(home, env, platform = process.platform) {
  const usual =
    platform === 'win32' ? env.LOCALAPPDATA || path.join(home, 'AppData', 'Local') : path.join(home, '.local/state');
  if (env.AGENTS_STATE_DIR) return env.AGENTS_STATE_DIR;
  const base = env.XDG_STATE_HOME || usual;
  const [now, former] = [
    path.join(base, platform === 'win32' && !env.XDG_STATE_HOME ? `${APP}-agents` : APP),
    path.join(base, FORMER),
  ];
  return !isDir(now) && isDir(former) ? former : now;
}

function onlyKeys(v, allowed, at) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${at} must be an object`);
  const extra = Object.keys(v).filter((k) => !allowed.includes(k));
  if (extra.length)
    throw new Error(
      `${at} has unknown ${extra.length === 1 ? 'key' : 'keys'} ${extra.map((k) => `"${k}"`).join(', ')}; it takes ${allowed.join(', ')}`,
    );
}

/** Whether a path starts at the home folder: `~`, `~/x`, or on Windows `~\x`. */
function underHome(p) {
  return p === '~' || p.startsWith('~/') || p.startsWith(`~${path.sep}`);
}

function pathIn(home, v, at, what = 'folder path') {
  if (typeof v !== 'string' || !(underHome(v) || path.isAbsolute(v)))
    throw new Error(
      `${at} must be a ${what} that starts with ${path.sep === '/' ? '/' : 'a drive, such as C:/,'} or ~/`,
    );
  return path.resolve(underHome(v) ? path.join(home, v.slice(2)) : v);
}

function listOf(v, at) {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new Error(`${at} must be a list`);
  return v;
}

/**
 * Check a parsed config file and fill in the defaults. Every key is optional.
 * @param {object} raw
 * @param {string} home what `~` means
 * @returns {{ remoteControl: boolean, claude: string|null, projectsRoot: string, defaultFolder: string|null, defaultAccount: string, accounts: { name: string, configDir: string, folders: string[] }[], hosts: { name: string, ssh: string, flag: string|null, hostnames: string[], away: boolean, reports: string|null }[], autoDoneAfterDays: number|null }}
 * @throws {Error} naming the key that is wrong
 */
function checkConfig(raw, home) {
  onlyKeys(raw, CONFIG_KEYS, 'the config');
  if (raw.remoteControl !== undefined && typeof raw.remoteControl !== 'boolean')
    throw new Error('"remoteControl" must be true or false');
  const days = raw.autoDoneAfterDays === undefined ? null : raw.autoDoneAfterDays;
  if (days !== null && !(Number.isInteger(days) && days >= 1))
    throw new Error('"autoDoneAfterDays" must be a whole number of days, 1 or more, or null for off');
  const defaultAccount = raw.defaultAccount === undefined ? DEFAULT_ACCOUNT : raw.defaultAccount;
  if (typeof defaultAccount !== 'string' || !ACCOUNT_NAME.test(defaultAccount))
    throw new Error('"defaultAccount" must be a name of letters, digits, - and _');
  const kept = [DEFAULT_ACCOUNT, defaultAccount]; // the state of the default account stays under the first (see stateName)
  const names = new Set(kept);
  const accounts = listOf(raw.accounts, '"accounts"').map((a, i) => {
    const at = `accounts[${i}]`;
    onlyKeys(a, ACCOUNT_KEYS, at);
    if (typeof a.name !== 'string' || !ACCOUNT_NAME.test(a.name))
      throw new Error(`${at} needs a "name" of letters, digits, - and _`);
    if (names.has(a.name))
      throw new Error(
        `${at}: the name ${a.name} is ${kept.includes(a.name) ? 'kept for the default account' : 'used twice'}`,
      );
    names.add(a.name);
    return {
      name: a.name,
      configDir: pathIn(home, a.configDir, `${at}.configDir`),
      folders: listOf(a.folders, `${at}.folders`).map((f) => pathIn(home, f, `${at}.folders`)),
    };
  });
  const seen = new Set();
  const flags = new Set();
  const hosts = listOf(raw.hosts, '"hosts"').map((h, i) => {
    const at = `hosts[${i}]`;
    onlyKeys(h, HOST_KEYS, at);
    if (typeof h.name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(h.name))
      throw new Error(`${at} needs a "name" of lower-case letters, digits and -`);
    if (seen.has(h.name)) throw new Error(`${at}: ${h.name} is listed twice`);
    seen.add(h.name);
    if (h.ssh !== undefined && (typeof h.ssh !== 'string' || !h.ssh || h.ssh.startsWith('-') || /\s/.test(h.ssh)))
      throw new Error(`${at}.ssh must be an ssh destination, such as an alias from ~/.ssh/config`);
    if (
      h.flag !== undefined &&
      (typeof h.flag !== 'string' || !/^[a-z]$/.test(h.flag) || RESERVED_FLAGS.includes(h.flag) || flags.has(h.flag))
    )
      throw new Error(`${at}.flag must be a free single letter (${RESERVED_FLAGS.join(', ')} are taken)`);
    if (h.flag) flags.add(h.flag);
    const hostnames = listOf(h.hostnames, `${at}.hostnames`);
    if (hostnames.some((n) => typeof n !== 'string')) throw new Error(`${at}.hostnames must be a list of names`);
    if (h.away !== undefined && typeof h.away !== 'boolean') throw new Error(`${at}.away must be true or false`);
    const reports = h.reports === undefined ? null : pathIn(home, h.reports, `${at}.reports`, 'path');
    if (reports && h.ssh) throw new Error(`${at} only reports, so it takes no ssh`);
    return { name: h.name, ssh: h.ssh || h.name, flag: h.flag || null, hostnames, away: h.away === true, reports };
  });
  return {
    remoteControl: raw.remoteControl === true,
    claude: raw.claude === undefined ? null : pathIn(home, raw.claude, '"claude"', 'path'),
    projectsRoot: raw.projectsRoot === undefined ? home : pathIn(home, raw.projectsRoot, '"projectsRoot"'),
    defaultFolder: raw.defaultFolder === undefined ? null : pathIn(home, raw.defaultFolder, '"defaultFolder"'),
    defaultAccount,
    accounts,
    hosts,
    autoDoneAfterDays: days,
  };
}

/**
 * This host's checked config; the defaults when there is no config file.
 * @throws {Failure} code `config`, naming the file and what is wrong with it
 */
function loadConfig(home, env, platform = process.platform) {
  const file = configPath(home, env, platform);
  let text = '{}';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT' || env.AGENTS_CONFIG)
      throw new Failure(`${file} cannot be read (${e.code || e.message})`, 'config');
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Failure(`${file} is not valid JSON: ${e.message}`, 'config');
  }
  try {
    return checkConfig(raw, home);
  } catch (e) {
    throw new Failure(`${file}: ${e.message}`, 'config');
  }
}

module.exports = { configPath, APP, FORMER, DEFAULT_ACCOUNT, statePath, underHome, checkConfig, loadConfig };
