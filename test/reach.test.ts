/** What comes from another machine: it is looked at before it is used. */

import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { run } from '../src/reach/index.ts';
import { ssh } from '../src/reach/ssh.ts';
import { row, stubSsh, tmpHome, WINDOWS } from './helpers.ts';

const hosts = [{ name: 'devbox', ssh: 'devbox', flag: null, hostnames: [], away: false, reports: null }];
const root = { account: 'default', dir: '/home/sam/.claude' };

test('an answer that is not what was asked for is a failure, and never half a session', async () => {
  const ask = async (answer: unknown) => {
    const deps = { hosts, here: 'laptop', ssh: stubSsh({ devbox: () => answer }).ssh };
    const reply = await run('devbox', { op: 'find', query: 'x' }, deps);
    return reply.ok ? reply.result.matches.length : [reply.code, reply.error];
  };
  const whole = { by: 'id', matches: [{ session: row(), root }], program: 'claude', home: '/home/sam' };
  const unreadable = ['failed', 'it answered find with something that this version cannot read'];
  assert.strictEqual(await ask({ ok: true, result: whole }), 1);
  assert.strictEqual(await ask({ ok: true, result: { ...whole, later: 'a key of a newer version' } }), 1);
  // One of two that cannot be read would leave the other as the only match.
  const two = { ...whole, matches: [...whole.matches, { session: { ...row(), account: 7 }, root }] };
  assert.deepStrictEqual(await ask({ ok: true, result: two }), unreadable);
  const wrong = [null, [], {}, { ...whole, matches: [{ session: { id: 'x' }, root }] }];
  for (const result of [...wrong, { ...whole, matches: [{ session: row(), root: null }] }])
    assert.deepStrictEqual(await ask({ ok: true, result }), unreadable, JSON.stringify(result));
  assert.deepStrictEqual(await ask({ ok: false, error: 'no', code: 'refused' }), ['refused', 'no']);
  assert.deepStrictEqual(await ask({ ok: false, error: 'no', code: 'ENOENT' }), ['failed', 'no']);
  assert.deepStrictEqual(await ask('Welcome to devbox'), ['unreachable', 'ssh exit 0']);
});

test('a letter that arrives in two pieces stays one', { skip: WINDOWS && 'the ssh here is a script' }, async (t) => {
  const bin = tmpHome(t);
  fs.writeFileSync(path.join(bin, 'ssh'), "#!/bin/sh\nprintf 'a\\303'\nsleep 0.3\nprintf '\\251b'\n", { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  t.after(() => {
    process.env.PATH = before;
  });
  assert.strictEqual((await ssh('devbox', 'true', '', 5000)).stdout, 'a\u00e9b');
});
