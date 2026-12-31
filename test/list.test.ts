import test from 'node:test';
import assert from 'node:assert';
import path from 'node:path';
import type { TestContext } from 'node:test';
import type { Host } from '../src/host/context.ts';
import type { Failure } from '../src/util/errors.ts';
import * as host from './parts.ts';
import { WORK, tmpHome, write, dirs, fakeExec, hostDeps } from './helpers.ts';

/** A test may swap a part of a context after it is built. */
type Open<T> = { -readonly [K in keyof T]: T[K] };

function setup(t: TestContext) {
  const home = tmpHome(t);
  dirs(home, ['.claude', '.claude-work']);
  const base = path.join(home, '.claude');
  const work = path.join(home, '.claude-work');
  const agents = {
    [base]: [
      {
        pid: 101,
        kind: 'interactive',
        cwd: '/p/a',
        sessionId: 'aaaa1111-0000',
        name: 'in-terminal',
        status: 'idle',
        startedAt: 1,
      },
      {
        pid: 102,
        kind: 'interactive',
        cwd: '/p/b',
        sessionId: 'bbbb2222-0000',
        name: 'exited',
        status: 'idle',
        startedAt: 2,
      },
      {
        pid: 103,
        id: 'cccc3333',
        kind: 'background',
        cwd: '/p/c',
        sessionId: 'cccc3333-0000',
        name: 'bg-live',
        status: 'busy',
        state: 'working',
        startedAt: 3,
      },
      {
        pid: 104,
        id: 'dddd4444',
        kind: 'background',
        cwd: '/p/d',
        sessionId: 'dddd4444-0000',
        name: 'bg-stale-pid',
        status: 'idle',
        state: 'done',
        startedAt: 4,
      },
      {
        id: 'eeee5555',
        kind: 'background',
        cwd: '/p/e',
        sessionId: 'eeee5555-0000',
        name: 'bg-stopped',
        state: 'blocked',
        startedAt: 5,
      },
      {
        pid: 106,
        kind: 'interactive',
        cwd: '/p/f',
        sessionId: 'ffff6666-0000',
        name: 'other-term',
        status: 'idle',
        startedAt: 6,
      },
    ],
    [work]: [
      {
        pid: 201,
        id: 'wwww0001',
        kind: 'background',
        cwd: '/w/a',
        sessionId: 'wwww0001-0000',
        name: 'work-bg',
        status: 'idle',
        state: 'done',
        startedAt: 7,
      },
    ],
  };
  write(path.join(base, 'sessions/101.json'), {
    pid: 101,
    kind: 'interactive',
    entrypoint: 'cli',
    sessionId: 'aaaa1111-0000',
    bridgeSessionId: 'session_01abc',
  });
  write(path.join(base, 'sessions/103.json'), {
    pid: 103,
    kind: 'bg',
    jobId: 'cccc3333',
    sessionId: 'cccc3333-0000',
    bridgeSessionId: 'session_01bg',
  });
  write(path.join(base, 'sessions/106.json'), { pid: 106, kind: 'interactive', sessionId: 'ffff6666-0000' });
  write(path.join(work, 'sessions/201.json'), { pid: 201, kind: 'bg', jobId: 'wwww0001', sessionId: 'wwww0001-0000' });
  const fx = fakeExec({ home, agents });
  const h: Open<Host> = host.context(
    hostDeps(home, {
      exec: fx.exec,
      live: [101, 103, 106, 201],
      env: { CLAUDE_CONFIG_DIR: work },
      config: { accounts: [WORK] },
    }),
  );
  return { home, h, calls: fx.calls };
}

test("every account is listed, each with its own CLAUDE_CONFIG_DIR, and the default one never inherits the caller's", async (t) => {
  const { home, h, calls } = setup(t);
  const r = await host.list(h);
  assert.deepStrictEqual(
    r.roots.map((x) => x.account),
    ['default', 'work'],
  );
  const agentCalls = calls.filter((c) => c.args[0] === 'agents');
  assert.deepStrictEqual(
    agentCalls.map((c) => c.root),
    [path.join(home, '.claude'), path.join(home, '.claude-work')],
  );
  assert.strictEqual(agentCalls[0].configDirSet, false);
  assert.ok(r.sessions.some((s) => s.account === 'work' && s.name === 'work-bg'));
});

