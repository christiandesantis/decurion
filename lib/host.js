'use strict';

/**
 * Everything `agents` does on one host: read its config file, list its Claude Code sessions on
 * every account, start, stop and look at background sessions, and the boot-time snapshot and
 * respawn. This file, lib/claude.js and lib/base.js use Node built-ins and each other only, because
 * `agents` pipes the three to `node -` over ssh to run them on another host (see lib/fleet.js).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const base = require('./base');
const claude = require('./claude');

const { HostError, quote, readJson, isDir, writeJsonAtomic, samePath, realOrSelf, toMs } = base;
const { rootEnv, rootPrefix, registry, jobState, jobFields, transcriptFile, scanTurns, classify, markHolds, requireClaude, requireLogin, trusted } = claude;

const APP = 'decurion'; // names the config and state folders and what `agents service` installs
const FORMER = 'session-herd'; // the same up to 0.2.0, whose folders go on being used where they are
const DEFAULT_ACCOUNT = 'default';
const RC_LINK_WAIT_MS = 12000; // a new session registers its Remote Control id a few seconds after it starts
const SESSION_ID_WAIT_MS = 5000; // how long a new session has to write down its session id

// --- configuration --------------------------------------------------------------------------

const CONFIG_KEYS = ['remoteControl', 'claude', 'projectsRoot', 'defaultFolder', 'defaultAccount', 'accounts', 'hosts', 'autoDoneAfterDays'];
const ACCOUNT_KEYS = ['name', 'configDir', 'folders'];
const HOST_KEYS = ['name', 'ssh', 'flag', 'hostnames', 'away', 'reports'];
const ACCOUNT_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const RESERVED_FLAGS = ['h', 'n', 'v', 'w']; // one-letter flags the command uses itself

/**
 * Where the config file is: AGENTS_CONFIG, else `decurion/config.json` in the XDG config folder, on
 * Windows in %APPDATA%. One under the former name is read where it lies while there is none here.
 */
function configPath(home, env, platform = process.platform) {
  const usual = platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming') : path.join(home, '.config');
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
  const usual = platform === 'win32' ? env.LOCALAPPDATA || path.join(home, 'AppData', 'Local') : path.join(home, '.local/state');
  if (env.AGENTS_STATE_DIR) return env.AGENTS_STATE_DIR;
  const base = env.XDG_STATE_HOME || usual;
  const [now, former] = [path.join(base, platform === 'win32' && !env.XDG_STATE_HOME ? `${APP}-agents` : APP), path.join(base, FORMER)];
  return !isDir(now) && isDir(former) ? former : now;
}

