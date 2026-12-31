/** One model for every kind of session: where it comes from, its key, and that `can` says what the commands then do. */

import test, { type TestContext } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { Abilities } from '../src/harness/index.ts';
import type { Session } from '../src/output/schema.ts';
import type { Exec } from '../src/util/programs.ts';
import { WORK, socketPath, writeKey, tmpHome, trust, write, dirs, fakeExec, hostDeps, cli } from './helpers.ts';

const NOW = Date.parse('2026-11-30T20:00:00.000Z');
const uuid = (n: number) => `0000000${n.toString(16)}-1111-4222-8333-444444444444`;
const NONE = {
  read: false,
  message: false,
  prompt: false,
  answer: false,
  attach: false,
  stop: false,
  done: false,
  wake: false,
  take: false,
  interrupt: false,
};
const can = (...names: (keyof Abilities)[]): Abilities => ({
  ...NONE,
  ...Object.fromEntries(names.map((n) => [n, true])),
});
const LOOKED_AT = can('read', 'message');

// What each process says about how it was started, and what that makes it.
const STARTED = [
  ['terminal', 'cli'],
  ['desktop', 'claude-desktop'],
  ['editor', 'claude-vscode'],
  ['script', 'sdk-cli'],
  ['cloud', 'remote'],
  ['unknown', 'something-new'],
];

