'use strict';

/**
 * The `claude` program: where it is, whether it is new enough and signed in, and which processes
 * are its own.
 */

const fs = require('node:fs');
const path = require('node:path');

const { Failure } = require('../../util/errors');
const { findBin, findExe, isScript, shimTarget, systemProgram } = require('../../util/programs');
const { stripAnsi } = require('../../util/text');
const { rootEnv, rootPrefix } = require('./accounts');

const NAME = 'Claude Code';
// The oldest one this works with: it reads --bg only before a bare --, and 2.1.281 and
// 2.1.257 brought the trust check and resuming in place that this also relies on.
const MIN_CLAUDE = '2.1.299';
const NETWORK_NAME = 'claude.ai'; // resolves once there is a network it can work with

/** Where `claude` is on Windows: the one that is named, PATH, or where the installer, npm or WinGet puts it. */
function claudeExe(home, env, named) {
  if (named) return (isScript(named) && shimTarget(named)) || named;
  return findExe('claude', env, [
    path.join(home, '.local', 'bin', 'claude.exe'),
    path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm', 'claude.cmd'),
    path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Microsoft', 'WinGet', 'Links', 'claude.exe'),
  ]);
}

/** The `claude` to run: AGENTS_CLAUDE_BIN, else the one the config names, else the first on PATH, else where its installers put it. */
function findProgram(home, env, platform, configured) {
  const named = env.AGENTS_CLAUDE_BIN || configured;
  if (platform === 'win32') return claudeExe(home, env, named);
  return (
    named ||
    findBin('claude', env, [path.join(home, '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'])
  );
}

/** The command lines of the running processes by pid; on Windows the program names, which are quicker to get. */
function processTable(platform, exec, env) {
  const table = new Map();
  const r =
    platform === 'win32'
      ? exec(systemProgram(env, 'tasklist.exe'), ['/FO', 'CSV', '/NH'])
      : exec('ps', ['-axo', 'pid=,command=']);
  for (const line of r.stdout.split('\n')) {
    const m = platform === 'win32' ? /^"([^"]*)","(\d+)"/.exec(line) : /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m) table.set(Number(platform === 'win32' ? m[2] : m[1]), platform === 'win32' ? m[1] : m[2]);
  }
  return table;
}

/**
 * Whether a pid is a live Claude Code process. `claude agents --json` can carry the pid of a
 * process that has exited, and after a reboot that pid may belong to something else.
 */
function liveCheck(platform, exec, env) {
  let table = null;
  return (pid) => {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
    } catch (e) {
      if (e.code !== 'EPERM') return false;
    }
    if (platform === 'linux') {
      try {
        return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('claude');
      } catch {
        return false;
      }
    }
    table = table || processTable(platform, exec, env);
    // Without a list of programs, a live pid is all there is to go by.
    if (platform === 'win32') return !table.size || /^(claude|\d+\.\d+\.\d+)/i.test(table.get(pid) || '');
    return (table.get(pid) || '').includes('claude');
  };
}

const checkedClaude = new WeakMap(); // the binary each exec was last checked with

/** Whether version `a` (`2.1.299`) is older than `b`. */
function olderThan(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

/**
 * The version of Claude Code here, after checking that it is installed and new enough; null when
 * its version line cannot be read, which passes, so a change to that line does not lock anyone out.
 * @throws {Failure} code `claude-missing` or `claude-old`
 */
function programVersion(h) {
  if (h.platform === 'win32' && isScript(h.program))
    throw new Failure(
      `${h.program} is a script, and this cannot tell which program it runs. Set AGENTS_CLAUDE_BIN to the path of claude.exe, or "claude" in the config file.`,
      'claude-missing',
    );
  const r = h.exec(h.program, ['--version'], { cwd: h.home, env: h.env, timeout: 30000 });
  if (r.missing)
    throw new Failure(
      `Claude Code is not installed on this host, or not on PATH (looked for ${h.program}). Install it from https://code.claude.com/docs/en/setup, or set "claude" in the config file, or AGENTS_CLAUDE_BIN, to its path.`,
      'claude-missing',
    );
  if (r.code !== 0) throw new Failure(`${h.program} --version failed: ${lastLine(r)}`, 'claude-missing');
  const [version] = /\d+\.\d+\.\d+/.exec(r.stdout) || [null];
  if (version && olderThan(version, MIN_CLAUDE))
    throw new Failure(
      `Claude Code ${version} is too old: agents needs ${MIN_CLAUDE} or later. Update it with: claude update`,
      'claude-old',
    );
  return version;
}

/** The same check, made once for a process: `agents watch` lists many times in one. */
function requireProgram(h) {
  if (checkedClaude.get(h.exec) === h.program) return;
  programVersion(h);
  checkedClaude.set(h.exec, h.program);
}

/** Whether an account is signed in, from the exit code and JSON of `claude auth status`; null when that cannot be read. */
function signedIn(h, root) {
  const r = onRoot(h, root, ['auth', 'status'], { timeout: 30000 });
  if (r.code === 0) return true;
  try {
    return JSON.parse(r.stdout).loggedIn === false ? false : null;
  } catch {
    return null;
  }
}

/** What a person runs to sign in to an account. */
function loginCommand(root, platform) {
  return `${rootPrefix(root, platform)}claude auth login`;
}

/**
 * Refuse an account that is not signed in. When Claude Code does not say, it is left to report the
 * problem itself.
 * @throws {Failure} code `claude-login`, with the command that signs in
 */
function requireLogin(h, root) {
  if (signedIn(h, root) === false)
    throw new Failure(
      `Claude Code is not signed in on the ${root.account} account. Sign in with: ${loginCommand(root, h.platform)}`,
      'claude-login',
    );
}

/** What a failed `claude` command said, in one line. */
function lastLine(r) {
  return (
    stripAnsi(r.stderr || r.stdout)
      .trim()
      .split('\n')
      .pop() || `exit ${r.code}`
  );
}

/** Run `claude` on an account, in the home folder unless told otherwise. */
function onRoot(h, root, args, opts = {}) {
  return h.exec(h.program, args, { cwd: h.home, env: rootEnv(h, root), ...opts });
}

module.exports = {
  NAME,
  MIN_CLAUDE,
  NETWORK_NAME,
  findProgram,
  liveCheck,
  olderThan,
  programVersion,
  requireProgram,
  signedIn,
  loginCommand,
  requireLogin,
  lastLine,
  onRoot,
};