function onlyKeys(v, allowed, at) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${at} must be an object`);
  const extra = Object.keys(v).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Error(`${at} has unknown ${extra.length === 1 ? 'key' : 'keys'} ${extra.map((k) => `"${k}"`).join(', ')}; it takes ${allowed.join(', ')}`);
}

function pathIn(home, v, at, what = 'folder path') {
  if (typeof v !== 'string' || !(underHome(v) || path.isAbsolute(v))) throw new Error(`${at} must be a ${what} that starts with ${path.sep === '/' ? '/' : 'a drive, such as C:/,'} or ~/`);
  return path.resolve(underHome(v) ? path.join(home, v.slice(2)) : v);
}

/** Whether a path starts at the home folder: `~`, `~/x`, or on Windows `~\x`. */
function underHome(p) {
  return p === '~' || p.startsWith('~/') || p.startsWith(`~${path.sep}`);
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
  if (raw.remoteControl !== undefined && typeof raw.remoteControl !== 'boolean') throw new Error('"remoteControl" must be true or false');
  const days = raw.autoDoneAfterDays === undefined ? null : raw.autoDoneAfterDays;
  if (days !== null && !(Number.isInteger(days) && days >= 1)) throw new Error('"autoDoneAfterDays" must be a whole number of days, 1 or more, or null for off');
  const defaultAccount = raw.defaultAccount === undefined ? DEFAULT_ACCOUNT : raw.defaultAccount;
  if (typeof defaultAccount !== 'string' || !ACCOUNT_NAME.test(defaultAccount)) throw new Error('"defaultAccount" must be a name of letters, digits, - and _');
  const kept = [DEFAULT_ACCOUNT, defaultAccount]; // the state of the default account stays under the first (see stateName)
  const names = new Set(kept);
  const accounts = listOf(raw.accounts, '"accounts"').map((a, i) => {
    const at = `accounts[${i}]`;
    onlyKeys(a, ACCOUNT_KEYS, at);
    if (typeof a.name !== 'string' || !ACCOUNT_NAME.test(a.name)) throw new Error(`${at} needs a "name" of letters, digits, - and _`);
    if (names.has(a.name)) throw new Error(`${at}: the name ${a.name} is ${kept.includes(a.name) ? 'kept for the default account' : 'used twice'}`);
    names.add(a.name);
    return { name: a.name, configDir: pathIn(home, a.configDir, `${at}.configDir`), folders: listOf(a.folders, `${at}.folders`).map((f) => pathIn(home, f, `${at}.folders`)) };
  });
  const seen = new Set();
  const flags = new Set();
  const hosts = listOf(raw.hosts, '"hosts"').map((h, i) => {
    const at = `hosts[${i}]`;
    onlyKeys(h, HOST_KEYS, at);
    if (typeof h.name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(h.name)) throw new Error(`${at} needs a "name" of lower-case letters, digits and -`);
    if (seen.has(h.name)) throw new Error(`${at}: ${h.name} is listed twice`);
    seen.add(h.name);
    if (h.ssh !== undefined && (typeof h.ssh !== 'string' || !h.ssh || h.ssh.startsWith('-') || /\s/.test(h.ssh))) throw new Error(`${at}.ssh must be an ssh destination, such as an alias from ~/.ssh/config`);
    if (h.flag !== undefined && (typeof h.flag !== 'string' || !/^[a-z]$/.test(h.flag) || RESERVED_FLAGS.includes(h.flag) || flags.has(h.flag))) throw new Error(`${at}.flag must be a free single letter (${RESERVED_FLAGS.join(', ')} are taken)`);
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
    defaultAccount, accounts, hosts, autoDoneAfterDays: days,
  };
}

/**
 * This host's checked config; the defaults when there is no config file.
 * @throws {HostError} code `config`, naming the file and what is wrong with it
 */
function loadConfig(home, env, platform = process.platform) {
  const file = configPath(home, env, platform);
  let text = '{}';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT' || env.AGENTS_CONFIG) throw new HostError(`${file} cannot be read (${e.code || e.message})`, 'config');
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new HostError(`${file} is not valid JSON: ${e.message}`, 'config');
  }
  try {
    return checkConfig(raw, home);
  } catch (e) {
    throw new HostError(`${file}: ${e.message}`, 'config');
  }
}

/**
 * Where this host keeps things, and how to run commands on it. Every part can be replaced in tests.
 * `config` is a parsed config to use instead of the file. A non-interactive ssh shell often has a
 * short PATH, so `claude` is also looked for where its installers put it; AGENTS_CLAUDE_BIN, or
 * `claude` in the config, names it outright.
 * @param {{ home?: string, platform?: string, env?: object, config?: object, exec?: Function, isLive?: Function, now?: Function, uptime?: Function, sleep?: Function, spawnDetached?: Function }} [deps]
 */
function context(deps = {}) {
  const home = deps.home || os.homedir();
  const platform = deps.platform || process.platform;
  const env = deps.env || process.env;
  const exec = deps.exec || base.defaultExec;
  const config = deps.config ? checkConfig(deps.config, home) : loadConfig(home, env, platform);
  return {
    home,
    platform,
    env,
    exec,
    config,
    claudeBin: claude.claudeProgram(home, env, platform, config.claude),
    stateDir: statePath(home, env, platform),
    isLive: deps.isLive || claude.makeLiveCheck(platform, exec, env),
    // Except on Linux, the check caches one process table; waiting for a process to end needs a fresh look each time.
    isLiveNow: deps.isLive || ((pid) => claude.makeLiveCheck(platform, exec, env)(pid)),
    now: deps.now || Date.now,
    uptime: deps.uptime || os.uptime,
    sleep: deps.sleep || base.sleep,
    spawnDetached: deps.spawnDetached || base.defaultSpawnDetached,
  };
}

// --- accounts and folders -------------------------------------------------------------------

/**
 * The accounts on this host whose config folder exists: the default one and the configured
 * ones. Each has its own background supervisor and its own sessions.
 * @returns {{ account: string, dir: string, plain: boolean, configFile: string }[]}
 */
function roots(h) {
  return [claude.makeRoot(h, h.config.defaultAccount, claude.defaultDir(h)), ...h.config.accounts.map((a) => claude.makeRoot(h, a.name, a.configDir))].filter((r) => isDir(r.dir));
}

// --- the sessions -----------------------------------------------------------------------------

/**
 * What can be done with a session from here. This is what the commands go by too, so a program
 * that shows only what is true here never offers something that is then refused.
 *
 * | ability | the command |
 * |---|---|
 * | read | `summary`, `search`, `read` |
 * | message | `send`, as another session's words |
 * | attach | `open`, in a terminal |
 * | prompt, answer | typing the person's own words, or the answer to a question, in that terminal |
 * | stop | `stop`, `park` and `done` ending its process |
 * | wake | `wake` |
 */
function abilities({ read = false, message = false, attach = false, stop = false, wake = false } = {}) {
  return { read, message, prompt: attach, answer: attach, attach, stop, wake };
}

/** Where else a session can be reached than through `agents`. */
function elsewhere(link) {
  return link ? [{ where: 'remote-control', link }] : [];
}

/**
 * Give each row of an account its `key`: account and conversation, to which the caller puts its
 * name for the host. A conversation that is open twice has two rows. The background session, or
 * else the process that came first, has the plain key, and any other adds its pid.
 */
function setKeys(rows) {
  const taken = new Set();
  const first = [...rows].sort((a, b) => Number(b.kind === 'background') - Number(a.kind === 'background') || (a.startedAt || 0) - (b.startedAt || 0));
  for (const s of first.filter((x) => x.sessionId)) {
    const plain = `${s.account}/${s.sessionId}`;
    s.key = taken.has(plain) ? `${plain}+${s.pid || s.id}` : plain;
    taken.add(plain);
  }
  return rows;
}

/**
 * One account's sessions as Claude Code lists them, with stale pids dropped (an exited
 * interactive session goes; a background session stays, as not running), where each comes from
 * and its Remote Control from the registry, and each background session's class. `lastMessage`
 * adds the end of each conversation, `subagents` the subagents of the running sessions, `ended`
 * the conversations that Claude Code no longer lists (see endedRows).
 * @param {{ lastMessage?: boolean, subagents?: boolean, ended?: boolean }} [extra]
 */
function listRoot(h, root, extra = {}) {
  const entries = claude.listed(h, root);
  const reg0 = registry(root);
  const byPid = new Map(reg0.map((e) => [e.pid, e]));
  // A conversation a live process holds (open in a terminal, say) is not asleep, whatever its old job says.
  const heldIds = new Set(reg0.filter((e) => e.sessionId && h.isLive(e.pid)).map((e) => e.sessionId));
  const rows = [];
  let rec = null;
  for (const e of entries) {
    const background = e.kind === 'background';
    const live = Boolean(e.pid) && h.isLive(e.pid);
    if (e.pid && !live && !background) continue;
    const reg = live ? byPid.get(e.pid) : null;
    const held = background && !live && Boolean(e.sessionId) && heldIds.has(e.sessionId);
    const st = background ? jobState(root, e.id) : null;
    let sleepInfo = null;
    if (background && !live && !held) {
      // The log is read once per account, and only when a session there is asleep.
      rec = rec || safeLifecycle(h, root);
      sleepInfo = classify({ kind: 'background', running: false, state: e.state }, { ev: e.id ? rec.sessions[e.id] : null, st, mark: readMark(h, root.account, e.id) });
    }
    const waitingFor = live ? e.waitingFor || null : null;
    const row = {
      account: root.account,
      id: e.id || null,
      sessionId: e.sessionId || null,
      name: e.name || null,
      key: null,
      kind: background ? 'background' : 'interactive',
      origin: background ? 'background' : reg ? reg.origin : 'unknown',
      running: background ? live : true,
      pid: live ? e.pid : null,
      status: live ? e.status || null : null,
      state: e.state || null,
      waitingFor,
      needs: live && (e.state === 'blocked' || e.status === 'waiting') ? (st && (st.needs || st.detail)) || waitingFor : (sleepInfo && sleepInfo.needs) || null,
      cwd: e.cwd || null,
      startedAt: e.startedAt || null,
      rc: Boolean(reg && reg.link),
      link: reg ? reg.link : claude.rcLink(st && st.bridgeSessionId),
      job: jobFields(st),
      class: background ? (live || held ? 'running' : sleepInfo.class) : null,
      heldElsewhere: held,
      sleep: sleepInfo ? sleepFields(sleepInfo) : null,
      found: false,
    };
    const transcript = transcriptFile(root, row, st);
    row.wontOpen = background ? claude.wontOpen(row, st, transcript) : null;
    row.elsewhere = elsewhere(row.rc && row.link);
    row.can = abilities({
      read: Boolean(transcript), message: live && !claude.inboxProblem(h, root, reg, h.env.CLAUDE_CODE_MESSAGING_SOCKET),
      attach: background && !row.wontOpen, stop: background && live, wake: background && !live && !row.wontOpen,
    });
    if (extra.lastMessage) row.lastMessage = row.sessionId ? claude.lastMessage(transcript) : null;
    if (extra.subagents) row.subagents = row.running ? claude.subagents(transcript, row, reg && reg.startedAt) : [];
    rows.push(row);
  }
  if (extra.ended) rows.push(...endedRows(root, rows, extra));
  return setKeys(rows);
}

/** The row of a conversation that only its transcript tells of; null for a transcript nothing was said in. */
function endedRow(root, sessionId, file, extra = {}) {
  const facts = claude.transcriptFacts(file);
  if (!facts) return null;
  const { origin, name, cwd, startedAt, endedAt } = facts;
  return {
    account: root.account, id: null, sessionId, name, key: `${root.account}/${sessionId}`, kind: origin === 'background' ? 'background' : 'interactive', origin, running: false, pid: null,
    status: null, state: null, waitingFor: null, needs: null, cwd, startedAt, rc: false, link: null, job: null, class: null, heldElsewhere: false,
    sleep: { claim: 'ended', since: endedAt, cause: null, state: null, needs: null, mark: null }, found: true, wontOpen: null, elsewhere: [], can: abilities({ read: true }),
    ...(extra.lastMessage ? { lastMessage: claude.lastMessage(file) } : {}), ...(extra.subagents ? { subagents: [] } : {}),
  };
}

/** The conversations of an account that ended and that no row is about, the latest first. */
function endedRows(root, rows, extra) {
  const listed = new Set(rows.map((s) => s.sessionId));
  return [...claude.transcripts(root)].filter(([id]) => !listed.has(id)).map(([id, file]) => endedRow(root, id, file, extra)).filter(Boolean)
    .sort((a, b) => String(b.sleep.since).localeCompare(String(a.sleep.since)));
}

/** Every session on every account of this host; an account that fails is reported, not fatal. */
function list(h, extra = {}) {
  requireClaude(h);
  const rs = roots(h);
  const sessions = [];
  const errors = [];
  for (const root of rs) {
    try {
      sessions.push(...listRoot(h, root, extra));
    } catch (e) {
      errors.push({ account: root.account, error: e.message });
    }
  }
  return { home: h.home, platform: h.platform, claudeBin: h.claudeBin, roots: rs.map((r) => ({ account: r.account, dir: r.dir, plain: r.plain })), sessions, errors };
}

function expandHome(h, p) {
  return underHome(p) ? path.join(h.home, p.slice(2)) : p;
}

function looksLikePath(q) {
  return q.startsWith('/') || q.startsWith('~') || q === '.' || q === '..' || q.startsWith('./') || q.startsWith('../') || /^[A-Za-z]:/.test(q);
}

/**
 * The folder a project name means on this host: `<projects root>/<name>` when that is a git
 * checkout, or a folder of that name one level further down. `group/name` is taken as it is.
 * The projects root is the config's `projectsRoot`, by default the home folder.
 * @returns {string} an existing folder
 */
function resolveProject(h, query) {
  const q = String(query).split(path.sep).join('/').replace(/\/+$/, '');
  const base = h.config.projectsRoot;
  if (looksLikePath(q)) throw new HostError(`--project takes a project name; for a folder use --path ${query}`, 'usage');
  if (!q || q.split('/').includes('..')) throw new HostError('--project takes a project name', 'usage');
  if (q.includes('/')) {
    const dir = path.join(base, q);
    if (!isDir(dir)) throw new HostError(`no project ${q} under ${base}`, 'not-found');
    return dir;
  }
  const hits = [];
  let groups = [];
  try {
    groups = fs.readdirSync(base).filter((a) => !a.startsWith('.')).sort();
  } catch {}
  for (const group of groups) {
    const p = path.join(base, group, q);
    if (isDir(p)) hits.push(p);
  }
  const flat = path.join(base, q);
  if (fs.existsSync(path.join(flat, '.git'))) hits.push(flat);
  if (!hits.length) throw new HostError(`no project "${q}" under ${base} (looked for ${q} and <folder>/${q}); set "projectsRoot" in the config file, or give --path`, 'not-found');
  if (hits.length > 1) throw new HostError(`"${q}" matches ${hits.length} folders: ${hits.join(', ')}. Give <folder>/${q} or a --path.`, 'ambiguous');
  return hits[0];
}

/** A folder given as a path (`~`, absolute, or relative to the caller's folder); it must exist. */
function resolvePath(h, p, cwd) {
  const dir = path.resolve(cwd || h.home, expandHome(h, String(p)));
  if (!isDir(dir)) throw new HostError(`no folder ${dir}`, 'not-found');
  return dir;
}

/**
 * The folder `agents new` starts in: `--project` (a name), `--path` (any folder), else the
 * caller's own folder. A request from another host has none, and the home folder can hold no
 * session, so there it is the config's `defaultFolder`.
 * @param {{ project?: string, path?: string, cwd?: string }} req
 */
function startFolder(h, req) {
  if (req.project && req.path) throw new HostError('give --project or --path, not both', 'usage');
  if (req.project) return resolveProject(h, req.project);
  if (req.path) return resolvePath(h, req.path, req.cwd);
  if (h.config.defaultFolder && (!req.cwd || isHome(h, req.cwd))) {
    if (!isDir(h.config.defaultFolder)) throw new HostError(`no folder ${h.config.defaultFolder}, which "defaultFolder" in the config file names`, 'not-found');
    return h.config.defaultFolder;
  }
  if (!req.cwd) throw new HostError('on another host, give --project or --path, or set "defaultFolder" in its config file', 'usage');
  return path.resolve(req.cwd);
}

function isHome(h, dir) {
  return samePath(dir, h.home) || (process.platform === 'win32' && samePath(realOrSelf(dir), realOrSelf(h.home)));
}

function within(dir, p) {
  const rel = path.relative(dir, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * The account a folder's session runs on: the one named, else the configured account whose
 * `folders` hold it (the deepest one wins), else the default account. An account whose config
 * folder is missing is refused, so its work never lands on another account.
 */
function rootFor(h, dir, wanted) {
  const rs = roots(h);
  let name = wanted;
  if (!name) {
    const real = realOrSelf(dir);
    const rules = h.config.accounts.flatMap((a) => a.folders.map((f) => ({ name: a.name, folder: realOrSelf(f) })));
    const best = rules.filter((r) => within(r.folder, real)).sort((a, b) => b.folder.length - a.folder.length)[0];
    name = best ? best.name : h.config.defaultAccount;
  }
  const root = rs.find((r) => r.account === name);
  if (root) return root;
  const known = h.config.accounts.find((a) => a.name === name);
  if (known || name === h.config.defaultAccount) {
    const missing = known ? claude.makeRoot(h, name, known.configDir) : claude.makeRoot(h, name, claude.defaultDir(h));
    throw new HostError(`the ${name} account has no config folder yet (${missing.dir}). Create it by signing in: ${rootPrefix(missing, h.platform)}claude auth login`, 'claude-login');
  }
  throw new HostError(`no account ${name} on this host (accounts: ${rs.map((r) => r.account).join(', ') || 'none'})`, 'refused');
}

function untrusted(h, root, dir) {
  return new HostError(`refused: ${dir} is not trusted on the ${root.account} account yet. Only a person can trust it: run agents trust --path ${quote(dir, h.platform)}${root.account === h.config.defaultAccount ? '' : ` --account ${root.account}`} in a terminal, answer Claude Code's question, then try again.`, 'untrusted');
}

