/** The `codex` program: where it is, whether it is new enough, and how it is run on an account. */

import path from 'node:path';

import { Failure } from '../../util/errors.ts';
import { samePath } from '../../util/files.ts';
import { findBin } from '../../util/programs.ts';
import type { Env, Ran, RunOptions } from '../../util/programs.ts';
import { shq, stripAnsi } from '../../util/text.ts';
import type { Machine } from '../contract.ts';
import type { Argv, Root } from '../types.ts';

export const NAME = 'Codex';
export const MIN_CODEX = '0.180.0'; // the only one it was tried with
export const NETWORK_NAME = 'chatgpt.com';
export const FOLDER_VAR = 'CODEX_HOME'; // names the folder of an account
export const PREVIEW = 'preview: tested against a stand-in for its API, never with an account';

export function findProgram(home: string, env: Env, configured: string | null): string {
  return (
    env.AGENTS_CODEX_BIN ||
    configured ||
    findBin('codex', env, [path.join(home, '.local/bin/codex'), '/opt/homebrew/bin/codex', '/usr/local/bin/codex'])
  );
}

export function usualDir(h: Machine): string {
  return path.join(h.home, '.codex');
}

export function account(h: Machine, name: string, dir: string): Root {
  return { harness: 'codex', account: name, dir, usual: samePath(dir, usualDir(h)) };
}

/** The environment that puts `codex` on an account. */
export function envOf(h: Machine, root: Root): Env {
  const { [FOLDER_VAR]: _caller, ...env } = h.env;
  return root.usual ? env : { ...env, [FOLDER_VAR]: root.dir };
}

/** A command line of its own that runs `codex` on an account, for a terminal. */
export function argvOf(h: Machine, root: Root, args: readonly string[]): Argv {
  const where = root.usual ? ['-u', FOLDER_VAR] : [`${FOLDER_VAR}=${root.dir}`];
  return ['env', ...where, h.programs.codex, ...args];
}

export function signIn(_h: Machine, root: Root): string {
  return `${root.usual ? '' : `${FOLDER_VAR}=${shq(root.dir)} `}codex login`;
}

/** What a failed `codex` command said, in one line. */
function lastLine(r: Ran): string {
  const said = stripAnsi(r.stderr || r.stdout).trim();
  return said.split('\n').pop() || `exit ${r.code}`;
}

/** Run `codex` on an account, and give what it printed. */
export function run(h: Machine, root: Root, args: readonly string[], opts: RunOptions = {}): string {
  const r = h.exec(h.programs.codex, args, { cwd: h.home, env: envOf(h, root), ...opts });
  if (r.code !== 0) throw new Failure(`codex ${args.join(' ')} failed: ${lastLine(r)}`);
  return r.stdout;
}

const checked = new WeakSet<Machine['exec']>();

/**
 * The version of Codex here; null when its version line cannot be read, which passes.
 * @throws {Failure} code `codex-missing` or `codex-old`
 */
export function version(h: Machine): string | null {
  if (h.platform === 'win32') throw new Failure('Codex on Windows does not work with agents yet', 'codex-missing');
  const r = h.exec(h.programs.codex, ['--version'], { cwd: h.home, env: h.env, timeout: 30000 });
  if (r.missing)
    throw new Failure(
      `Codex is not installed on this host, or not on PATH (looked for ${h.programs.codex}). Install it from https://learn.chatgpt.com/docs/codex/cli, or set "codex" in the config file, or AGENTS_CODEX_BIN, to its path.`,
      'codex-missing',
    );
  if (r.code !== 0) throw new Failure(`${h.programs.codex} --version failed: ${lastLine(r)}`, 'codex-missing');
  const [found] = /\d+\.\d+\.\d+/.exec(r.stdout) ?? [null];
  if (found && found.localeCompare(MIN_CODEX, 'en', { numeric: true }) < 0)
    throw new Failure(
      `Codex ${found} is too old: agents needs ${MIN_CODEX} or later. Update it with: codex update`,
      'codex-old',
    );
  return found;
}

/** The same check, made once for a process. */
export function requireProgram(h: Machine): void {
  if (checked.has(h.exec)) return;
  version(h);
  checked.add(h.exec);
}