/** A machine with a session of every kind, each with a conversation and one inbox that takes every message. */
async function machine(t: TestContext) {
  const home = tmpHome(t);
  dirs(home, ['.claude', '.claude-work', 'code/shop*']);
  const base = path.join(home, '.claude');
  const cwd = path.join(home, 'code/shop');
  const slug = (root: string) => path.join(root, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  const socket = socketPath(home);
  const server = net.createServer((c) => c.resume());
  await new Promise<void>((r) => {
    server.listen(socket, r);
  });
  t.after(() => server.close());
  const listed: { id?: string; sessionId: string; [key: string]: unknown }[] = [];
  const live = new Set<number | null>();
  const talk = (
    n: number,
    {
      root = base,
      entrypoint = 'cli',
      extra = {},
      title = null,
    }: { root?: string; entrypoint?: string; extra?: object; title?: string | null } = {},
  ) =>
    write(
      path.join(slug(root), `${uuid(n)}.jsonl`),
      [
        {
          type: 'user',
          cwd,
          entrypoint,
          sessionId: uuid(n),
          timestamp: '2026-11-30T10:00:00.000Z',
          message: { role: 'user', content: 'mend the till' },
          ...extra,
        },
        {
          type: 'assistant',
          cwd,
          entrypoint,
          sessionId: uuid(n),
          timestamp: '2026-11-30T10:05:00.000Z',
          message: { role: 'assistant', content: [{ type: 'text', text: 'The till is mended.' }] },
          ...extra,
        },
        ...(title ? [{ type: 'custom-title', customTitle: title, sessionId: uuid(n) }] : []),
      ]
        .map((e) => `${JSON.stringify(e)}\n`)
        .join(''),
    );
  const runs = (pid: number, entry: object, { inbox = true } = {}) => {
    live.add(pid);
    write(path.join(base, `sessions/${pid}.json`), {
      pid,
      cwd,
      startedAt: pid,
      ...(inbox ? { messagingSocketPath: socket, peerProtocol: 1 } : {}),
      ...entry,
    });
    writeKey(base, pid, socket, 'key');
  };
  const process_ = (
    n: number,
    name: string,
    entrypoint: string | undefined,
    { host = entrypoint === 'claude-desktop', ...opts }: { host?: boolean; inbox?: boolean } = {},
  ) => {
    listed.push({
      pid: 100 + n,
      kind: 'interactive',
      cwd,
      sessionId: uuid(n),
      name,
      status: 'idle',
      startedAt: 100 + n,
    });
    runs(
      100 + n,
      {
        kind: 'interactive',
        entrypoint,
        sessionId: uuid(n),
        name,
        ...(host ? { hostSessionId: 'local_made-up' } : {}),
      },
      opts,
    );
  };
  const job = (n: number, name: string, { running = false, state = {} } = {}) => {
    const id = uuid(n).slice(0, 8);
    listed.push({
      id,
      kind: 'background',
      cwd,
      sessionId: uuid(n),
      name,
      state: 'done',
      startedAt: n,
      ...(running ? { pid: 100 + n, status: 'idle' } : {}),
    });
    write(path.join(base, 'jobs', id, 'state.json'), {
      state: 'done',
      name,
      sessionId: uuid(n),
      template: 'bg',
      ...state,
    });
    if (running) runs(100 + n, { kind: 'bg', entrypoint: 'cli', jobId: id, sessionId: uuid(n), name });
  };
  const fx = fakeExec({ home, agents: { [base]: listed } });
  const exec: Exec = (bin, args, opts) => {
    if (args[0] === 'respawn') {
      const woken = listed.find((s) => s.id === args[1]);
      assert.ok(woken);
      runs(900, { kind: 'bg', jobId: args[1], sessionId: woken.sessionId });
    }
    if (args[0] === '--resume') return resumed(args);
    return fx.exec(bin, args, opts);
  };
  /** Claude Code goes on with a conversation, or with an empty copy of one that something has open. */
  const resumed = (args: readonly string[]) => {
    const wanted = args[1];
    const open = [...live].some((pid) => {
      const file = path.join(base, `sessions/${pid}.json`);
      return fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).sessionId === wanted;
    });
    const sessionId = open || holds.has(wanted) ? uuid(15) : wanted;
    const id = sessionId.slice(0, 8);
    const pid = 1000 + listed.length;
    listed.push({ id, kind: 'background', cwd, sessionId, name: 'taken', status: 'idle', state: 'blocked', pid });
    write(path.join(base, 'jobs', id, 'state.json'), { state: 'blocked', name: 'taken', sessionId });
    runs(pid, { kind: 'bg', entrypoint: 'cli', jobId: id, sessionId, name: 'taken' });
    return { code: 0, stdout: `backgrounded · ${id} · taken (idle — send a prompt to start)\n`, stderr: '' };
  };
  const holds = new Set<string>(); // conversations that something opened in this very moment
  const d = hostDeps(home, { exec, now: () => NOW, config: { accounts: [WORK], hosts: [{ name: 'hub' }] } });
  d.isLive = (pid) => live.has(pid);
  const run = async (...argv: string[]) => {
    const r = await cli([...argv, '--json'], {
      here: 'laptop',
      hostDeps: d,
      cwd,
      now: () => NOW,
      ssh: async () => ({ code: 255, stdout: '', stderr: 'down' }),
    });
    return r.error ? { ok: false, code: r.error.code, error: r.error.message } : JSON.parse(r.stdout);
  };
  const text = async (...argv: string[]) =>
    (
      await cli(argv, {
        here: 'laptop',
        hostDeps: d,
        cwd,
        now: () => NOW,
        ssh: async () => ({ code: 255, stdout: '', stderr: 'down' }),
      })
    ).stdout;
  return { home, base, cwd, slug, socket, d, talk, process_, job, runs, run, text, listed, calls: fx.calls, holds };
}

const byName = (j: { sessions: (Session & { name: string })[] }) =>
  Object.fromEntries(j.sessions.map((s) => [s.name, s]));

/** Do to a session what each ability names, by its key, and give which of them worked. */
async function tried(run: Awaited<ReturnType<typeof machine>>['run'], key: string) {
  const worked = {
    read: (await run('search', key, 'till')).ok && (await run('read', key, '--turns', '1')).ok,
    message: (await run('send', key, 'hello')).ok,
    attach: (await run('open', key)).ok,
    stop: (await run('stop', key)).stopped === true,
    done: (await run('done', key)).ok,
    wake: (await run('wake', key)).woken === true,
    take: (await run('take', key)).ok === true,
  };
  return { ...worked, prompt: worked.attach, answer: worked.attach, interrupt: false };
}