/**
 * The name the last snapshot saw a background session run under on a root, or null. A session
 * that already came back nameless runs under its id, which is no name.
 */
function snapshotName(snap, root, id) {
  const e = ((snap && snap.roots && snap.roots[root.dir]) || []).find((x) => x && x.id === id);
  return e && e.name && e.name !== id ? e.name : null;
}

/** What to say when a background job keeps no name, or another one, so a restart shows it under that instead. */
function renameHint(id, stored, name) {
  return `its background job keeps ${stored ? `the name ${stored}` : 'no name'}, so a restart shows it as ${stored || id}, not ${name}; to fix that: agents open ${id}, then /rename ${name}`;
}

/**
 * Start a background session in a folder, on the folder's account, with Remote Control when
 * asked for or set in the config. Refuses a folder that is not trusted with the command that
 * trusts it.
 * @param {{ project?: string, path?: string, cwd?: string, name?: string, worktree?: string, model?: string, effort?: string, prompt?: string, account?: string, remoteControl?: boolean, waitMs?: number }} req
 */
function start(h, req) {
  requireClaude(h);
  const dir = startFolder(h, req);
  if (isHome(h, dir)) {
    throw new HostError('refused: Claude Code never keeps trust for the home folder, so a session there would wait at the trust prompt. Run it in a project folder, or give --project or --path.', 'refused');
  }
  const root = rootFor(h, dir, req.account);
  requireLogin(h, root);
  if (trusted(root, dir) === false) throw untrusted(h, root, dir);
  const remote = req.remoteControl === undefined ? h.config.remoteControl : req.remoteControl;
  const made = claude.startBackground(h, root, dir, { ...req, remoteControl: remote });
  if (made.untrusted) throw untrusted(h, root, dir);
  const { id, idle } = made;
  const name = made.name || req.name || id;
  const notes = [];
  if (!req.project && !req.path && !(req.cwd && samePath(req.cwd, dir))) notes.push(`no folder was given, so it started in the default one, ${dir}`);
  if (idle) notes.push('no first prompt, so it waits idle; open it to give it one');
  let sessionId = null;
  let link = null;
  const until = h.now() + (req.waitMs === undefined ? (remote ? RC_LINK_WAIT_MS : SESSION_ID_WAIT_MS) : req.waitMs);
  for (;;) {
    const st = jobState(root, id);
    if (st && st.sessionId) sessionId = st.sessionId;
    const reg = registry(root).find((e) => e.id === id || (sessionId && e.sessionId === sessionId));
    if (reg && reg.sessionId) sessionId = reg.sessionId;
    if (reg && reg.link) link = reg.link;
    if ((remote ? link : sessionId) || h.now() >= until) break;
    h.sleep(300);
  }
  if (remote && !link) notes.push('no Remote Control link yet; `agents ls` shows it once it connects. Remote Control needs a claude.ai subscription login');
  const listed = safeRows(h, root).find((s) => s.id === id);
  const session = { ...(listed || newRow(root, id, dir)), ...(link ? { link } : {}) };
  // The list can lag a moment behind the start.
  if (!session.name || session.name === id) session.name = name;
  if (!session.sessionId) session.sessionId = sessionId;
  if (!session.key && session.sessionId) session.key = `${root.account}/${session.sessionId}`;
  return { id, name: session.name, sessionId: session.sessionId, dir, account: root.account, link: session.link, session, remoteControl: remote, notes };
}

function safeRows(h, root) {
  try {
    return listRoot(h, root);
  } catch {
    return [];
  }
}

