/**
 * The `claude` program: where it is, whether it is new enough and signed in, and which processes
 * are its own.
 */

import fs from 'node:fs';
import path from 'node:path';

import { Failure } from '../../util/errors.ts';
import { findBin, findExe, isScript, shimTarget, systemProgram } from '../../util/programs.ts';
import { stripAnsi } from '../../util/text.ts';
import { errorCode, fields, tryJson } from '../../util/unknown.ts';
import type { Env, Exec, Ran, RunOptions } from '../../util/programs.ts';
import type { Machine } from '../contract.ts';
import type { Root } from '../types.ts';
import { rootEnv, rootPrefix } from './accounts.ts';

export const NAME = 'Claude Code';
// The oldest one this works with: it reads --bg only before a bare --, and 2.1.281 and
// 2.1.257 brought the trust check and resuming in place that this also relies on.
export const MIN_CLAUDE = '2.1.299';
export const NETWORK_NAME = 'claude.ai'; // resolves once there is a network it can work with

/** Where `claude` is on Windows: the one that is named, PATH, or where the installer, npm or WinGet puts it. */
function claudeExe(home: string, env: Env, named: string | null): string {
  if (named) return (isScript(named) && shimTarget(named)) || named;
  return findExe('claude', env, [
    path.join(home, '.local', 'bin', 'claude.exe'),
    path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm', 'claude.cmd'),
    path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Microsoft', 'WinGet', 'Links', 'claude.exe'),
  ]);
}

/** The `claude` to run: AGENTS_CLAUDE_BIN, else the one the config names, else the first on PATH, else where its installers put it. */
export function findProgram(home: string, env: Env, platform: NodeJS.Platform, configured: string | null): string {
  const named = env.AGENTS_CLAUDE_BIN || configured;
  if (platform === 'win32') return claudeExe(home, env, named);
  return (
    named ||
    findBin('claude', env, [path.join(home, '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'])
  );
}

/** The command lines of the running processes by pid; on Windows the program names, which are quicker to get. */
function processTable(platform: NodeJS.Platform, exec: Exec, env: Env): Map<number, string> {
  const table = new Map<number, string>();
  const r =
    platform === 'win32'
      ? exec(systemProgram(env, 'tasklist.exe'), ['/FO', 'CSV', '/NH'])
      : exec('ps', ['-axo', 'pid=,command=']);
  const row = platform === 'win32' ? /^"(?<name>[^"]*)","(?<pid>\d+)"/ : /^\s*(?<pid>\d+)\s+(?<name>.*)$/;
  for (const line of r.stdout.split('\n')) {
    const { pid, name } = row.exec(line)?.groups ?? {};
    if (pid !== undefined && name !== undefined) table.set(Number(pid), name);
  }
  return table;
}

/**
 * Whether a pid is a live Claude Code process. `claude agents --json` can carry the pid of a
 * process that has exited, and after a reboot that pid may belong to something else.
 */
export function liveCheck(platform: NodeJS.Platform, exec: Exec, env: Env): (pid: number | null) => boolean {
  let table: Map<number, string> | null = null;
  return (pid) => {
    if (pid === null || !Number.isInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
    } catch (e) {
      if (errorCode(e) !== 'EPERM') return false;
    }
    if (platform === 'linux') {
      try {
        return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('claude');
      } catch {
        return false;
      }
    }
    table ??= processTable(platform, exec, env);
    // Without a list of programs, a live pid is all there is to go by.
    if (platform === 'win32') return !table.size || /^(claude|\d+\.\d+\.\d+)/i.test(table.get(pid) || '');
    return (table.get(pid) || '').includes('claude');
  };
}

const checkedClaude = new WeakMap<Exec, string>(); // the binary each exec was last checked with

/** Whether version `a` (`2.1.299`) is older than `b`. */
export function olderThan(a: string, b: string): boolean {
  return a.localeCompare(b, 'en', { numeric: true }) < 0;
}

/**
 * The version of Claude Code here, after checking that it is installed and new enough; null when
 * its version line cannot be read, which passes, so a change to that line does not lock anyone out.
 * @throws {Failure} code `claude-missing` or `claude-old`
 */
export function programVersion(h: Machine): string | null {
  if (h.platform === 'win32' && isScript(h.programs.claude))
    throw new Failure(
      `${h.programs.claude} is a script, and this cannot tell which program it runs. Set AGENTS_CLAUDE_BIN to the path of claude.exe, or "claude" in the config file.`,
      'claude-missing',
    );
  const r = h.exec(h.programs.claude, ['--version'], { cwd: h.home, env: h.env, timeout: 30000 });
  if (r.missing)
    throw new Failure(
      `Claude Code is not installed on this host, or not on PATH (looked for ${h.programs.claude}). Install it from https://code.claude.com/docs/en/setup, or set "claude" in the config file, or AGENTS_CLAUDE_BIN, to its path.`,
      'claude-missing',
    );
  if (r.code !== 0) throw new Failure(`${h.programs.claude} --version failed: ${lastLine(r)}`, 'claude-missing');
  const [version] = /\d+\.\d+\.\d+/.exec(r.stdout) ?? [null];
  if (version && olderThan(version, MIN_CLAUDE))
    throw new Failure(
      `Claude Code ${version} is too old: agents needs ${MIN_CLAUDE} or later. Update it with: claude update`,
      'claude-old',
    );
  return version;
}

/** The same check, made once for a process: `agents watch` lists many times in one. */
export function requireProgram(h: Machine): void {
  if (checkedClaude.get(h.exec) === h.programs.claude) return;
  programVersion(h);
  checkedClaude.set(h.exec, h.programs.claude);
}

/** Whether an account is signed in, from the exit code and JSON of `claude auth status`; null when that cannot be read. */
export function signedIn(h: Machine, root: Root): boolean | null {
  const r = onRoot(h, root, ['auth', 'status'], { timeout: 30000 });
  if (r.code === 0) return true;
  return fields(tryJson(r.stdout)).loggedIn === false ? false : null;
}

/** What a person runs to sign in to an account. */
export function loginCommand(root: Root, platform: NodeJS.Platform): string {
  return `${rootPrefix(root, platform)}claude auth login`;
}

/**
 * Refuse an account that is not signed in. When Claude Code does not say, it is left to report the
 * problem itself.
 * @throws {Failure} code `claude-login`, with the command that signs in
 */
export function requireLogin(h: Machine, root: Root): void {
  if (signedIn(h, root) === false)
    throw new Failure(
      `Claude Code is not signed in on the ${root.account} account. Sign in with: ${loginCommand(root, h.platform)}`,
      'claude-login',
    );
}

/** What a failed `claude` command said, in one line. */
export function lastLine(r: Ran): string {
  return (
    stripAnsi(r.stderr || r.stdout)
      .trim()
      .split('\n')
      .pop() || `exit ${r.code}`
  );
}

/** Run `claude` on an account, in the home folder unless told otherwise. */
export function onRoot(h: Machine, root: Root, args: readonly string[], opts: RunOptions = {}): Ran {
  return h.exec(h.programs.claude, args, { cwd: h.home, env: rootEnv(h, root), ...opts });
}