test('origin: a background session is that however it was started, any other is what its process says', async (t) => {
  const { process_, job, run } = await machine(t);
  STARTED.forEach(([origin, entrypoint], i) => process_(i + 1, origin, entrypoint));
  process_(9, 'silent', undefined);
  process_(11, 'run by a session of the app', 'claude-desktop', { host: false });
  job(10, 'made', { running: true });
  const s = byName(await run('ls'));
  for (const [origin] of STARTED) assert.strictEqual(s[origin].origin, origin);
  assert.deepStrictEqual([s.silent.origin, s.made.origin], ['unknown', 'background']);
  assert.strictEqual(
    s['run by a session of the app'].origin,
    'unknown',
    'what a session of the app runs inherits its name, and is none of its sessions',
  );
  assert.deepStrictEqual(
    [s.desktop.kind, s.desktop.found, s.desktop.activity],
    ['interactive', false, 'idle'],
    'what was there before means what it did',
  );
});

test('can: what it says of each kind of session is what the commands do', async (t) => {
  const { base, process_, job, talk, run } = await machine(t);
  STARTED.forEach(([origin, entrypoint], i) => {
    process_(i + 1, origin, entrypoint);
    talk(i + 1, { entrypoint });
  });
  process_(7, 'bare', 'sdk-cli', { inbox: false });
  talk(7);
  process_(8, 'nothing said yet', 'cli');
  job(9, 'running', { running: true });
  talk(9);
  job(10, 'asleep');
  talk(10);
  job(11, 'held');
  talk(11);
  process_(11, 'held in a terminal', 'cli');
  job(12, 'shell command', { state: { template: 'exec' } });
  job(13, 'conversation gone', { state: { linkScanPath: path.join(base, 'projects/x/gone.jsonl') } });
  job(14, 'never prompted');
  const s = byName(await run('ls', '--all'));
  const expected = {
    ...Object.fromEntries(STARTED.map(([origin]) => [origin, LOOKED_AT])),
    bare: can('read'),
    'nothing said yet': can('message'),
    running: can('read', 'message', 'prompt', 'answer', 'attach', 'stop', 'done'),
    asleep: can('read', 'prompt', 'answer', 'attach', 'done', 'wake'),
    held: can('read', 'done'),
    'held in a terminal': LOOKED_AT,
    'shell command': can('done'),
    'conversation gone': can('done'),
    'never prompted': can('prompt', 'answer', 'attach', 'done', 'wake'),
  };
  assert.deepStrictEqual(Object.fromEntries(Object.entries(s).map(([name, x]) => [name, x.can])), expected);
  for (const [name, x] of Object.entries(s)) {
    assert.ok(x.key, name);
    assert.deepStrictEqual(await tried(run, x.key), x.can, name);
  }
});

test('a refusal says where the session is, in words that are true of it', async (t) => {
  const { process_, job, run, text } = await machine(t);
  STARTED.forEach(([origin, entrypoint], i) => process_(i + 1, origin, entrypoint));
  job(12, 'tail', { state: { template: 'exec' } });
  const why = async (...argv: string[]) => (await run(...argv)).error;
  assert.match(await why('stop', 'desktop'), /belongs to the Claude Desktop app/);
  assert.match(await why('open', 'editor'), /is open in an editor/);
  assert.match(await why('wake', 'script'), /belongs to a script or program/);
  assert.match(await why('done', 'terminal'), /is open in a terminal/);
  assert.match(await why('stop', 'cloud'), /runs in the cloud/);
  assert.match(await why('park', 'unknown'), /is not a background session/);
  assert.match(await why('wake', 'tail'), /shell command.*run it again/);
  assert.match((await run('peek', 'desktop')).where, /belongs to the Claude Desktop app/);
  assert.match(await text('ls'), /\slaptop\s+default\s+desktop\s+00000002\s+idle\s+desktop\s/);
});

