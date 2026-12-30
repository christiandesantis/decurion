'use strict';

/**
 * Files and paths, on Windows too, where a file another program has open cannot be read or
 * replaced for a moment.
 */

const fs = require('node:fs');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');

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

module.exports = { sleep, readJson, isDir, writeJsonAtomic, samePath, realOrSelf, eachLine };
