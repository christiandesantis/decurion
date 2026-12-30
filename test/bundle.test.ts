'use strict';

/** The order of the folders, and what follows from it: what is sent to another host is whole there, where nothing of this package is on the disk. */

const test = require('node:test');
const assert = require('node:assert');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { bundle, filesNeeded } = require('../lib/reach/bundle');
const { tmpHome, write } = require('./helpers');

// From the command line down (DESIGN.md, "The map").
const FOLDERS = ['cli', 'output', 'service', 'reach', 'host', 'harness', 'util'];

test('each folder uses only the ones below it', () => {
  const lib = path.join(__dirname, '..', 'lib');
  assert.deepStrictEqual(fs.readdirSync(lib).sort(), [...FOLDERS].sort());
  for (const file of fs.readdirSync(lib, { recursive: true }).filter((f) => f.endsWith('.js'))) {
    const [folder] = file.split(path.sep);
    for (const [, name] of fs.readFileSync(path.join(lib, file), 'utf8').matchAll(/require\('(\.[^']+)'\)/g)) {
      const used = path.relative(lib, path.join(lib, path.dirname(file), name)).split(path.sep)[0];
      if (used === '..') assert.match(name, /package\.json$/);
      else assert.ok(FOLDERS.indexOf(used) >= FOLDERS.indexOf(folder), `${file} uses ${used}`);
    }
  }
});

test('it holds the files of the host side and no others, and they need nothing but each other and Node', () => {
  const files = filesNeeded();
  for (const [id, { source, links }] of files) {
    assert.match(id, /^(host|harness|util)\//, `${id} is not for another host`);
    for (const [, name] of source.matchAll(/require\('([^']+)'\)/g))
      assert.ok(name.startsWith('node:') || files.has(links[name]), `${id} needs ${name}`);
  }
});

test('it runs from stdin in an empty folder, and does what a call here would', (t) => {
  const home = tmpHome(t);
  write(path.join(home, 'code/shop/.git/HEAD'), 'x');
  const ask = (req) => {
    const r = cp.spawnSync(process.execPath, ['-', Buffer.from(JSON.stringify(req)).toString('base64')], {
      input: bundle(),
      encoding: 'utf8',
      cwd: home,
      env: { HOME: home, USERPROFILE: home, PATH: '', SystemRoot: process.env.SystemRoot },
    });
    assert.strictEqual(r.stderr, '');
    return JSON.parse(r.stdout);
  };
  assert.deepStrictEqual(ask({ op: 'nope' }), { ok: false, error: 'unknown operation nope', code: 'usage' });
  assert.strictEqual(ask({ op: 'list' }).code, 'claude-missing');
});
