/** What is known of Codex: how its conversations, turns and questions become ours. The real one is in ci/real-codex.ts. */

import test, { type TestContext } from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { askId, askOf, answerable, answerTo } from '../src/harness/codex/asks.ts';
import { connect } from '../src/harness/codex/client.ts';
import { foundOf, openThreads, type Seen } from '../src/harness/codex/threads.ts';
import { trusted, trustIn } from '../src/harness/codex/trust.ts';
import { createTurns } from '../src/harness/codex/turns.ts';
import { frame, overProgram, overSocket, reader } from '../src/harness/codex/wire.ts';
import type { Mark, Root, Turn } from '../src/harness/types.ts';
import { context } from '../src/host/context.ts';
import { refOf, shortRef } from '../src/host/find.ts';
import type { Exec } from '../src/util/programs.ts';
import { cli, dirs, fakeExec, hostDeps, tmpHome, WINDOWS, write } from './helpers.ts';

const ID = '01a2c579-1fca-77b3-ae58-91d2a5ff8cb0';
const root: Root = { harness: 'codex', account: 'codex', dir: '/home/sam/.codex', usual: true };

test('a frame that was cut anywhere is read whole, and one in parts is one text', () => {
  const texts: string[] = [];
  const read = reader((kind, body) => texts.push(`${kind}:${body.toString('utf8').length}`));
  // What a server sends is not masked.
  const plain = (first: number, body: Buffer) => {
    const head =
      body.length < 126
        ? Buffer.from([first, body.length])
        : Buffer.from([first, 126, body.length >> 8, body.length & 255]);
    return Buffer.concat([head, body]);
  };
  const all = Buffer.concat([
    plain(0x81, Buffer.from('short')),
    plain(0x01, Buffer.from('a'.repeat(300))),
    plain(0x89, Buffer.from('ping')),
    plain(0x80, Buffer.from('b'.repeat(100))),
  ]);
  for (const byte of all) read(Buffer.from([byte]));
  assert.deepStrictEqual(texts, ['1:5', '9:4', '1:400']);
});

test('what is sent is masked, whatever its length', () => {
  for (const size of [5, 300, 70000]) {
    const sent = frame(1, Buffer.alloc(size, 'x'));
    const start = size < 126 ? 2 : size < 65536 ? 4 : 10;
    assert.strictEqual(sent.length, start + 4 + size);
    assert.ok(sent.readUInt8(1) & 0x80);
    const mask = sent.subarray(start, start + 4);
    assert.strictEqual(sent.readUInt8(start + 4) ^ mask.readUInt8(0), 'x'.charCodeAt(0));
  }
});

/** A server on a socket that answers what `reply` gives for a request. */
async function server(t: TestContext, reply: (asked: { method: string }, say: (o: object) => void) => object | null) {
  const file = path.join(tmpHome(t), 'c.sock');
  const s = http.createServer();
  s.on('upgrade', (_req, stream) => {
    stream.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    const say = (o: object) => {
      const body = Buffer.from(JSON.stringify(o));
      stream.write(Buffer.concat([Buffer.from([0x81, 126, body.length >> 8, body.length & 255]), body]));
    };
    let rest = Buffer.alloc(0);
    stream.on('error', () => {});
    stream.on('data', (d: Buffer) => {
      rest = Buffer.concat([rest, d]);
      while (rest.length >= 2) {
        const long = (rest.readUInt8(1) & 0x7f) === 126;
        const size = long ? rest.readUInt16BE(2) : rest.readUInt8(1) & 0x7f;
        const start = long ? 8 : 6;
        if (rest.length < start || rest.length < start + size) return;
        const mask = rest.subarray(start - 4, start);
        const body = rest.subarray(start, start + size).map((b, i) => b ^ (mask[i & 3] ?? 0));
        const kind = rest.readUInt8(0) & 15;
        rest = rest.subarray(start + size);
        if (kind !== 1) continue;
        const asked = JSON.parse(Buffer.from(body).toString('utf8'));
        if (asked.id === undefined) continue;
        const result = reply(asked, say);
        if (result) say({ id: asked.id, ...result });
      }
    });
  });
  await new Promise<void>((r) => s.listen(file, r));
  t.after(() => {
    s.closeAllConnections();
    s.close();
  });
  return file;
}