/** The row of a session that started a moment ago and that Claude Code does not list yet. */
function newRow(root, id, dir) {
  return {
    account: root.account, id, sessionId: null, name: null, kind: 'background', running: true, pid: null, status: null, state: null, waitingFor: null,
    needs: null, cwd: dir, startedAt: null, rc: false, link: null, job: null, class: 'running', heldElsewhere: false, sleep: null,
    key: null, origin: 'background', found: false, wontOpen: null, elsewhere: [], can: abilities({ attach: true, stop: true }),
  };
}

const WHOLE_ID = /^(?:([A-Za-z0-9][\w-]*)\/)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/; // of a conversation, or a key without its host

/** A conversation that ended, by its whole id or key; none for anything else, since a name could mean many. */
function endedById(rs, query, account) {
  const [, on, sessionId] = WHOLE_ID.exec(query) || [];
  if (!sessionId) return [];
  return rs.filter((root) => (!account || root.account === account) && (!on || root.account === on)).flatMap((root) => {
    const file = transcriptFile(root, { sessionId }, null);
    return (file && endedRow(root, sessionId, file)) || [];
  });
}

/**
 * The sessions a key, an id or a name can mean on this host, on one account when `account` is
 * given: a key (without its host) is exactly one; else an id or session id (or a prefix of one
 * from 6 characters), else an exact name, else part of a name, else the whole id of a
 * conversation that ended. Copies of one conversation collapse to one: a running background session
 * wins over its own stopped or interactive copies.
 * @returns {{ by: string|null, matches: { session: object, root: { account: string, dir: string } }[], claudeBin: string, home: string }}
 */
function find(h, query, { account } = {}) {
  if (!query) throw new HostError('a session name or id is needed', 'usage');
  const q = String(query);
  const rs = roots(h);
  const { sessions: all } = list(h);
  const { by, hits } = matching(all, q, account);
  const ended = by ? [] : endedById(rs, q, account);
  const matches = (by ? hits : ended).map((s) => {
    const root = rs.find((r) => r.account === s.account);
    return { session: s, root: { account: root.account, dir: root.dir, plain: root.plain } };
  });
  return { by: ended.length ? 'id' : by, matches, claudeBin: h.claudeBin, home: h.home };
}

/** The rows of a list that a key, an id or a name can mean, and by which of these it was found (see find). */
function matching(all, q, account) {
  const sessions = account ? all.filter((s) => s.account === account) : all;
  const byKey = sessions.filter((s) => s.key === q);
  const byId = byKey.length ? byKey : sessions.filter((s) => s.id === q || s.sessionId === q || (q.length >= 6 && ((s.id && s.id.startsWith(q)) || (s.sessionId && s.sessionId.startsWith(q)))));
  const exact = byId.length ? [] : sessions.filter((s) => s.name === q);
  const part = byId.length || exact.length ? [] : sessions.filter((s) => s.name && s.name.toLowerCase().includes(q.toLowerCase()));
  const by = byId.length ? 'id' : exact.length ? 'name' : part.length ? 'part' : null;
  let hits = byId.length ? byId : exact.length ? exact : part;
  if (hits.length > 1) {
    const bgRunning = hits.filter((s) => s.kind === 'background' && s.running);
    const lineages = new Set(hits.map((s) => s.sessionId || s.id));
    if (bgRunning.length === 1 && lineages.size === 1) hits = bgRunning;
    else if (lineages.size === 1) hits = [hits.find((s) => s.kind === 'background') || hits[0]];
  }
  return { by, hits };
}

/** Where a session comes from, or what Claude Code calls it when that is not known. */
function originText(s) {
  return s.origin && s.origin !== 'unknown' ? s.origin : s.kind;
}

/** One line per match, for a refusal that asks the caller to pick. */
function matchLines(matches, hostName) {
  return matches.map((m) => {
    const s = m.session;
    const kind = `${originText(s)}${s.running ? '' : ', stopped'}`;
    return `  ${hostName ? `${hostName}  ` : ''}${m.root.account}  ${s.name || '(unnamed)'}  ${s.id || (s.sessionId || '').slice(0, 8)}  ${kind}`;
  }).join('\n');
}

/** The one session a name or id means on this host (see find); refuses none or several. */
function resolve(h, query, opts = {}) {
  const f = find(h, query, opts);
  const q = String(query);
  if (!f.matches.length) throw new HostError(`no session "${q}"${opts.account ? ` on the ${opts.account} account` : ''} on this host`, 'not-found');
  if (f.matches.length > 1) {
    throw new HostError(`"${q}" matches ${f.matches.length} sessions; give the id, or --account to pick an account:\n${matchLines(f.matches)}`, 'ambiguous');
  }
  return { session: f.matches[0].session, root: f.matches[0].root, claudeBin: f.claudeBin, home: f.home };
}

const WHOSE = {
  terminal: 'is open in a terminal, not a background session',
  desktop: 'belongs to the Claude Desktop app, not a background session',
  editor: 'is open in an editor, not a background session',
  script: 'belongs to a script or program, not a background session',
  cloud: 'runs in the cloud, not as a background session',
};

/** Whose a session is that `agents` cannot open or end, in words that follow a refusal; null for a background one. */
function notOurs(s) {
  const who = s.name || s.sessionId;
  if (s.found) return `${who} has ended, and only its conversation is left`;
  return s.kind === 'background' ? null : `${who} ${WHOSE[s.origin] || 'is not a background session'}`;
}

/** Refuse what works only with background sessions for any other. */
function requireBackground(s, does) {
  const why = notOurs(s);
  if (why) throw new HostError(`refused: ${why}; ${does} only background sessions`, 'refused');
}

/** Stop a background session (its conversation is kept). */
function stop(h, query, opts = {}) {
  const t = resolve(h, query, opts);
  const s = t.session;
  requireBackground(s, 'agents stops');
  if (!s.running) return { ...t, stopped: false, note: 'it was not running' };
  const failed = claude.stopBackground(h, t.root, s.id);
  if (failed) throw new HostError(failed);
  return { ...t, session: stoppedRow(h, s, 'stopped-by-hand', 'stopped by hand'), stopped: true };
}

/** A session's row as it is once it has been stopped, or marked and stopped. */
function stoppedRow(h, s, cls, claim, mark = null) {
  const at = new Date(h.now()).toISOString();
  return { ...s, running: false, pid: null, status: null, waitingFor: null, rc: false, class: cls, elsewhere: [], can: abilities({ ...s.can, message: false, stop: false, wake: s.can.attach }), sleep: sleepFields({ claim, since: at, cause: 'killed', state: s.state, needs: s.needs, mark }) };
}

/** State, last message and, for a background session, its recent screen. */
function peek(h, query, { lines = 15, account } = {}) {
  const t = resolve(h, query, { account });
  const s = t.session;
  const root = roots(h).find((r) => r.account === t.root.account);
  const st = s.kind === 'background' ? jobState(root, s.id) : null;
  return {
    ...t,
    detail: st && st.state === 'blocked' ? st.needs || st.detail || null : null,
    result: st && st.output ? st.output.result || null : null,
    lastMessage: claude.lastMessage(transcriptFile(root, s, st)),
    screen: s.id ? claude.screen(h, root, s.id, lines) : null,
    where: notOurs(s),
  };
}

// --- agent view -------------------------------------------------------------------------------

/**
 * Where agent view opens on an account: the caller's folder when that account trusts it, else
 * a folder the config gives the account, or the default folder, when it trusts that, so it does not stop at a trust prompt;
 * else the caller's folder, or the home folder for a caller on another host.
 * @param {{ account?: string, cwd?: string }} req
 */
function viewPlan(h, req) {
  requireClaude(h);
  const root = rootFor(h, req.cwd || h.home, req.account);
  const account = h.config.accounts.find((a) => a.name === root.account);
  const dir = [req.cwd, ...(account ? account.folders : []), h.config.defaultFolder].filter(Boolean).find((d) => isDir(d) && trusted(root, d) === true) || req.cwd || h.home;
  return { dir, root: { account: root.account, dir: root.dir, plain: root.plain }, claudeBin: h.claudeBin, remoteControl: h.config.remoteControl };
}

/**
 * What `agents trust` needs: the folder, its account, and whether Claude Code trusts it there.
 * Read only. Trust is a person's answer to Claude Code's own question, never written here.
 * @param {{ project?: string, path?: string, cwd?: string, account?: string }} req
 */