test('a session that is just ending is not held by itself: it can be opened again at once', async (t) => {
  const { job, talk, runs, run } = await machine(t);
  job(1, 'just stopped');
  talk(1);
  runs(101, { kind: 'bg', entrypoint: 'cli', jobId: uuid(1).slice(0, 8), sessionId: uuid(1) });
  const s = byName(await run('ls'))['just stopped'];
  assert.deepStrictEqual([s.heldElsewhere, s.can.attach, s.can.wake], [false, true, true]);
  assert.ok(s.key);
  assert.strictEqual((await run('open', s.key)).ok, true);
});

test('inside a session, a message to that session is not on offer', async (t) => {
  const { process_, talk, d, socket, run } = await machine(t);
  process_(1, 'me', 'claude-desktop');
  talk(1);
  d.env = { ...d.env, CLAUDE_CODE_MESSAGING_SOCKET: socket, CLAUDE_PID: '101' };
  const { me } = byName(await run('ls'));
  assert.deepStrictEqual(me.can, can('read'));
  assert.ok(me.key);
  assert.match((await run('send', me.key, 'hi')).error, /is the session sending the message/);
});

test('key: host, account and conversation, unlike the short id never the same twice, and every command takes it', async (t) => {
  const { process_, job, talk, run } = await machine(t);
  process_(1, 'same name', 'cli');
  process_(2, 'same name', 'claude-desktop');
  talk(2);
  job(3, 'shop');
  talk(3);
  process_(3, 'shop', 'cli');
  const { sessions }: { sessions: Session[] } = await run('ls');
  const keys = sessions.map((s) => s.key);
  assert.deepStrictEqual([...keys].sort(), [
    `laptop/default/${uuid(1)}`,
    `laptop/default/${uuid(2)}`,
    `laptop/default/${uuid(3)}`,
    `laptop/default/${uuid(3)}+103`,
  ]);
  assert.strictEqual(
    sessions.find((s) => s.pid === 103)?.key,
    `laptop/default/${uuid(3)}+103`,
    'a second process on a conversation is told apart by its pid',
  );
  assert.strictEqual((await run('summary', 'same name')).code, 'ambiguous');
  for (const key of keys) {
    assert.ok(key);
    assert.strictEqual((await run('summary', key)).session.key, key);
  }
  assert.strictEqual((await run('summary', 'shop')).session.id, uuid(3).slice(0, 8), 'names go on working');
  assert.strictEqual((await run('stop', 'laptop/default/00000003')).code, 'not-found', 'a key is whole or it is none');
});

test('key: it says where to look, so no other host is asked, and a flag cannot contradict it', async (t) => {
  const { process_, run } = await machine(t);
  process_(1, 'one', 'cli');
  const key = `laptop/default/${uuid(1)}`;
  assert.strictEqual((await run('peek', key, '--host', 'laptop', '--account', 'default')).ok, true);
  assert.deepStrictEqual(
    [(await run('peek', key, '--host', 'hub')).code, (await run('peek', key, '--account', 'work')).code],
    ['usage', 'usage'],
  );
  assert.strictEqual((await run('peek', `hub/default/${uuid(1)}`)).code, 'unreachable');
  assert.match((await run('peek', `elsewhere/default/${uuid(1)}`)).error, /no host elsewhere/);
  assert.strictEqual(
    (await run('peek', `laptop/work/${uuid(1)}`)).code,
    'not-found',
    'the same conversation on another account is another session',
  );
});

test('elsewhere: a Remote Control link while it is connected', async (t) => {
  const { process_, job, runs, run } = await machine(t);
  process_(1, 'connected', 'claude-desktop');
  runs(101, {
    kind: 'interactive',
    entrypoint: 'claude-desktop',
    sessionId: uuid(1),
    bridgeSessionId: 'session_01one',
  });
  process_(2, 'not connected', 'claude-desktop');
  job(3, 'asleep', { state: { bridgeSessionId: 'session_01three' } });
  const s = byName(await run('ls'));
  assert.deepStrictEqual(s.connected.elsewhere, [
    { where: 'remote-control', link: 'https://claude.ai/code/session_01one' },
  ]);
  assert.deepStrictEqual([s['not connected'].elsewhere, s.asleep.elsewhere], [[], []]);
  assert.strictEqual(s.asleep.link, 'https://claude.ai/code/session_01three', 'the address it had is still told');
});