test(
  'a question is open until somebody answers it, here or elsewhere',
  { skip: WINDOWS && 'no such sockets' },
  async (t) => {
    const file = await server(t, ({ method }, say) => {
      if (method === 'join') {
        say({ id: 7, method: 'item/fileChange/requestApproval', params: { threadId: ID, itemId: 'one' } });
        say({ id: 8, method: 'item/fileChange/requestApproval', params: { threadId: ID, itemId: 'two' } });
        say({ method: 'serverRequest/resolved', params: { threadId: ID, requestId: 7 } });
      }
      return method === 'fails' ? { error: { code: 1, message: 'no such thing' } } : { result: { method } };
    });
    const client = await connect((ear) => overSocket(file, ear));
    assert.deepStrictEqual(await client.ask('join'), { method: 'join' });
    assert.deepStrictEqual(client.pending(ID).map(askId), ['two']);
    await assert.rejects(client.ask('fails'), /Codex: no such thing/);
    client.close();
    await assert.rejects(client.ask('late'), /closed/);
    await assert.rejects(connect((ear) => overSocket(`${file}-none`, ear)));
  },
);

const asks = (method: string, params: object) => ({
  request: 0,
  method,
  params: { threadId: ID, itemId: 'call-1', ...params },
});

test('permissions and questions, their choices, and the answers Codex takes', () => {
  const command = asks('item/commandExecution/requestApproval', {
    command: 'rm -r x',
    reason: 'to clean up',
    availableDecisions: ['accept', { acceptWithExecpolicyAmendment: {} }, 'cancel'],
  });
  assert.deepStrictEqual(askOf(command), {
    id: 'call-1',
    kind: 'permission',
    text: 'run rm -r x (to clean up)',
    choices: ['accept', 'cancel'],
  });
  assert.deepStrictEqual(answerTo(command, ['accept']), { decision: 'accept' });
  for (const wrong of [[], ['yes'], ['accept', 'accept']])
    assert.throws(() => answerTo(command, wrong), /one of accept, cancel/);

  const rights = asks('item/permissions/requestApproval', { reason: 'the net', permissions: { network: true } });
  assert.deepStrictEqual(answerTo(rights, ['accept']), { permissions: { network: true }, scope: 'turn' });
  assert.deepStrictEqual(answerTo(rights, ['decline']), { permissions: {} });

  const colour = { id: 'c', question: 'Which colour?', options: [{ label: 'red' }, { label: 'blue' }] };
  const one = asks('item/tool/requestUserInput', { questions: [colour] });
  assert.deepStrictEqual([askOf(one).text, askOf(one).choices], ['Which colour?', ['red', 'blue']]);
  assert.deepStrictEqual(answerTo(one, ['green, please']), { answers: { c: { answers: ['green, please'] } } });
  const two = asks('item/tool/requestUserInput', {
    questions: [colour, { id: 'n', question: 'How many?', options: null }],
  });
  assert.throws(() => answerTo(two, ['red']), /2 questions/);
  assert.deepStrictEqual(answerTo(two, ['red', '3']), { answers: { c: { answers: ['red'] }, n: { answers: ['3'] } } });

  const secret = asks('item/tool/requestUserInput', { questions: [{ ...colour, isSecret: true }] });
  const form = asks('mcpServer/elicitation/request', { message: 'Sign in there' });
  assert.deepStrictEqual([one, two, command, secret, form].map(answerable), [true, true, true, false, false]);
});

test('turns: each message from outside starts one, also one that joined a turn under way', () => {
  const turns: Turn[] = [];
  const t = createTurns({ tools: true }, (turn) => turns.push(turn));
  const user = (text: string) => ({
    type: 'userMessage',
    content: [{ type: 'text', text }, { type: 'image' }],
    startedAtMs: 1000,
  });
  t.add({
    status: 'completed',
    startedAt: 1,
    items: [
      user('hello'),
      { type: 'reasoning', summary: ['hidden'] },
      { type: 'commandExecution', command: 'ls', status: 'failed', aggregatedOutput: 'no' },
      user('and this'),
      { type: 'agentMessage', text: 'done' },
    ],
  });
  t.add({ status: 'completed', items: [{ type: 'functionCallOutput', kind: 'delegation', output: 'from another' }] });
  t.add({
    status: 'interrupted',
    items: [
      { type: 'functionCallOutput', kind: 'automation', output: 'by the clock' },
      { type: 'fileChange', status: 'inProgress', changes: [{ path: 'a.ts' }] },
    ],
  });
  const end = t.end();
  assert.deepStrictEqual(
    turns.map((x) => [x.turn, x.from, x.prompt, x.items.map((i) => i.type).join()]),
    [
      [1, 'user', 'hello\n[image]', 'tool,result'],
      [2, 'user', 'and this\n[image]', 'text'],
      [3, 'peer', 'from another', ''],
      [4, 'notification', 'by the clock', 'tool'],
    ],
  );
  assert.deepStrictEqual(end, { turns: 4, openCall: { tool: 'edit', input: 'a.ts' } });
});