function trustPlan(h, req) {
  requireClaude(h);
  const dir = startFolder(h, req);
  if (isHome(h, dir)) throw new HostError('refused: Claude Code never keeps trust for the home folder', 'refused');
  const root = rootFor(h, dir, req.account);
  return { dir, account: root.account, trusted: trusted(root, dir) === true, root: { account: root.account, dir: root.dir, plain: root.plain }, claudeBin: h.claudeBin };
}

// --- transcripts ------------------------------------------------------------------------------

/** The session, its root, its job state (background only) and its transcript file. */
function transcriptTarget(h, req) {
  const t = resolve(h, req.query, req);
  const s = t.session;
  const root = roots(h).find((r) => r.account === t.root.account);
  const st = s.kind === 'background' ? jobState(root, s.id) : null;
  const file = transcriptFile(root, s, st);
  return { t, s, st, file, root };
}

function requireTranscript(file, s) {
  if (!file) throw new HostError(`no transcript for ${s.name || s.id || s.sessionId} on this host`, 'not-found');
}

/**
 * What a session is about and where it stands, without its whole conversation: the job's
 * state for a background session (the status line agent view shows, what it needs, the reply
 * it suggests, the original ask, when it last changed), its name and title, its last few
 * prompts from a person and the assistant's last message, each with its turn number.
 * Compaction summaries are never used: they go stale.
 * @param {{ query: string, account?: string, prompts?: number }} req
 */
function summary(h, req) {
  const { t, s, st, file, root } = transcriptTarget(h, req);
  const want = req.prompts === undefined ? 3 : Math.max(0, Number(req.prompts) || 0);
  const prompts = [];
  let first = null;
  let last = null;
  let scan = { turns: 0, customTitle: null, aiTitle: null };
  if (file) {
    scan = scanTurns(file, {}, (turn) => {
      if (turn.from === 'user' && turn.prompt) {
        if (!first) first = { turn: turn.turn, at: turn.at, text: turn.prompt };
        prompts.push({ turn: turn.turn, at: turn.at, text: turn.prompt });
        if (prompts.length > want) prompts.shift();
      }
      const texts = turn.items.filter((i) => i.type === 'text');
      if (texts.length) last = { turn: turn.turn, at: texts[texts.length - 1].at || turn.at, text: texts[texts.length - 1].text };
    });
  }
  const job = jobFields(st);
  return {
    ...t,
    name: s.name || (st && st.name) || scan.customTitle || null,
    title: scan.aiTitle,
    job,
    intent: (job && job.intent) || (first && first.text) || null,
    intentFrom: job && job.intent ? 'job' : first ? 'transcript' : null,
    turns: scan.turns,
    prompts: want ? prompts : [],
    lastMessage: last,
    subagents: claude.subagents(file, s, (registry(root).find((e) => e.pid === s.pid) || {}).startedAt),
    transcript: file,
  };
}

/** A short piece of text around the first of the words found in it. */
function snippet(text, words, width = 200) {
  const flat = text.replace(/\s+/g, ' ').trim();
  const low = flat.toLowerCase();
  const at = Math.min(...words.map((w) => low.indexOf(w)).filter((i) => i >= 0));
  const from = Math.max(0, at - Math.floor(width * 0.35));
  const to = Math.min(flat.length, from + width);
  return `${from > 0 ? '...' : ''}${flat.slice(from, to)}${to < flat.length ? '...' : ''}`;
}

/**
 * The turns of a session's transcript that hold every one of the words (any case, part of a
 * word counts), newest first, `limit` from `offset`, each with its turn number and a snippet
 * from the part that holds the most of them. Prompts and the assistant's text are searched;
 * with `tools` also tool calls, their results and meta lines.
 * @param {{ query: string, account?: string, words: string[], limit?: number, offset?: number, tools?: boolean }} req
 */
function search(h, req) {
  const words = (req.words || []).map((w) => String(w).toLowerCase()).filter(Boolean);
  if (!words.length) throw new HostError('give the words to search for', 'usage');
  const limit = req.limit === undefined ? 10 : Number(req.limit);
  const offset = req.offset === undefined ? 0 : Number(req.offset);
  if (!(Number.isInteger(limit) && limit > 0) || !(Number.isInteger(offset) && offset >= 0)) throw new HostError('--limit takes a positive whole number and --offset zero or more', 'usage');
  const { t, s, file } = transcriptTarget(h, req);
  requireTranscript(file, s);
  const hits = [];
  const scan = scanTurns(file, { tools: Boolean(req.tools) }, (turn) => {
    const parts = [{ part: 'prompt', text: turn.prompt || '' }, ...turn.items.map((i) => ({ part: i.type === 'text' ? 'reply' : i.type, text: i.type === 'tool' ? `${i.name} ${i.input}` : i.text }))];
    const lows = parts.map((p) => p.text.toLowerCase());
    if (!words.every((w) => lows.some((l) => l.includes(w)))) return;
    let best = 0;
    let bestN = -1;
    lows.forEach((l, i) => {
      const n = words.filter((w) => l.includes(w)).length;
      if (n > bestN) { best = i; bestN = n; }
    });
    hits.push({ turn: turn.turn, from: turn.from, at: turn.at, part: parts[best].part, snippet: snippet(parts[best].text, words) });
  });
  hits.reverse();
  const page = hits.slice(offset, offset + limit);
  return { ...t, words, total: hits.length, offset, limit, next: offset + limit < hits.length ? offset + limit : null, turns: scan.turns, matches: page };
}

/** `A-B`, `A`, or `A-` (to the last turn) as [from, to|null]. */
function parseTurns(spec) {
  const m = /^\s*(\d+)\s*(?:(-)\s*(\d+)?)?\s*$/.exec(String(spec || ''));
  if (!m) throw new HostError('--turns takes a turn number or a range: 12, 10-14 or 10-', 'usage');
  const from = Number(m[1]);
  const to = m[3] !== undefined ? Number(m[3]) : m[2] ? null : from;
  if (from < 1 || (to !== null && to < from)) throw new HostError('--turns counts from 1 and a range goes up', 'usage');
  return [from, to];
}

/**
 * Some turns of a session's transcript: the message that started each, the assistant's text
 * and a command's output, and with `tools` the tool calls and their results too.
 * @param {{ query: string, account?: string, turns: string, tools?: boolean }} req
 */
function read(h, req) {
  const [from, to] = parseTurns(req.turns);
  const { t, s, file } = transcriptTarget(h, req);
  requireTranscript(file, s);
  const kept = [];
  const scan = scanTurns(file, { tools: Boolean(req.tools) }, (turn) => {
    if (turn.turn >= from && (to === null || turn.turn <= to)) kept.push(turn);
  });
  if (from > scan.turns) throw new HostError(`it has ${scan.turns} turns`, 'not-found');
  return { ...t, from, to: to === null ? scan.turns : Math.min(to, scan.turns), total: scan.turns, turns: kept };
}

// --- dormant sessions: the supervisor's lifecycle log, marks and classes ------------------

const STOP_WAIT_MIN_MS = 3000; // a session stopping itself waits at least this long
const STOP_WAIT_MAX_MS = 180000; // and at most this long for its reply to finish
// Every class of background session that may still have work left: all but running, parked and done.
const UNFINISHED = new Set(['asleep-says-finished', 'asleep-waiting-for-you', 'asleep-stuck', 'interrupted', 'stopped-by-hand', 'asleep-other']);

/** The name an account has in the state folder. The default one keeps its own when the config calls it something else, so that its marks stay. */
function stateName(h, account) {
  return account === h.config.defaultAccount ? DEFAULT_ACCOUNT : account;
}

function lifecycleFile(h, root) {
  return path.join(h.stateDir, 'lifecycle', `${stateName(h, root.account)}.json`);
}

/**
 * A root's lifecycle record: what `agents snapshot` saved, plus the log lines written since,
 * so it is current. With `save` the result is written back and sessions whose job folder is
 * gone are dropped from it.
 * @returns {{ log: object|null, shutdown: object|null, sessions: Record<string, object> }}
 */
