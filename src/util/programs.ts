/** Finding and running programs, on Windows never through a shell. */

import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { errorCode } from './unknown.ts';

export type Env = Readonly<Record<string, string | undefined>>;

export interface RunOptions {
  cwd?: string | undefined;
  env?: Env | undefined;
  timeout?: number | undefined; // milliseconds
}

/** What a program said, and whether there was none to run. */
export interface Ran {
  code: number;
  stdout: string;
  stderr: string;
  missing?: boolean;
}

export type Exec = (bin: string, args: readonly string[], opts?: RunOptions) => Ran;

export function runProgram(bin: string, args: readonly string[], opts: RunOptions = {}): Ran {
  const r = cp.spawnSync(bin, args, {
    cwd: opts.cwd,
    env: opts.env,
    encoding: 'utf8',
    timeout: opts.timeout ?? 30000,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
  const missing = errorCode(r.error) === 'ENOENT';
  return {
    code: r.status ?? 1,
    stdout: outputOf(r.stdout),
    stderr: outputOf(r.stderr) || (r.error?.message ?? ''),
    missing,
  };
}

/** Node gives null here for a program that never ran, which its types do not say. */
function outputOf(stream: string | null): string {
  return stream ?? '';
}

/** Start a process that outlives this one, in its own process group, with no terminal and no output kept. */
export function spawnDetached(bin: string, args: readonly string[], opts: Omit<RunOptions, 'timeout'> = {}): void {
  const child = cp.spawn(bin, args, {
    cwd: opts.cwd,
    env: opts.env,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
}

/** A program that comes with Windows, by its full path: Windows looks for a bare name in the current folder first. */
export function systemProgram(env: Env, name: string): string {
  return path.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32', name);
}

/**
 * A file of this package that is run by itself, by its place next to the one that asks, whose
 * `import.meta.url` is `from`. It has the same ending: .js in the package, .ts in a checkout.
 */
export function partOf(from: string, name: string): string {
  return fileURLToPath(new URL(`${name}${path.extname(from)}`, from));
}

/** Whether Windows runs a file through a shell. */
export function isScript(file: string): boolean {
  return /\.(cmd|bat|ps1)$/i.test(file);
}

/**
 * The `.exe` an npm, pnpm or yarn `.cmd` shim runs; null for any other script. Node cannot run a
 * `.cmd` without cmd.exe, which would read a prompt's quotes, `%` and `&` as its own, so the
 * shim is read and its program run instead.
 */
export function shimTarget(file: string): string | null {
  try {
    const [, target] = /"%(?:~dp0|dp0%)\\?([^"%]+\.exe)"\s+%\*/i.exec(fs.readFileSync(file, 'utf8')) ?? [];
    if (!target) return null;
    const exe = path.join(path.dirname(file), target);
    return fs.statSync(exe).isFile() ? exe : null;
  } catch {
    return null;
  }
}

/**
 * The same as findBin for a program on Windows, always as a full path: Windows looks for a bare
 * name in the current folder first. A script that no program can be read from is given only when
 * there is nothing better, for the caller to refuse.
 */
export function findExe(name: string, env: Env, places: readonly [string, ...string[]]): string {
  const dirs = (env.PATH || env.Path || '')
    .split(';')
    .map((d) => d.replace(/"/g, ''))
    // The aliases there open apps from the Store: `claude` would be the desktop app.
    .filter((d) => path.isAbsolute(d) && !/\\Microsoft\\WindowsApps\\?$/i.test(d));
  const tries = [...dirs.flatMap((d) => [path.join(d, `${name}.exe`), path.join(d, `${name}.cmd`)]), ...places].filter(
    (p) => fs.existsSync(p),
  );
  for (const p of tries) {
    const exe = isScript(p) ? shimTarget(p) : p;
    if (exe) return exe;
  }
  return tries[0] || places[0];
}

/** The first executable of that name on PATH, else the first of the usual places that exists, else the bare name. */
export function findBin(name: string, env: Env, places: readonly string[]): string {
  for (const dir of (env.PATH || '').split(path.delimiter).filter((d) => path.isAbsolute(d))) {
    const p = path.join(dir, name);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return places.find((p) => fs.existsSync(p)) || name;
}