test('ls --ended: conversations no process has any more, marked as found, and only when asked for', async (t) => {
  const { base, home, slug, process_, job, talk, run, text } = await machine(t);
  process_(1, 'runs', 'claude-desktop');
  talk(1, { entrypoint: 'claude-desktop' });
  job(2, 'asleep');
  talk(2);
  talk(3, { entrypoint: 'claude-desktop', title: 'an older app session', extra: { origin: { kind: 'human' } } });
  talk(7, { entrypoint: 'claude-desktop', title: 'run by an app session' });
  talk(4, { entrypoint: 'cli', extra: { sessionKind: 'bg' }, title: 'removed from the list' });
  talk(5, { entrypoint: 'sdk-ts', root: path.join(home, '.claude-work') });
  write(path.join(slug(base), 'agent-1234.jsonl'), '{"type":"user"}\n');
  write(path.join(slug(base), `${uuid(6)}.jsonl`), '{"type":"mode","mode":"normal"}\n');
  fs.utimesSync(path.join(slug(base), `${uuid(3)}.jsonl`), new Date(NOW), new Date(NOW));
  assert.deepStrictEqual(
    (await run('ls')).sessions.map((s: Session) => s.found),
    [false, false],
  );
  const j = await run('ls', '--ended');
  const found: Session[] = j.sessions.filter((s: Session) => s.found);
  assert.deepStrictEqual(found.map((s) => [s.sessionId, s.origin, s.kind, s.name, s.account]).sort(), [
    [uuid(3), 'desktop', 'interactive', 'an older app session', 'default'],
    [uuid(4), 'background', 'background', 'removed from the list', 'default'],
    [uuid(5), 'script', 'interactive', null, 'work'],
    [uuid(7), 'unknown', 'interactive', 'run by an app session', 'default'],
  ]);
  const one = found.find((s) => s.origin === 'desktop');
  assert.ok(one);
  assert.deepStrictEqual(
    [one.id, one.running, one.activity, one.class, one.startedAt, one.elsewhere],
    [null, false, 'asleep', null, Date.parse('2026-11-30T10:00:00.000Z'), []],
  );
  assert.deepStrictEqual([one.sleep?.claim, one.sleep?.since], ['ended', '2026-11-30T10:05:00.000Z']);
  assert.strictEqual(j.unfinished, 1, 'an ended one is not work that was left');
  assert.ok(one.key);
  assert.match((await run('send', one.key, 'hi')).error, /has ended/);
  const removed = found.find((s) => s.origin === 'background');
  assert.ok(removed?.key);
  assert.match((await run('done', removed.key)).error, /has ended/);
  assert.ok(one.sessionId);
  assert.strictEqual(
    (await run('summary', one.sessionId)).lastMessage.text,
    'The till is mended.',
    'the whole id finds it too',
  );
  assert.strictEqual(
    (await run('summary', 'an older app session')).code,
    'not-found',
    'a name is looked for only among the sessions there are',
  );
  assert.match(
    await text('ls', '--ended', '--origin', 'desktop'),
    /an older app session\s+00000003\s+ended 9h ago\s+desktop/,
  );
  for (const s of found.filter((x) => x.account === 'default')) {
    assert.deepStrictEqual(s.can, can('read', 'take'));
    assert.ok(s.key);
    assert.deepStrictEqual(await tried(run, s.key), s.can, s.origin);
  }
});

test('ls --origin keeps one kind', async (t) => {
  const { process_, job, run } = await machine(t);
  process_(1, 'app', 'claude-desktop');
  process_(2, 'term', 'cli');
  job(3, 'bg');
  const j = await run('ls', '--origin', 'desktop');
  assert.deepStrictEqual([j.sessions.map((s: Session) => s.name), j.unfinished], [['app'], 0]);
  assert.strictEqual((await run('ls', '--origin', 'fridge')).code, 'usage');
});

