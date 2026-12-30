'use strict';

/** Ending processes: a wrong number, or a program that reads one wrongly, can end all that a person runs. */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { endProcess } = require('../ci/end-process');

const ROOT = path.join(__dirname, '..');

test('only the number of one other process is ended', () => {
  const ended = [];
  const end = (pid) => endProcess(pid, (...args) => ended.push(args));
  for (const pid of [0, -1, 1, -1234567, 1.5, NaN, Infinity, 2 ** 60, '1234567', null, undefined, process.pid])
    assert.throws(() => end(pid), TypeError, String(pid));
  assert.deepStrictEqual(ended, []);
  end(1234567);
  assert.deepStrictEqual(ended, [[1234567, 'SIGKILL']]);
  endProcess(1234567, () => {
    throw Object.assign(new Error('gone'), { code: 'ESRCH' });
  });
  assert.throws(
    () =>
      endProcess(1234567, () => {
        throw Object.assign(new Error('not yours'), { code: 'EPERM' });
      }),
    /not yours/,
  );
});

test('a process is ended nowhere else, and never by a program for it', () => {
  // memory-limit.mjs ends the groups it started, and only on a runner that is thrown away.
  const MAY = { 'ci/end-process.js': 1, 'ci/memory-limit.mjs': 1 };
  const files = fs
    .readdirSync(ROOT, { recursive: true })
    .map((f) => f.split(path.sep).join('/'))
    .filter(
      (f) =>
        /\.(c|m)?js$|\.(sh|ps1|ya?ml)$/.test(f) && !/(^|\/)(node_modules|\.git)\//.test(f) && !f.startsWith('test/'),
    );
  assert.ok(files.includes('ci/real-claude.js') && files.includes('install.sh'));
  for (const file of files) {
    const code = fs
      .readFileSync(path.join(ROOT, file), 'utf8')
      .split('\n')
      .filter((l) => !/^\s*(\/\/|\/?\*|#)/.test(l))
      .join('\n');
    // Signal 0 ends nothing: it asks whether a process is there.
    assert.strictEqual(
      [...code.matchAll(/process\.kill\((?![^,()]+, 0\))/g)].length,
      MAY[file] || 0,
      `${file} ends a process`,
    );
    assert.doesNotMatch(
      code,
      /['"`](kill|pkill|killall|skill|taskkill(\.exe)?|Stop-Process)['"`]|^\s*(sudo )?(pkill|killall|skill|taskkill|Stop-Process|kill)\s|(terminate|kill)-(user|session)/m,
      file,
    );
  }
});