const thread = (over: object = {}) => ({
  id: ID,
  name: 'shop',
  preview: 'the first words of the person',
  cwd: '/code/shop',
  source: 'vscode',
  createdAt: 1_790_000_000,
  updatedAt: 1_790_000_100,
  status: { type: 'notLoaded' },
  ...over,
});
const seen = (over: Partial<Seen> = {}): Seen => ({
  place: 'nowhere',
  listed: true,
  lastTurn: 'completed',
  ask: null,
  answers: false,
  mark: null,
  ...over,
});

test('a conversation in the shared server, asleep, and open in another program', () => {
  const can = (f: ReturnType<typeof foundOf>) =>
    Object.entries(f.can)
      .flatMap(([k, v]) => (v ? [k] : []))
      .join(' ');
  const asleep = foundOf(root, thread(), seen());
  assert.deepStrictEqual(
    [asleep.origin, asleep.running, asleep.rest?.why, asleep.id, can(asleep)],
    ['background', false, 'idle', null, 'read prompt answer attach done wake'],
  );
  const works = foundOf(root, thread({ status: { type: 'active', activeFlags: [] } }), seen({ place: 'server' }));
  assert.deepStrictEqual(
    [works.status, works.rest, can(works), works.direct],
    ['busy', null, 'read message prompt answer attach stop done interrupt', ['prompt', 'answer']],
  );
  const asks = foundOf(
    root,
    thread({ status: { type: 'active', activeFlags: ['waitingOnApproval'] } }),
    seen({ place: 'server' }),
  );
  assert.deepStrictEqual([asks.status, asks.waitingFor], ['waiting', 'permission prompt']);
  const held = foundOf(root, thread({ source: 'exec' }), seen({ place: 'elsewhere' }));
  assert.deepStrictEqual([held.origin, held.status, can(held), held.direct], ['script', 'busy', 'read', []]);
  assert.strictEqual(foundOf(root, thread(), seen({ lastTurn: 'interrupted' })).rest?.why, 'interrupted');
  const unnamed = JSON.stringify(foundOf(root, thread({ name: null }), seen()));
  assert.ok(!unnamed.includes('the first words'), 'what was said is no name');
});

test('a mark holds until something is said again', () => {
  const at = (s: number) => new Date((1_790_000_100 + s) * 1000).toISOString();
  const mark = (s: number): Mark => ({
    mark: 'done',
    at: at(s),
    handoff: null,
    note: null,
    wokenAt: null,
    auto: false,
  });
  assert.strictEqual(foundOf(root, thread(), seen({ mark: mark(0) })).class, 'done');
  assert.strictEqual(foundOf(root, thread(), seen({ mark: mark(-60) })).class, null);
});

test('trust is read from its config file, for the checkout a folder is in, and is a yes only when somebody said so', (t) => {
  const levels = trustIn(
    [
      'model = "x"',
      '[projects."/a \\"b\\""] # why',
      'trust_level = "trusted"',
      "[projects.'/c']",
      'trust_level = "untrusted"',
      '[other]',
      'trust_level = "trusted"',
    ].join('\n'),
  );
  assert.deepStrictEqual(
    [...levels],
    [
      ['/a "b"', 'trusted'],
      ['/c', 'untrusted'],
    ],
  );

  const home = tmpHome(t);
  dirs(home, ['code/shop*', 'code/shop/deep', 'code/no*', 'code/new*', 'code/tree']);
  const at = (p: string) => path.join(home, 'code', p);
  write(path.join(at('tree'), '.git'), `gitdir: ${at('shop')}/.git/worktrees/tree\n`);
  const codex = { ...root, dir: path.join(home, '.codex') };
  assert.strictEqual(trusted(codex, at('shop')), false, 'without a config nobody was asked');
  const says = (dir: string, level: string) => `[projects.'${at(dir)}']\ntrust_level = "${level}"\n`;
  write(path.join(codex.dir, 'config.toml'), says('shop', 'trusted') + says('no', 'untrusted'));
  assert.deepStrictEqual(
    ['shop', 'shop/deep', 'tree', 'no', 'new'].map((d) => trusted(codex, at(d))),
    [true, true, true, null, false],
  );
});

test('two ids of the same minute begin alike, so the end of one names it', () => {
  assert.deepStrictEqual(
    [refOf({ id: null, sessionId: ID }), shortRef({ id: null, sessionId: ID })],
    ['91d2a5ff8cb0', '91d2a5ff8cb0'],
  );
  const other = crypto.randomUUID();
  assert.deepStrictEqual(
    [refOf({ id: null, sessionId: other }), shortRef({ id: null, sessionId: other })],
    [other, other.slice(0, 8)],
  );
  assert.strictEqual(refOf({ id: 'aaaa0001', sessionId: other }), 'aaaa0001');
});