test('rest and since: why nothing runs, in words that are true of every kind, and unknown where nothing says it', async (t) => {
  const { base, slug, process_, job, talk, runs, run, text } = await machine(t);
  process_(1, 'left open', 'claude-desktop');
  const since = NOW - 5 * 3600000;
  runs(101, {
    kind: 'interactive',
    entrypoint: 'claude-desktop',
    hostSessionId: 'local_x',
    sessionId: uuid(1),
    statusUpdatedAt: since,
  });
  job(2, 'finished');
  job(3, 'asks', { state: { state: 'blocked', needs: 'which colour?' } });
  job(4, 'failed', { state: { state: 'failed' } });
  job(10, 'waited', { state: { state: 'blocked' } });
  job(11, 'began just now', { state: { state: 'working' } });
  job(12, 'cut off', { state: { state: 'working' } });
  job(13, 'over at once', { state: { state: 'done' } });
  const at = (ago: number) => new Date(NOW - ago * 1000).toISOString();
  write(
    path.join(base, 'daemon.log'),
    [
      '[2026-11-30T12:00:00.000Z] [bg] bg retire 00000002: settled, idle 1h',
      `[${at(60)}] [bg] bg spawned 0000000c (shell)`,
      `[${at(3)}] [bg] bg spawned 0000000b (shell)`,
      `[${at(3)}] [bg] bg spawned 0000000d (shell)`,
      '',
    ].join('\n'),
  );
  const said = (n: number, role: string, content: unknown) =>
    fs.appendFileSync(
      path.join(slug(base), `${uuid(n)}.jsonl`),
      `${JSON.stringify({ type: role, entrypoint: 'cli', timestamp: '2026-11-30T11:00:00.000Z', message: { role, content } })}\n`,
    );
  for (const n of [5, 6, 7, 8, 9]) talk(n, { title: `ended ${n}` });
  said(6, 'assistant', [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }]);
  said(7, 'assistant', [{ type: 'tool_use', id: 't', name: 'AskUserQuestion', input: {} }]);
  said(8, 'user', [{ type: 'text', text: '[Request interrupted by user for tool use]' }]);
  said(9, 'user', 'one more thing');
  const s = byName(await run('ls', '--ended'));
  assert.deepStrictEqual([s['left open'].rest, s['left open'].since], [null, new Date(since).toISOString()]);
  assert.deepStrictEqual(s.finished.rest, { state: 'asleep', why: 'finished', since: '2026-11-30T12:00:00.000Z' });
  assert.deepStrictEqual([s.asks.rest?.why, s.waited.rest?.why, s.failed.rest?.why], ['asked', 'idle', 'failed']);
  // Its process is not listed in the first moments, and that is no reason to call it cut off.
  assert.deepStrictEqual([s['began just now'].running, s['began just now'].rest], [true, null]);
  assert.strictEqual(s['over at once'].running, false);
  assert.deepStrictEqual([s['cut off'].running, s['cut off'].rest?.why], [false, 'interrupted']);
  assert.deepStrictEqual(
    [5, 6, 7, 8, 9].map((n) => s[`ended ${n}`].rest).map((r) => [r?.state, r?.why]),
    [
      ['ended', 'unknown'],
      ['ended', 'interrupted'],
      ['ended', 'asked'],
      ['ended', 'stopped'],
      ['ended', 'interrupted'],
    ],
  );
  const shown = await text('ls', '--ended');
  assert.match(shown, /left open\s+00000001\s+idle 5h\s+desktop/);
  assert.match(shown, /ended 6\s+00000006\s+ended 9h ago, in the middle of a turn/);
  assert.match(shown, /ended 5\s+00000005\s+ended 9h ago\s+terminal/);
});

