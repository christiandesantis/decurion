/** The order of the folders, and what follows from it: what is sent to another host is whole there, where nothing of this package is on the disk. */

import test from 'node:test';
import assert from 'node:assert';
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { bundle } from '../src/reach/bundle.ts';
import { NODE, tmpHome, write } from './helpers.ts';

// From the command line down (DESIGN.md, "The map").
const FOLDERS = ['cli', 'output', 'service', 'reach', 'link', 'host', 'harness', 'road', 'gate', 'util'];

test('each folder uses only the ones below it', () => {
  const src = path.join(import.meta.dirname, '..', 'src');
  const entries = fs.readdirSync(src, { recursive: true, encoding: 'utf8' });
  assert.deepStrictEqual(
    entries.filter((f) => !f.includes(path.sep)).sort(),
    [...FOLDERS, 'agents.ts', 'index.ts'].sort(),
  );
  for (const file of entries.filter((f) => f.endsWith('.ts') && f.includes(path.sep))) {
    const [folder] = file.split(path.sep);
    for (const [, name] of fs.readFileSync(path.join(src, file), 'utf8').matchAll(/ from '(\.[^']+)'/g)) {
      const [used] = path.relative(src, path.join(src, path.dirname(file), name)).split(path.sep);
      assert.ok(FOLDERS.includes(used) && FOLDERS.indexOf(used) >= FOLDERS.indexOf(folder), `${file} uses ${used}`);
    }
  }
});

test('what goes between machines knows no harness by name', () => {
  for (const folder of ['gate', 'road', 'link'])
    for (const file of fs.readdirSync(path.join(import.meta.dirname, '..', 'src', folder)))
      assert.doesNotMatch(
        fs.readFileSync(path.join(import.meta.dirname, '..', 'src', folder, file), 'utf8'),
        /claude|codex|cross-session/i,
        `${folder}/${file}`,
      );
});

test('it needs nothing but Node', () => {
  const needed = [...bundle().matchAll(/\brequire\("([^"]+)"\)/g)].map((m) => m[1]);
  assert.ok(needed.length > 3);
  assert.deepStrictEqual(
    needed.filter((name) => !name.startsWith('node:')),
    [],
  );
});

test('it runs from stdin in an empty folder, and does what a call here would', (t) => {
  const home = tmpHome(t);
  write(path.join(home, 'code/shop/.git/HEAD'), 'x');
  const ask = (req: { op: string }) => {
    const r = cp.spawnSync(NODE, ['-', Buffer.from(JSON.stringify(req)).toString('base64')], {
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