function lifecycle(h, root, { save = false } = {}) {
  const file = lifecycleFile(h, root);
  const saved = readJson(file);
  const rec = saved && saved.sessions && typeof saved.sessions === 'object' ? saved : { log: null, shutdown: null, sessions: {} };
  const read = claude.readLogSince(claude.logFile(root), rec.log);
  if (read) {
    for (const line of read.text.split(/\r?\n/)) {
      const e = claude.parseLogLine(line);
      if (e) claude.applyLogEvent(rec, e);
    }
    rec.log = read.log;
  }
  if (save) {
    const kept = new Set(claude.jobIds(root));
    for (const id of Object.keys(rec.sessions)) if (!kept.has(id)) delete rec.sessions[id];
    rec.savedAt = new Date(h.now()).toISOString();
    writeJsonAtomic(file, rec);
  }
  return rec;
}

/** A root's lifecycle record for reading only; an empty one when the log or the record cannot be read. */
function safeLifecycle(h, root) {
  try {
    return lifecycle(h, root);
  } catch {
    return { log: null, shutdown: null, sessions: {} };
  }
}

/** What the 5-minute snapshot records of the supervisors' logs, root by root; never throws, a root that fails is reported. */
function recordLifecycle(h) {
  const out = [];
  try {
    for (const root of roots(h)) {
      try {
        out.push({ account: root.account, sessions: Object.keys(lifecycle(h, root, { save: true }).sessions).length });
      } catch (e) {
        out.push({ account: root.account, error: e.message });
      }
    }
  } catch (e) {
    out.push({ error: e.message });
  }
  return out;
}

function markFile(h, account, id) {
  return path.join(h.stateDir, 'marks', stateName(h, account), `${id}.json`);
}

/** The mark on a session (`parked` or `done`), kept by `agents` on this host; null when none. */
function readMark(h, account, id) {
  return id && /^[0-9a-f]{6,}$/.test(id) ? readJson(markFile(h, account, id)) : null;
}

/** What `ls` carries for a sleeping session: its class's details, the mark cut to what a reader needs. */
function sleepFields(c) {
  const m = c.mark;
  return {
    claim: c.claim, since: c.since, cause: c.cause, state: c.state, needs: c.needs,
    mark: m ? { mark: m.mark, at: m.at, handoff: m.handoff || null, note: m.note || null, wokenAt: m.wokenAt || null, auto: m.auto === true } : null,
  };
}

/**
 * Put a mark on a background session, then stop it: `parked` (with an optional
 * handoff file, which must exist on this host, and note) or `done`. Only `agents` reads the
 * mark; nothing is written into Claude Code's files. A session stopping itself (`self`) is
 * stopped by a detached process once its reply has finished (see stopWhenIdle), so the
 * command returns at once and the reply is not cut off.
 * @param {{ query: string, account?: string, mark: 'parked'|'done', note?: string, handoff?: string, self?: boolean }} req
 */
function markAndStop(h, req) {
  if (!['parked', 'done'].includes(req.mark)) throw new HostError(`unknown mark ${req.mark}`, 'usage');
  const t = resolve(h, req.query, req);
  const s = t.session;
  const verb = req.mark === 'parked' ? 'park' : 'done';
  requireBackground(s, `agents ${verb} marks and stops`);
  let handoff = null;
  if (req.handoff) {
    handoff = path.resolve(expandHome(h, String(req.handoff)));
    if (!fs.existsSync(handoff)) throw new HostError(`no handoff file ${handoff} on this host`, 'not-found');
  }
  const root = roots(h).find((r) => r.account === t.root.account);
  const mark = { mark: req.mark, at: new Date(h.now()).toISOString(), id: s.id, sessionId: s.sessionId, name: s.name, account: root.account, cwd: s.cwd, handoff, note: req.note ? String(req.note) : null };
  writeJsonAtomic(markFile(h, root.account, s.id), mark);
  const after = () => stoppedRow(h, s, req.mark, req.mark, mark);
  if (!s.running) return { ...t, session: after(), mark, stopped: false, stopsLater: false, note: 'it was already asleep' };
  if (req.self) {
    // Only a local session can stop itself, and then this file is on disk to run again.
    if (!fs.existsSync(__filename)) throw new HostError('a session can stop itself only on its own host', 'refused');
    const job = Buffer.from(JSON.stringify({ op: 'stopWhenIdle', query: s.id, account: root.account, since: h.now() })).toString('base64');
    h.spawnDetached(process.execPath, ['-e', `require(${JSON.stringify(__filename)}).cli([${JSON.stringify(job)}])`], { env: rootEnv(h, root), cwd: h.home });
    return { ...t, mark, stopped: false, stopsLater: true };
  }
  const failed = claude.stopBackground(h, root, s.id);
  if (failed) throw new HostError(`marked ${req.mark}, but ${failed}`);
  return { ...t, session: after(), mark, stopped: true, stopsLater: false };
}

/**
 * Stop a session once its reply has finished: wait at least STOP_WAIT_MIN_MS, then until its
 * registry entry says idle with a status newer than the request, at most STOP_WAIT_MAX_MS,
 * then `claude stop`. Run by the detached process markAndStop starts; logs to park.log.
 * @param {{ query: string, account: string, since?: number, minMs?: number, maxMs?: number }} req
 */
function stopWhenIdle(h, req) {
  const root = roots(h).find((r) => r.account === req.account);
  if (!root) throw new HostError(`no account ${req.account} on this host`, 'refused');
  const since = req.since || h.now();
  const minUntil = since + (req.minMs === undefined ? STOP_WAIT_MIN_MS : req.minMs);
  const maxUntil = since + (req.maxMs === undefined ? STOP_WAIT_MAX_MS : req.maxMs);
  let result;
  for (;;) {
    const now = h.now();
    const e = registry(root).find((x) => x.id === req.query && h.isLiveNow(x.pid));
    if (!e) {
      result = { stopped: false, why: 'it had already ended' };
      break;
    }
    const idle = e.status === 'idle' && !(e.statusAt !== null && e.statusAt < since);
    if ((now >= minUntil && idle) || now >= maxUntil) {
      const error = claude.stopBackground(h, root, req.query);
      result = { stopped: !error, why: idle ? 'its reply finished' : 'it was still busy at the longest wait', error };
      break;
    }
    h.sleep(1000);
  }
  try {
    fs.mkdirSync(h.stateDir, { recursive: true });
    fs.appendFileSync(path.join(h.stateDir, 'park.log'), `${new Date(h.now()).toISOString()} ${root.account} ${req.query}: ${result.stopped ? 'stopped' : 'not stopped'}, ${result.why}${result.error ? ` (${result.error})` : ''}\n`);
  } catch {}
  return result;
}

/** Note on a session's mark that it was woken through `agents`, so the mark no longer counts; its handoff stays readable. */
function markWoken(h, account, id) {
  const mark = readMark(h, account, id);
  if (!mark || mark.wokenAt) return mark;
  mark.wokenAt = new Date(h.now()).toISOString();
  writeJsonAtomic(markFile(h, account, id), mark);
  return mark;
}

/**
 * Wake a sleeping background session without attaching: `claude respawn <id>` on its root,
 * which keeps its session id and Remote Control link, then wait for the link as `start` does.
 * A mark on it is noted as woken. A running session is left alone.
 * @param {{ query: string, account?: string, waitMs?: number }} req
 */