test('rest: a session that ran shortly before the machine restarted was ended by that', async (t) => {
  const { d, process_, talk, run, text } = await machine(t);
  const day = 24 * 3600000;
  let now = NOW - day;
  d.now = () => now;
  d.uptime = () => 3 * 24 * 3600;
  process_(1, 'was open', 'claude-desktop');
  talk(1, { entrypoint: 'claude-desktop', extra: { origin: { kind: 'human' } } });
  talk(2, { title: 'had ended before' });
  await run('snapshot');
  d.isLive = () => false;
  now = NOW;
  d.uptime = () => 3600;
  await run('snapshot');
  await run('boot');
  await run('snapshot');
  const { sessions }: { sessions: Session[] } = await run('ls', '--ended');
  const rest = (n: number) => sessions.find((s) => s.sessionId === uuid(n))?.rest;
  assert.deepStrictEqual(rest(1), { state: 'ended', why: 'restart', since: '2026-11-30T19:00:00.000Z' });
  assert.strictEqual(rest(2)?.why, 'unknown');
  assert.match(await text('ls', '--ended'), /00000001\s+ended 1h ago, by a restart/);
});

test('key: it stays when a session sleeps and wakes, also after a /clear, and tells of the one before', async (t) => {
  const { job, talk, runs, run, d } = await machine(t);
  const cleared = { state: { sessionId: uuid(1), resumeSessionId: uuid(2) } };
  job(1, 'cleared', cleared);
  talk(1);
  talk(2);
  const id = uuid(1).slice(0, 8);
  const asleep = byName(await run('ls')).cleared;
  assert.deepStrictEqual(
    [asleep.key, asleep.formerKey, asleep.id],
    [`laptop/default/${uuid(2)}`, `laptop/default/${uuid(1)}`, id],
    'the list of Claude Code names the conversation it began with',
  );
  const { exec } = d;
  assert.ok(exec);
  d.exec = (bin, args, opts) => {
    const r = exec(bin, args, opts);
    if (args[0] === 'respawn') runs(900, { kind: 'bg', jobId: id, sessionId: uuid(2) });
    return r;
  };
  assert.ok(asleep.key);
  const woken = await run('wake', asleep.key);
  assert.deepStrictEqual([woken.sameSession, woken.session.key], [true, asleep.key]);
  assert.match((await run('summary', asleep.key)).transcript, new RegExp(`${uuid(2)}\\.jsonl$`));
});

test('take: a session of the app that ended goes on in the background, under its name and key, and nothing else does', async (t) => {
  const { home, cwd, base, process_, job, talk, run, text, calls, listed, holds } = await machine(t);
  trust(path.join(home, '.claude.json'), [cwd]);
  const app = { entrypoint: 'claude-desktop', extra: { origin: { kind: 'human' } } };
  talk(1, { ...app, title: 'from the app' });
  talk(2, { ...app, title: 'opened just now' });
  process_(3, 'still open', 'claude-desktop');
  talk(3, app);
  job(4, 'in the background');
  talk(4);
  assert.match(await text('ls', '--ended'), /agents take <name> goes on/);
  assert.match((await run('take', 'still open')).error, /belongs to the Claude Desktop app.*end it where it is open/);
  assert.match((await run('take', 'in the background')).error, /is a background session already/);
  assert.strictEqual((await run('take', 'nobody')).code, 'not-found');

  const key = `laptop/default/${uuid(1)}`;
  const r = await run('take', 'from the app');
  assert.strictEqual(r.ok, true, r.error);
  assert.deepStrictEqual(
    [r.was, r.session.key, r.session.origin, r.session.running, r.session.found],
    ['desktop', key, 'background', true, false],
  );
  assert.strictEqual(byName(await run('ls')).taken.key, key);

  holds.add(uuid(2));
  const before = listed.length;
  const refused = await run('take', 'opened just now');
  assert.deepStrictEqual([refused.code, /open in another process/.test(refused.error)], ['refused', true]);
  assert.deepStrictEqual(
    calls.filter((c) => c.args[0] === 'rm' || c.args[0] === 'stop').map((c) => c.args.join(' ')),
    [`stop ${uuid(15).slice(0, 8)}`, `rm ${uuid(15).slice(0, 8)}`],
    'the empty copy, and only that, is taken away again',
  );
  assert.strictEqual(listed.length, before + 1);
  assert.ok(fs.existsSync(path.join(base, 'jobs', uuid(1).slice(0, 8))));
});

