'use strict';

/** What is sent to another host has to be whole there: nothing of this package is on its disk. */

const test = require('node:test');
const assert = require('node:assert');
const cp = require('node:child_process');
const path = require('node:path');
const { bundle, filesNeeded } = require('../lib/reach/bundle');
const { tmpHome, write } = require('./helpers');

test('it holds the files of the host side and no others, and they need nothing but each other and Node', () => {
  const files = filesNeeded();
  for (const [id, { source, links }] of files) {
    assert.match(id, /^(host|harness|util)\//, `${id} is not for another host`);
    for (const [, name] of source.matchAll(/require\('([^']+)'\)/g)) assert.ok(name.startsWith('node:') || files.has(links[name]), `${id} needs ${name}`);
  }
});

test('it runs from stdin in an empty folder, and does what a call here would', (t) => {
  const home = tmpHome(t);
  write(path.join(home, 'code/shop/.git/HEAD'), 'x');
  const ask = (req) => {
    const r = cp.spawnSync(process.execPath, ['-', Buffer.from(JSON.stringify(req)).toString('base64')], { input: bundle(), encoding: 'utf8', cwd: home, env: { HOME: home, USERPROFILE: home, PATH: '', SystemRoot: process.env.SystemRoot } });
    assert.strictEqual(r.stderr, '');
    return JSON.parse(r.stdout);
  };
  assert.deepStrictEqual(ask({ op: 'nope' }), { ok: false, error: 'unknown operation nope', code: 'usage' });
  assert.strictEqual(ask({ op: 'list' }).code, 'claude-missing');
});