/** A machine with an account of Claude Code and one of Codex. */
function both(t: TestContext, codex: { code: number; stdout: string; missing?: boolean }) {
  const home = tmpHome(t);
  dirs(home, ['.claude', '.codex', 'code/shop*']);
  const agents = [
    { id: 'aaaa0001', kind: 'background', cwd: home, sessionId: 'aaaa0001-full', name: 'till', state: 'done' },
  ];
  const claude = fakeExec({ home, agents: { [path.join(home, '.claude')]: agents } });
  const calls: string[] = [];
  const exec: Exec = (bin, args, opts) => {
    if (bin !== 'codex') return claude.exec(bin, args, opts);
    calls.push(args.join(' '));
    return { stderr: '', ...codex };
  };
  const config = { accounts: [{ name: 'codex', harness: 'codex' }] };
  const deps = hostDeps(home, { exec, env: { AGENTS_CODEX_BIN: 'codex' }, config });
  const run = async (...argv: string[]) => {
    const r = await cli([...argv, '--json'], { here: 'laptop', hostDeps: deps, cwd: path.join(home, 'code/shop') });
    return r.error ? { ok: false, code: r.error.code, error: r.error.message } : JSON.parse(r.stdout);
  };
  return { home, run, calls };
}

test('Codex is asked nothing where the config names no account of it', async (t) => {
  const home = tmpHome(t);
  dirs(home, ['.claude', '.codex']);
  const { exec, calls } = fakeExec({ home });
  const r = await cli(['ls', '--json'], { here: 'laptop', hostDeps: hostDeps(home, { exec }) });
  assert.deepStrictEqual(JSON.parse(r.stdout).hosts[0].roots.length, 1);
  assert.ok(calls.every((c) => c.bin === 'claude'));
});

test(
  'one harness that is missing or too old takes nothing from the other',
  { skip: WINDOWS && 'Codex is refused there' },
  async (t) => {
    for (const [codex, says] of [
      [{ code: 1, stdout: '', missing: true }, /Codex is not installed/],
      [{ code: 0, stdout: 'codex-cli 0.99.0' }, /Codex 0\.99\.0 is too old/],
    ] as const) {
      const { run } = both(t, codex);
      const j = await run('ls');
      assert.deepStrictEqual(
        j.sessions.map((s: { name: string }) => s.name),
        ['till'],
      );
      assert.match(j.hosts[0].errors[0].error, says);
      assert.strictEqual((await run('new', '--account', 'codex', 'hi')).ok, false);
    }
  },
);

test(
  'a list looks for no server when there is nothing of Codex to look up',
  { skip: WINDOWS && 'Codex is refused there' },
  async (t) => {
    const { home, run, calls } = both(t, { code: 0, stdout: 'codex-cli 0.180.0' });
    assert.deepStrictEqual((await run('ls')).hosts[0].errors, []);
    assert.deepStrictEqual(calls, ['--version']);
    assert.deepStrictEqual(fs.readdirSync(path.join(home, '.codex')), []);
  },
);

test(
  'a lock file that a killed program left behind holds no session',
  { skip: WINDOWS && 'Codex is refused there' },
  (t) => {
    const home = tmpHome(t);
    const dir = path.join(home, '.codex', 'thread-writer-locks');
    const other = ID.replace(/.$/, '1');
    for (const id of [ID, other]) write(path.join(dir, `${id}.lock`), '');
    const at = { ...root, dir: path.join(home, '.codex') };
    const onMac = (r: { code: number; stdout: string; missing?: boolean }) =>
      openThreads({ ...context(hostDeps(home)), platform: 'darwin', exec: () => ({ stderr: '', ...r }) }, at);
    assert.deepStrictEqual([...onMac({ code: 1, stdout: `p7\nf12\nn/private${dir}/${other}.lock\n` })], [other]);
    assert.deepStrictEqual([...onMac({ code: 1, stdout: '' })], []);
    assert.strictEqual(
      onMac({ code: 1, stdout: '', missing: true }).size,
      2,
      'when nothing can tell, it is taken for open',
    );
  },
);

test('a server of our own that does not end with its stdin is ended, so no command hangs on it', async (t) => {
  const pidFile = path.join(tmpHome(t), 'pid');
  const script = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 30000)`;
  const wire = overProgram(process.execPath, ['-e', script], process.env, { heard: () => {}, lost: () => {} });
  const until = async (is: () => boolean) => {
    for (let n = 0; n < 100 && !is(); n++) await new Promise((r) => setTimeout(r, 100));
    return is();
  };
  assert.ok(await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== ''));
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.ok(Number.isInteger(pid) && pid > 1);
  wire.close();
  const isGone = () => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  };
  assert.ok(await until(isGone));
});