test('take: not where nobody trusted the folder, and not without the folder', async (t) => {
  const { home, cwd, talk, run, calls } = await machine(t);
  write(path.join(home, '.claude.json'), { projects: {} });
  talk(1, { title: 'untrusted' });
  assert.strictEqual((await run('take', 'untrusted')).code, 'untrusted');
  fs.rmSync(cwd, { recursive: true });
  assert.match((await run('take', uuid(1))).error, /folder of untrusted is gone/);
  assert.deepStrictEqual(
    calls.filter((c) => c.args[0] !== 'agents'),
    [],
  );
});

test('take: a session that does not say which conversation it has is named, and not taken for a copy', async (t) => {
  const { home, cwd, base, talk, run, d, calls, runs } = await machine(t);
  trust(path.join(home, '.claude.json'), [cwd]);
  talk(1, { entrypoint: 'claude-desktop', extra: { origin: { kind: 'human' } }, title: 'from the app' });
  const inner = d.exec;
  assert.ok(inner);
  let time = NOW;
  d.now = () => (time += 1000);
  d.sleep = () => {};
  d.exec = (bin, args, opts) => {
    if (args[0] !== '--resume') return inner(bin, args, opts);
    // A slow machine: the process is there, and has not written down what it goes on with.
    write(path.join(base, 'jobs/abcd1234/state.json'), { state: 'working' });
    runs(1200, { kind: 'bg', entrypoint: 'cli', jobId: 'abcd1234' });
    return { code: 0, stdout: 'backgrounded · abcd1234 · from the app\n', stderr: '' };
  };
  const r = await run('take', 'from the app');
  assert.strictEqual(r.code, 'failed');
  assert.match(r.error, /abcd1234.*has not said yet/);
  assert.doesNotMatch(r.error, /open in another process/);
  assert.deepStrictEqual(
    calls.filter((c) => c.args[0] === 'rm' || c.args[0] === 'stop'),
    [],
    'it may well be the conversation itself',
  );
});

test('a session whose conversation is open elsewhere is not to be woken for a message, and that is what send says', async (t) => {
  const { process_, job, talk, run } = await machine(t);
  job(1, 'held');
  process_(1, 'in a terminal', 'cli');
  talk(1);
  const { key } = byName(await run('ls')).held;
  assert.ok(key);
  for (const more of [[], ['--wake']]) {
    const r = await run('send', key, 'hello', ...more);
    assert.strictEqual(r.code, 'refused');
    assert.match(r.error, /has its conversation open in another process/);
    assert.doesNotMatch(r.error, /wake/);
  }
});

test('take: what is opened just before is left alone, and so is a session that was there already', async (t) => {
  const { home, cwd, talk, job, run, d, calls, runs, base } = await machine(t);
  trust(path.join(home, '.claude.json'), [cwd]);
  const app = { entrypoint: 'claude-desktop', extra: { origin: { kind: 'human' } } };
  talk(1, { ...app, title: 'opened again' });
  talk(2, { ...app, title: 'mixed up' });
  job(3, 'there before', { running: true });
  const inner = d.exec;
  assert.ok(inner);
  const resumed: string[] = [];
  const there = uuid(3).slice(0, 8);
  d.exec = (bin, args, opts) => {
    // The app opens it after it was looked up.
    if (args[0] === 'auth') runs(700, { kind: 'interactive', entrypoint: 'claude-desktop', sessionId: uuid(1) });
    if (args[0] !== '--resume') return inner(bin, args, opts);
    resumed.push(args[1]);
    return { code: 0, stdout: `backgrounded · ${there} · there before\n`, stderr: '' };
  };
  assert.match((await run('take', 'opened again')).error, /open in another process/);
  assert.deepStrictEqual(resumed, []);
  assert.strictEqual((await run('take', 'mixed up')).code, 'refused');
  assert.deepStrictEqual(resumed, [uuid(2)]);
  assert.ok(!calls.some((c) => c.args[0] === 'rm' || c.args[0] === 'stop'));
  assert.ok(fs.existsSync(path.join(base, 'jobs', there)));
});