function wake(h, req) {
  const t = resolve(h, req.query, req);
  const s = t.session;
  requireBackground(s, 'agents wake respawns');
  if (!s.running && s.wontOpen) throw new HostError(`refused: ${s.name || s.id} ${s.wontOpen}`, 'refused');
  const root = roots(h).find((r) => r.account === t.root.account);
  if (!s.running) requireLogin(h, root);
  const before = jobState(root, s.id) || {};
  const oldLink = claude.rcLink(before.bridgeSessionId) || s.link || null;
  if (s.running) return { ...t, woken: false, note: 'it is already running', link: s.link || oldLink, oldLink, sameLink: true, sessionId: s.sessionId, sameSession: true, notes: [] };
  // The respawn names it from its job alone; the last snapshot saw the name it ran under.
  const lostName = before.name ? null : snapshotName(readJson(path.join(h.stateDir, 'running.json')), root, s.id);
  const [bin, ...args] = claude.respawnArgv(h, s.id);
  const r = h.exec(bin, args, { env: rootEnv(h, root), cwd: h.home, timeout: 90000 });
  if (r.code !== 0) throw new HostError(`claude respawn ${s.id} failed: ${claude.lastLine(r)}`);
  markWoken(h, root.account, s.id);
  let link = null;
  let sessionId = null;
  // One that never had a link only has to come back; one that had it gets time to reconnect.
  const until = h.now() + (req.waitMs === undefined ? (oldLink ? RC_LINK_WAIT_MS : SESSION_ID_WAIT_MS) : req.waitMs);
  for (;;) {
    const e = registry(root).find((x) => x.id === s.id && h.isLiveNow(x.pid));
    if (e) sessionId = e.sessionId || sessionId;
    if (e && e.link) link = e.link;
    // It can register under another id for a moment, before it takes up its conversation.
    const back = sessionId && (!s.sessionId || sessionId === s.sessionId);
    if ((back && (link || !oldLink)) || h.now() >= until) break;
    h.sleep(500);
  }
  const notes = [];
  if (!link && oldLink) notes.push('no Remote Control link yet; `agents ls` shows it once it connects');
  if (lostName) notes.push(renameHint(s.id, null, lostName));
  const reg = registry(root).find((e) => e.id === s.id && h.isLiveNow(e.pid));
  const row = {
    ...s, running: true, status: 'idle', class: 'running', sleep: null, rc: Boolean(link), link: link || oldLink, sessionId: sessionId || s.sessionId,
    elsewhere: elsewhere(link), can: abilities({ ...s.can, message: !claude.inboxProblem(h, root, reg), stop: true, wake: false }),
  };
  if (row.sessionId !== s.sessionId) row.key = `${root.account}/${row.sessionId}`;
  return { ...t, session: row, woken: true, link, oldLink, sameLink: link === oldLink, sessionId: row.sessionId, sameSession: row.sessionId === s.sessionId, notes };
}

// --- messages to a session's socket -----------------------------------------------------------

const VERIFY_WAIT_MS = 10000; // how long --verify looks for the message in the receiver's transcript

/**
 * Deliver a cross-session message to a live session on this host, as Claude Code's own
 * SendMessage does: one JSON line (the frame the caller built) written to the socket the
 * session's registry entry names, then closed; on Windows that is a named pipe, and a line with
 * its key goes first (see pipeAuth). Refused for a session that is asleep, has no
 * socket, speaks another peer protocol, or is the sender itself. With `verify`, waits a few
 * seconds for the message's id to show up in the session's transcript.
 * @param {{ query: string, account?: string, frame: object, selfSocket?: string, verify?: boolean, waitMs?: number }} req
 */
