'use strict';

/** What lib/claude.js and lib/host.js both build on: files, programs, paths and words for a shell. Nothing here knows Claude Code. */

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');

/** A refusal or failure with a code the CLI turns into an exit status. */
class HostError extends Error {
  constructor(message, code = 'failed') {
    super(message);
    this.code = code;
  }
}

/** Single-quote a word for sh and zsh. */
function shq(s) {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(String(s)) ? String(s) : `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/**
 * A word for the shell a person on that platform pastes it into: sh, or on Windows PowerShell.
 * Double quotes where they do, because cmd reads those too.
 */
function quote(s, platform) {
  if (platform !== 'win32') return shq(s);
  const w = String(s);
  if (/^[A-Za-z0-9_+=:./\\~-]+$/.test(w)) return w;
  return /["$`%\u201c-\u201e]|\\$/.test(w) || !w ? `'${w.replace(/['\u2018-\u201b]/g, '$&$&')}'` : `"${w}"`;
}

/** A program and its arguments as one line to paste into that shell. */
function commandLine(argv, platform) {
  const line = argv.map((w) => quote(w, platform)).join(' ');
  // PowerShell takes a quoted first word for a string unless it is called with &.
  return platform === 'win32' && /^['"]/.test(line) ? `& ${line}` : line;
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Do something to a file that Windows refuses for a moment while another process (Claude Code, a
 * virus scanner) has it open. Elsewhere it is tried once.
 */
function whenFree(fn, tries) {
  for (let n = 1; ; n++) {
    try {
      return fn();
    } catch (e) {
      if (process.platform !== 'win32' || n >= tries || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      sleep(Math.min(10 * n, 100));
    }
  }
}

function readJson(file) {
  try {
    return JSON.parse(whenFree(() => fs.readFileSync(file, 'utf8'), 4));
  } catch {
    return null;
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  try {
    whenFree(() => fs.renameSync(tmp, file), 25);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

function defaultExec(bin, args, opts = {}) {
  const r = cp.spawnSync(bin, args, {
    cwd: opts.cwd, env: opts.env, encoding: 'utf8', timeout: opts.timeout || 30000,
    stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024, windowsHide: true,
  });
  const missing = Boolean(r.error && r.error.code === 'ENOENT');
  return { code: r.status === null ? 1 : r.status, stdout: r.stdout || '', stderr: r.stderr || (r.error ? r.error.message : ''), missing };
}

/** Start a process that outlives this one, in its own process group, with no terminal and no output kept. */
function defaultSpawnDetached(bin, args, opts = {}) {
  const child = cp.spawn(bin, args, { cwd: opts.cwd, env: opts.env, detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  return child.pid;
}

/** A program that comes with Windows, by its full path: Windows looks for a bare name in the current folder first. */
function systemProgram(env, name) {
  return path.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32', name);
}

/** Whether Windows runs a file through a shell. */
function isScript(file) {
  return /\.(cmd|bat|ps1)$/i.test(file);
}

/**
 * The `.exe` an npm, pnpm or yarn `.cmd` shim runs; null for any other script. Node cannot run a
 * `.cmd` without cmd.exe, which would read a prompt's quotes, `%` and `&` as its own, so the
 * shim is read and its program run instead.
 */
function shimTarget(file) {
  try {
    const m = /"%(?:~dp0|dp0%)\\?([^"%]+\.exe)"\s+%\*/i.exec(fs.readFileSync(file, 'utf8'));
    const exe = m && path.join(path.dirname(file), m[1]);
    return exe && fs.statSync(exe).isFile() ? exe : null;
  } catch {
    return null;
  }
}

/**
 * The same as findBin for a program on Windows, always as a full path: Windows looks for a bare
 * name in the current folder first. A script that no program can be read from is given only when
 * there is nothing better, for the caller to refuse.
 */
function findExe(name, env, places) {
  const dirs = String(env.PATH || env.Path || '').split(';').map((d) => d.replace(/"/g, ''))
    // The aliases there open apps from the Store: `claude` would be the desktop app.
    .filter((d) => path.isAbsolute(d) && !/\\Microsoft\\WindowsApps\\?$/i.test(d));
  const tries = [...dirs.flatMap((d) => [path.join(d, `${name}.exe`), path.join(d, `${name}.cmd`)]), ...places].filter((p) => fs.existsSync(p));
  for (const p of tries) {
    const exe = isScript(p) ? shimTarget(p) : p;
    if (exe) return exe;
  }
  return tries[0] || places[0];
}

/** The first executable of that name on PATH, else the first of the usual places that exists, else the bare name. */
function findBin(name, env, places) {
  for (const dir of String(env.PATH || '').split(path.delimiter).filter((d) => path.isAbsolute(d))) {
    const p = path.join(dir, name);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return places.find((p) => fs.existsSync(p)) || name;
}

/** Whether two paths name the same folder; on Windows without regard to case. */
function samePath(a, b) {
  const [x, y] = [a, b].map((p) => path.resolve(p));
  return x === y || (process.platform === 'win32' && x.toLowerCase() === y.toLowerCase());
}

function realOrSelf(p) {
  try {
    // Only the native one spells out a short Windows name such as RUNNER~1.
    return process.platform === 'win32' ? fs.realpathSync.native(p) : fs.realpathSync(p);
  } catch {
    return p;
  }
}

/** Remove terminal control sequences. */
function stripAnsi(s) {
  return String(s)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-_]/g, '');
}

/** Call fn with each line of a file, read in chunks so a transcript of hundreds of MB never sits in memory. */
function eachLine(file, fn) {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(4 * 1024 * 1024);
  const utf8 = new StringDecoder('utf8'); // a character can straddle two chunks
  let rest = '';
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      const lines = (rest + utf8.write(buf.subarray(0, n))).split('\n');
      rest = lines.pop();
      for (const l of lines) fn(l);
    }
    if (rest) fn(rest);
  } finally {
    fs.closeSync(fd);
  }
}

function toMs(v) {
  if (v === null || v === undefined || v === '') return NaN;
  return typeof v === 'number' ? v : Date.parse(v);
}

function isoOrNull(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

module.exports = {
  HostError, shq, quote, commandLine, sleep, whenFree, readJson, isDir, writeJsonAtomic, defaultExec, defaultSpawnDetached, systemProgram,
  isScript, shimTarget, findExe, findBin, samePath, realOrSelf, stripAnsi, eachLine, toMs, isoOrNull,
};
