/** wait, send --wake, check, and the step a session was cut off in. */

import test, { type TestContext } from 'node:test';
import assert from 'node:assert';
import net from 'node:net';
import path from 'node:path';
import type { Listed } from '../src/harness/types.ts';
import type { CheckedHost } from '../src/output/schema.ts';
import type { Exec } from '../src/util/programs.ts';
import {
  WORK,
  socketPath,
  writeKey,
  tmpHome,
  write,
  dirs,
  fakeExec,
  hostDeps,
  cli,
  stubSsh,
  type Fake,
} from './helpers.ts';

const ID = '00000001';
const SESSION = `${ID}-1111-4222-8333-444444444444`;

/** One background session, asleep or as `now` says, whose state a test can change; a respawn gives it a process and an inbox. */
async function machine(
  t: TestContext,
  {
    now = {},
    auth,
    version,
    transcript = [],
  }: {
    now?: Partial<Pick<Listed, 'pid' | 'status' | 'state' | 'waitingFor'>>;
    auth?: Fake['auth'];
    version?: Fake['version'];
    transcript?: readonly object[];
  } = {},
) {
  const home = tmpHome(t);
  dirs(home, ['.claude', '.claude-work']);
  const base = path.join(home, '.claude');
  const row = { id: ID, kind: 'background', cwd: home, sessionId: SESSION, name: 'till', state: 'done', ...now };
  write(path.join(base, 'jobs', ID, 'state.json'), { state: row.state, name: 'till', sessionId: SESSION });
  write(
    path.join(base, 'projects', home.replace(/[^A-Za-z0-9]/g, '-'), `${SESSION}.jsonl`),
    transcript.map((e) => `${JSON.stringify(e)}\n`).join('') || '{}\n',
  );
  const socket = socketPath(home);
  const got: string[] = [];
  const server = net.createServer((c) => c.on('data', (d) => got.push(String(d))));
  await new Promise<void>((r) => {
    server.listen(socket, r);
  });
  t.after(() => server.close());
  const fx = fakeExec({
    home,
    agents: { [base]: [row] },
    ...(auth ? { auth } : {}),
    ...(version !== undefined ? { version } : {}),
  });
  const live = new Set<number | null>(now.pid ? [now.pid] : []);
  const exec: Exec = (bin, args, opts) => {
    if (args[0] === 'respawn') {
      Object.assign(row, { pid: 7, status: 'idle' });
      live.add(7);
      write(path.join(base, 'sessions/7.json'), {
        pid: 7,
        kind: 'bg',
        jobId: ID,
        sessionId: SESSION,
        name: 'till',
        messagingSocketPath: socket,
        peerProtocol: 1,
      });
      writeKey(base, 7, socket, 'key');
    }
    return fx.exec(bin, args, opts);
  };
  const d = hostDeps(home, { exec, config: { accounts: [WORK], hosts: [{ name: 'hub' }] } });
  d.isLive = (pid) => live.has(pid);
  const run = (argv: string[], more: Parameters<typeof cli>[1] = {}) =>
    cli(argv, { here: 'laptop', hostDeps: d, ssh: stubSsh().ssh, ...more });
  return { home, row, got, calls: fx.calls, run };
}

test('wait returns when the session has stopped working, and says what it does then', async (t) => {
  const { row, run } = await machine(t, { now: { pid: 5, status: 'busy', state: 'working' } });
  const waits = [];
  const wait = async (ms: number) => {
    waits.push(ms);
    if (waits.length === 2) Object.assign(row, { status: 'waiting', waitingFor: 'permission prompt' });
    return true;
  };
  const r = await run(['wait', 'till', '--json'], { wait });
  assert.strictEqual(r.code, 0, r.error?.message);
  const j = JSON.parse(r.stdout);
  assert.deepStrictEqual([waits.length, j.session.activity, j.session.needs], [2, 'waiting', 'permission prompt']);
  assert.match(
    (await run(['wait', 'till'], { wait })).stdout,
    /^till \(00000001\) on laptop: waiting, permission prompt\n$/,
  );
});

test('wait gives up after --timeout with a code of its own, and a session that sleeps is not waited for', async (t) => {
  const busy = await machine(t, { now: { pid: 5, status: 'busy', state: 'working' } });
  let clock = 0;
  const r = await busy.run(['wait', 'till', '--timeout', '5'], {
    wait: async (ms: number) => {
      clock += ms;
      return true;
    },
    now: () => clock,
  });
  assert.deepStrictEqual([r.code, r.error?.code], [1, 'timeout']);
  const asleep = await machine(t);
  assert.match(
    (await asleep.run(['wait', 'till'], { wait: () => assert.fail('nothing to wait for') })).stdout,
    /: asleep/,
  );
  assert.strictEqual((await asleep.run(['wait', 'till', '--timeout', '0'])).code, 2);
});

