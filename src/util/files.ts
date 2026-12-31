/**
 * Files and paths, on Windows too, where a file another program has open cannot be read or
 * replaced for a moment.
 */

import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import { errorCode, parseJson } from './unknown.ts';

export function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Do something to a file that Windows refuses for a moment while another process (Claude Code, a
 * virus scanner) has it open. Elsewhere it is tried once.
 */
function whenFree<T>(fn: () => T, tries: number): T {
  for (let n = 1; ; n++) {
    try {
      return fn();
    } catch (e) {
      if (process.platform !== 'win32' || n >= tries || !['EPERM', 'EACCES', 'EBUSY'].includes(errorCode(e) ?? ''))
        throw e;
      sleep(Math.min(10 * n, 100));
    }
  }
}

/** What a JSON file holds, which nobody has looked at yet; null when there is none that can be read. */
export function readJson(file: string): unknown {
  try {
    return parseJson(whenFree(() => fs.readFileSync(file, 'utf8'), 4));
  } catch {
    return null;
  }
}

export function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** The names in a folder; none when it is not there. */
export function namesIn(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** Make a folder that only its owner can look into, also when it is there already. */
export function ownFolder(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32' && fs.statSync(dir).mode & 0o077) fs.chmodSync(dir, 0o700);
}

/** Write a file whole or not at all. `mode` is who may read it. */
export function writeJsonAtomic(file: string, data: unknown, mode = 0o666): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode });
  try {
    whenFree(() => fs.renameSync(tmp, file), 55);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

const LOCK_MS = 5000; // nobody needs one for so long, so an older one was left behind

/**
 * Do something while no other process does the same: read a file, change it and write it, without losing what
 * another one writes at that moment.
 */
export function withLock<T>(file: string, fn: () => T): T {
  const lock = `${file}.lock`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx', 0o600));
      break;
    } catch (e) {
      if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(errorCode(e) ?? '')) throw e;
      const since = fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
      if (since === undefined && errorCode(e) !== 'EEXIST' && process.platform !== 'win32') throw e;
      // One from the future was left behind too, before the clock was put right.
      if (since !== undefined && Math.abs(Date.now() - since) > LOCK_MS) fs.rmSync(lock, { force: true });
      else sleep(5);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/** Whether two paths name the same folder; on Windows without regard to case. */
export function samePath(a: string, b: string): boolean {
  const x = path.resolve(a);
  const y = path.resolve(b);
  return x === y || (process.platform === 'win32' && x.toLowerCase() === y.toLowerCase());
}

export function realOrSelf(p: string): string {
  try {
    // Only the native one spells out a short Windows name such as RUNNER~1.
    return process.platform === 'win32' ? fs.realpathSync.native(p) : fs.realpathSync(p);
  } catch {
    return p;
  }
}

/** Call fn with each line of a file, read in chunks so a transcript of hundreds of MB never sits in memory. */
export function eachLine(file: string, fn: (line: string) => void): void {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(4 * 1024 * 1024);
  const utf8 = new StringDecoder('utf8'); // a character can straddle two chunks
  let rest = '';
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      const lines = (rest + utf8.write(buf.subarray(0, n))).split('\n');
      rest = lines.pop() ?? '';
      for (const l of lines) fn(l);
    }
    if (rest) fn(rest);
  } finally {
    fs.closeSync(fd);
  }
}