test('stale pids: an exited interactive session is dropped, a background one stays as not running', async (t) => {
  const { h } = setup(t);
  const names = (await host.list(h)).sessions.map((s) => s.name);
  assert.deepStrictEqual(names, ['in-terminal', 'bg-live', 'bg-stale-pid', 'bg-stopped', 'other-term', 'work-bg']);
  const stale = (await host.list(h)).sessions.find((s) => s.name === 'bg-stale-pid');
  assert.strictEqual(stale?.running, false);
  assert.strictEqual(stale.pid, null);
  assert.strictEqual(stale.status, null);
});

test('Remote Control comes from the registry', async (t) => {
  const { h } = setup(t);
  const by = Object.fromEntries((await host.list(h)).sessions.map((s) => [s.name, s]));
  assert.strictEqual(by['in-terminal'].rc, true);
  assert.strictEqual(by['in-terminal'].link, 'https://claude.ai/code/session_01abc');
  assert.strictEqual(by['bg-live'].rc, true);
  assert.strictEqual(by['bg-stopped'].rc, false);
  assert.strictEqual(by['work-bg'].rc, false);
});

test('an account whose claude fails is reported and the rest still list', async (t) => {
  const { home, h } = setup(t);
  const inner = h.exec;
  h.exec = (bin, args, opts) =>
    args[0] === 'agents' && opts?.env?.CLAUDE_CONFIG_DIR
      ? { code: 1, stdout: '', stderr: 'boom' }
      : inner(bin, args, opts);
  const r = await host.list(h);
  assert.deepStrictEqual(r.errors, [
    { account: 'work', error: 'claude agents --json failed on the work account: boom' },
  ]);
  assert.ok(r.sessions.length > 0);
  assert.ok(home);
});

test('resolve: id prefix, exact name, part of a name; a running background copy wins its own lineage', async (t) => {
  const { h } = setup(t);
  assert.strictEqual((await host.resolve(h, 'cccc33')).session.name, 'bg-live');
  assert.strictEqual((await host.resolve(h, 'work-bg')).root.account, 'work');
  assert.strictEqual((await host.resolve(h, 'stopped')).session.id, 'eeee5555');
  await assert.rejects(
    async () => host.resolve(h, 'bg-'),
    (e: Failure) => e.code === 'ambiguous',
  );
  await assert.rejects(
    async () => host.resolve(h, 'zzz-unknown'),
    (e: Failure) => e.code === 'not-found',
  );
});

test('stop refuses an interactive session', async (t) => {
  const { h, calls } = setup(t);
  await assert.rejects(
    async () => host.stop(h, { query: 'in-terminal' }),
    (e: Failure) => e.code === 'refused' && e.message.includes('open in a terminal, not a background session'),
  );
  assert.ok(!calls.some((c) => c.args[0] === 'stop'));
  const r = await host.stop(h, { query: 'bg-live' });
  assert.strictEqual(r.stopped, true);
  assert.deepStrictEqual(
    calls.filter((c) => c.args[0] === 'stop').map((c) => c.args),
    [['stop', 'cccc3333']],
  );
  assert.strictEqual((await host.stop(h, { query: 'bg-stopped' })).stopped, false);
});

test('screen text: control sequences and spinner fragments go, the words stay', async () => {
  const raw =
    '\x1b[2J\x1b[H\x1b[38;2;1;2;3mHello world\x1b[39m\x1b[1B\x1b[38;2;1;1;1m*\x1b[1Bsecond line here\r\x1b]0;title\x07';
  assert.strictEqual(host.screenText(raw), 'Hello world\nsecond line here');
});