test('send --wake wakes a sleeping session first; without it the refusal names the flag', async (t) => {
  const { got, calls, run } = await machine(t);
  const no = await run(['send', 'till', 'hello']);
  assert.deepStrictEqual([no.code, no.error?.code], [4, 'refused']);
  assert.ok(no.error);
  assert.match(no.error.message, /--wake/);
  const r = await run(['send', 'till', 'hello', '--wake', '--json']);
  assert.strictEqual(r.code, 0, r.error?.message);
  assert.strictEqual(calls.filter((c) => c.args[0] === 'respawn').length, 1);
  await new Promise((done) => {
    setTimeout(done, 50);
  });
  assert.match(got.join(''), /hello/);
  await run(['send', 'till', 'again', '--wake']);
  assert.strictEqual(calls.filter((c) => c.args[0] === 'respawn').length, 1, 'one that runs is not woken again');
});

test('summary names the step a session was cut off in, and only when it was', async (t) => {
  const say = (content: object[]) => ({
    type: 'assistant',
    timestamp: '2026-11-30T10:05:00.000Z',
    message: { role: 'assistant', content },
  });
  const user = (content: string | object[]) => ({
    type: 'user',
    timestamp: '2026-11-30T10:00:00.000Z',
    message: { role: 'user', content },
  });
  const call = (id: string, command: string) => ({ type: 'tool_use', id, name: 'Bash', input: { command } });
  const cut = [
    user('ship it'),
    say([call('a', 'npm test')]),
    user([{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }]),
    say([{ type: 'text', text: 'Now the rest.' }, call('b', 'npm run deploy')]),
  ];
  const { run } = await machine(t, { transcript: cut });
  assert.deepStrictEqual(JSON.parse((await run(['summary', 'till', '--json'])).stdout).cutOff, {
    tool: 'Bash',
    input: 'npm run deploy',
  });
  assert.match(
    (await run(['summary', 'till'])).stdout,
    /cut off {2}in Bash: npm run deploy \(it may or may not have finished\)/,
  );
  const whole = await machine(t, { transcript: cut.slice(0, 3) });
  assert.strictEqual(JSON.parse((await whole.run(['summary', 'till', '--json'])).stdout).cutOff, null);
  const running = await machine(t, { transcript: cut, now: { pid: 5, status: 'busy', state: 'working' } });
  assert.strictEqual(
    JSON.parse((await running.run(['summary', 'till', '--json'])).stdout).cutOff,
    null,
    'it is at work on it',
  );
});

test('check says of every host whether the harness is there, new enough and signed in', async (t) => {
  const { home, run } = await machine(t);
  const r = await run(['check', '--json']);
  assert.strictEqual(r.code, 1, 'a host does not answer');
  const j = JSON.parse(r.stdout);
  assert.deepStrictEqual(
    j.hosts.map((h: CheckedHost) => [h.host, h.ok]),
    [
      ['laptop', true],
      ['hub', false],
    ],
  );
  assert.deepStrictEqual(Object.keys(j.hosts[0]), [
    'host',
    'ok',
    'error',
    'harness',
    'accounts',
    'config',
    'state',
    'harnesses',
    'link',
    'way',
  ]);
  assert.deepStrictEqual(j.hosts[0].harness, {
    name: 'Claude Code',
    program: 'claude',
    version: '2.1.358',
    minimum: '2.1.299',
  });
  assert.deepStrictEqual(j.hosts[0].accounts, [
    { account: 'default', dir: path.join(home, '.claude'), signedIn: true, harness: 'claude' },
    { account: 'work', dir: path.join(home, '.claude-work'), signedIn: true, harness: 'claude' },
  ]);
  assert.deepStrictEqual(j.hosts[0].harnesses, [
    {
      id: 'claude',
      name: 'Claude Code',
      program: 'claude',
      version: '2.1.358',
      minimum: '2.1.299',
      preview: null,
      problem: null,
    },
  ]);
  const text = (await run(['check'])).stdout;
  assert.match(text, /^laptop\s+ok\s+Claude Code 2\.1\.358/);
  assert.match(text, /\nhub\s+unreachable/);
});

test('check: not signed in, and no harness at all', async (t) => {
  const out = await machine(t, { auth: { code: 1, stdout: '{"loggedIn":false}' } });
  const r = await out.run(['check', '--host', 'laptop']);
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /default\s+not signed in: claude auth login/);
  const none = await machine(t, { version: null });
  assert.match((await none.run(['check', '--host', 'laptop'])).stdout, /laptop\s+failed.*not installed/);
});