async function send(h, req) {
  const t = resolve(h, req.query, req);
  const s = t.session;
  const who = `${s.name || s.id || s.sessionId} (${t.root.account} account)`;
  if (s.found) throw new HostError(`refused: ${who} has ended, so nothing is listening`, 'refused');
  if (!s.running) {
    throw new HostError(`refused: ${who} is asleep, so nothing is listening; wake it with agents wake ${s.id} (or agents open ${s.id}), then send again`, 'refused');
  }
  const root = roots(h).find((r) => r.account === t.root.account);
  const reg = registry(root).find((e) => e.pid === s.pid);
  const problem = claude.inboxProblem(h, root, reg, req.selfSocket);
  if (problem) throw new HostError(`refused: ${who} ${problem}`, 'refused');
  const frame = req.frame || {};
  try {
    await claude.deliver(h, root, reg, frame);
  } catch (e) {
    throw new HostError(`could not deliver to ${who} through ${reg.socket}: ${e.message}`);
  }
  const mode = claude.lastPermissionMode(transcriptFile(root, s, s.kind === 'background' ? jobState(root, s.id) : null));
  const out = { session: s, root: t.root, socket: reg.socket, msgId: frame.msg_id || null, receiverMode: mode, seen: null };
  if (req.verify) {
    const until = h.now() + (req.waitMs === undefined ? VERIFY_WAIT_MS : req.waitMs);
    out.seen = false;
    for (;;) {
      const file = transcriptFile(root, s, s.kind === 'background' ? jobState(root, s.id) : null);
      if (claude.hasMessage(file, frame.msg_id)) {
        out.seen = true;
        break;
      }
      if (h.now() >= until) break;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  return out;
}

// --- auto-done: a session asleep past the configured limit is marked done -----------------------

const DAY_MS = 86400000;

/**
 * Whether a session is due to be marked done at `at`: a background session that is not running
 * and is in a class that may have work left, asleep for more than `afterDays`. Asleep counts
 * from its class's `since`, and never from before a lapsed mark or its waking, so a session
 * woken from a mark gets the full time again.
 */
function autoDoneDue(s, afterDays, at) {
  if (!s || s.kind !== 'background' || s.running || s.heldElsewhere || !UNFINISHED.has(s.class) || !s.sleep) return false;
  const since = toMs(s.sleep.since);
  if (!Number.isFinite(since)) return false;
  const m = s.sleep.mark;
  const from = Math.max(since, ...(m ? [toMs(m.at), toMs(m.wokenAt)].filter(Number.isFinite) : []));
  return at - from > afterDays * DAY_MS;
}

/**
 * One account's sessions that are due now, read from the job folders, the supervisor's
 * lifecycle record and the registry (no `claude` call), then marked done with `auto: true`.
 * A live process on the session, or a mark that holds, leaves it alone. A lapsed mark's handoff
 * is kept in the new one.
 */
function autoMarkRoot(h, root, afterDays) {
  const live = new Set();
  for (const e of registry(root)) {
    if (!h.isLive(e.pid)) continue;
    if (e.id) live.add(e.id);
    if (e.sessionId) live.add(e.sessionId);
  }
  const events = safeLifecycle(h, root).sessions;
  const now = h.now();
  const marked = [];
  for (const id of claude.jobIds(root)) {
    if (live.has(id)) continue;
    const st = jobState(root, id);
    if (!st || (st.sessionId && live.has(st.sessionId))) continue;
    const prev = readMark(h, root.account, id);
    const c = classify({ kind: 'background', running: false, state: st.state }, { ev: events[id] || null, st, mark: prev });
    if (!autoDoneDue({ kind: 'background', running: false, class: c.class, sleep: sleepFields(c) }, afterDays, now)) continue;
    const mark = {
      mark: 'done', at: new Date(now).toISOString(), id, sessionId: st.sessionId || null, name: st.name || null, account: root.account, cwd: st.cwd || null,
      handoff: (prev && prev.handoff) || null, note: `auto: asleep over ${afterDays} days`, auto: true,
    };
    writeJsonAtomic(markFile(h, root.account, id), mark);
    marked.push({ account: root.account, id, name: mark.name, class: c.class, since: c.since });
  }
  return marked;
}

/**
 * The snapshot's auto-done step: when the config sets `autoDoneAfterDays`, mark done every
 * background session on every account that has slept past it. Never throws; an account that
 * fails is reported.
 * @returns {{ afterDays: number|null, marked: object[], errors: object[] }}
 */
function autoMarkDone(h) {
  const res = { afterDays: h.config.autoDoneAfterDays, marked: [], errors: [] };
  if (!res.afterDays) return res;
  for (const root of roots(h)) {
    try {
      res.marked.push(...autoMarkRoot(h, root, res.afterDays));
    } catch (e) {
      res.errors.push({ account: root.account, error: e.message });
    }
  }
  return res;
}

// --- after a reboot ---------------------------------------------------------------------

function bootTime(h) {
  return h.now() - h.uptime() * 1000;
}

/**
 * Record which background sessions run right now, per root, for `boot` to bring back after a
 * reboot. Read from the registry (no supervisor is started). Skipped until `boot` has run since
 * this machine started, so an early run cannot overwrite the list a reboot left behind.
 */
function snapshot(h) {
  const file = path.join(h.stateDir, 'running.json');
  const prev = readJson(file);
  const booted = readJson(path.join(h.stateDir, 'boot.json'));
  const since = bootTime(h);
  if (prev && prev.savedAt < since && !(booted && booted.at >= since)) {
    return { saved: false, file, reason: 'the list predates this boot and boot has not run yet' };
  }
  const out = { savedAt: h.now(), roots: {} };
  for (const root of roots(h)) {
    const live = registry(root).filter((e) => e.background && e.id && h.isLive(e.pid));
    out.roots[root.dir] = live.map((e) => ({ id: e.id, sessionId: e.sessionId, name: e.name }));
  }
  writeJsonAtomic(file, out);
  return { saved: true, file, count: Object.values(out.roots).reduce((n, l) => n + l.length, 0) };
}

/**
 * What the 5-minute timer runs: the snapshot, then the supervisors' new log lines recorded
 * (see lifecycle), then sessions asleep past the auto-done limit marked done. No later step can
 * undo or fail the snapshot; their errors are reported in the result.
 */
function snapshotAll(h) {
  return { ...snapshot(h), lifecycle: recordLifecycle(h), autoDone: autoMarkDone(h) };
}

/**
 * The background sessions a reboot stopped, and only those: the ones in the last snapshot,
 * plus the workers a dead supervisor's roster still lists (a session started after the last
 * snapshot). Dropped: a session stopped by hand, one removed with `claude rm` (no job
 * folder), and one that already runs again (a live process holds its session id).
 *
 * A deliberate stop is told apart by the supervisor's log (see lifecycle): `claude stop` logs
 * `settled <id> (killed)`; a supervisor shutting down (a clean reboot, a restart) logs
 * `shutting down (cause=...)` and then the same `settled <id> (killed)` for each worker, which
 * is no deliberate stop and is respawned; a process ended from outside logs
 * `settled <id> (<its last state>)`; and a supervisor that dies with its workers (a power cut)
 * logs no settle at all. The job's state says `stopped` for a session stopped before it
 * finished a turn, so that counts as deliberate too, unless a shutdown killed it. Also left:
 * a session marked parked or done, and one the supervisor retired (put to sleep) on
 * its own. Decided for every session before any respawn, since a respawn starts the
 * supervisor, which may rewrite the others' state.
 */
function bootPlan(h) {
  const snap = readJson(path.join(h.stateDir, 'running.json')) || { roots: {} };
  const plan = [];
  for (const root of roots(h)) {
    const events = safeLifecycle(h, root).sessions;
    const ids = new Map();
    for (const e of snap.roots[root.dir] || []) ids.set(e.id, 'snapshot');
    for (const id of claude.strandedIds(h, root)) if (!ids.has(id)) ids.set(id, 'roster');
    const liveIds = new Set();
    for (const e of registry(root)) {
      if (h.isLive(e.pid)) {
        if (e.sessionId) liveIds.add(e.sessionId);
        if (e.id) liveIds.add(e.id);
      }
    }
    for (const [id, from] of ids) {
      const st = jobState(root, id);
      const ev = events[id] || null;
      const mark = readMark(h, root.account, id);
      let skip = null;
      if (!st) skip = 'removed';
      else if (claude.isShellCommand(st)) skip = 'a shell command, which would run again';
      else if (markHolds(mark, ev)) skip = mark.mark === 'parked' ? 'parked' : 'marked done';
      else if (ev && ev.event === 'killed-by-shutdown') skip = null;
      else if (st.state === 'stopped' || (ev && ev.event === 'killed')) skip = 'stopped on purpose';
      else if (ev && ev.event === 'retired') skip = `asleep (retired by its supervisor: ${ev.cause})`;
      if (!skip && st && (liveIds.has(id) || (st.sessionId && liveIds.has(st.sessionId)))) skip = 'already running';
      // A job that keeps no name comes back as its id; the snapshot still has the name it ran under.
      const lost = st && !st.name ? snapshotName(snap, root, id) : null;
      plan.push({ account: root.account, rootDir: root.dir, id, name: (st && st.name) || lost, from, skip, ...(lost ? { nameLost: true } : {}) });
    }
  }
  return plan;
}

/**
 * The command that respawns one background session. The first respawn starts the supervisor
 * as its child, and when boot runs as a systemd unit, systemd kills everything left in the
 * unit's cgroup once boot exits, the supervisor and the sessions it just restarted included.
 * Under systemd (INVOCATION_ID is set for every unit) the respawn therefore runs in its own
 * transient scope, which outlives the unit.
 * @returns {[string, string[]]}
 */
function respawnCommand(h, id) {
  const [bin, ...args] = claude.respawnArgv(h, id);
  const direct = [bin, args];
  if (h.platform !== 'linux' || !h.env.INVOCATION_ID) return direct;
  return ['systemd-run', ['--user', '--scope', '--collect', '--quiet',
    '--description=Claude Code background supervisor (agents boot)', direct[0], ...direct[1]]];
}

/** Respawn what `bootPlan` picks, log it, and mark that boot ran. */
function boot(h, { dryRun = false } = {}) {
  const plan = bootPlan(h);
  if (!dryRun && plan.some((p) => !p.skip)) requireClaude(h);
  const log = [];
  const rs = roots(h);
  for (const p of plan) {
    if (p.skip || dryRun) {
      p.result = p.skip ? `skipped: ${p.skip}` : 'would respawn';
      continue;
    }
    const root = rs.find((r) => r.dir === p.rootDir);
    const [bin, args] = respawnCommand(h, p.id);
    const r = h.exec(bin, args, { env: rootEnv(h, root), cwd: h.home, timeout: 90000 });
    p.result = r.code === 0 ? 'respawned' : `failed: ${(r.stderr || r.stdout).trim().split('\n').pop() || `exit ${r.code}`}`;
    if (r.code === 0 && p.nameLost) p.result += ` (${renameHint(p.id, null, p.name)})`;
  }
  if (!dryRun) {
    const at = h.now();
    for (const p of plan) log.push(`${new Date(at).toISOString()} ${p.account} ${p.id} ${p.name || ''} (${p.from}): ${p.result}`);
    fs.mkdirSync(h.stateDir, { recursive: true });
    fs.appendFileSync(path.join(h.stateDir, 'boot.log'), log.length ? log.join('\n') + '\n' : `${new Date(at).toISOString()} nothing to respawn\n`);
    writeJsonAtomic(path.join(h.stateDir, 'boot.json'), { at, plan });
  }
  return { dryRun, plan };
}

// --- entry ----------------------------------------------------------------------------------

/**
 * Run one request on this host.
 * @param {{ op: string } & object} req
 * @param {Parameters<typeof context>[0]} [deps]
 */
function handle(req, deps) {
  const h = context(deps);
  switch (req.op) {
    case 'list': return list(h, req);
    case 'start': return start(h, req);
    case 'find': return find(h, req.query, req);
    case 'stop': return stop(h, req.query, req);
    case 'peek': return peek(h, req.query, req);
    case 'viewPlan': return viewPlan(h, req);
    case 'trustPlan': return trustPlan(h, req);
    case 'summary': return summary(h, req);
    case 'search': return search(h, req);
    case 'read': return read(h, req);
    case 'snapshot': return snapshotAll(h);
    case 'boot': return boot(h, req);
    case 'mark': return markAndStop(h, req);
    case 'stopWhenIdle': return stopWhenIdle(h, req);
    case 'wake': return wake(h, req);
    case 'markWoken': return { mark: markWoken(h, req.account, req.id) };
    case 'send': return send(h, req);
    default: throw new HostError(`unknown operation ${req.op}`, 'usage');
  }
}

/**
 * `node - <base64 request>` on a remote host: prints one JSON line with the result or the error.
 * An operation that waits on a socket (send) answers with a promise, which is awaited.
 */
function cli(argv) {
  const print = (res) => process.stdout.write(`\n${JSON.stringify(res)}\n`);
  const failed = (e) => print({ ok: false, error: e.message, code: e.code || 'failed' });
  let result;
  try {
    const req = JSON.parse(Buffer.from(argv[0] || '', 'base64').toString('utf8'));
    result = handle(req);
  } catch (e) {
    return failed(e);
  }
  return Promise.resolve(result).then((r) => print({ ok: true, result: r }), failed);
}

// The rest of this package comes here for these too.
module.exports = {
  ...base, ...claude, APP, FORMER, DEFAULT_ACCOUNT, configPath, statePath, checkConfig, loadConfig, context, roots, list, resolveProject, resolvePath, startFolder, rootFor,
  start, find, matching, abilities, resolve, originText, notOurs, stop, peek, viewPlan, summary, snippet, search, read, parseTurns, snapshot, snapshotAll, bootPlan, boot, respawnCommand, handle, cli,
  UNFINISHED, lifecycle, stopWhenIdle, wake, autoDoneDue, autoMarkDone, send,
};
