/** The link over a road that is slow, far away, silent or broken, and with strangers at the gate. */

import test, { type TestContext } from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import zlib from 'node:zlib';
import { callBody, RIGHTS, timeFor } from '../src/gate/calls.ts';
import { openRequest, signAnswer, signRequest } from '../src/gate/envelope.ts';
import { createGate, type From } from '../src/gate/gate.ts';
import { loadKey } from '../src/gate/keys.ts';
import { firstLine, writeLine } from '../src/gate/lines.ts';
import { savePeer, removePeer } from '../src/gate/peers.ts';
import { createJoiner, piecesOf } from '../src/gate/pieces.ts';
import { tokenFile, workerSocket } from '../src/gate/worker.ts';
import { createClient } from '../src/link/client.ts';
import { startWorker } from '../src/link/worker.ts';
import { fakeExec, hostDeps, row, tmpHome, write } from './helpers.ts';
import { machine as withCommands, network } from './network.ts';
import { saveMachine } from '../src/link/machines.ts';
import { answers } from '../src/host/protocol.ts';
import { watch } from '../src/output/watch.ts';
import { pretendRoad } from './road.ts';

const FREE_RELAY = { delay: 60, perSecond: 45000 }; // as it was measured
const HERE: From = { address: 'here', key: null };

/** A machine with many sessions, one with a long talk, and another that is paired with it. */
async function machine(t: TestContext, { talk = 'x', sessions = 1 } = {}) {
  const home = tmpHome(t);
  const base = path.join(home, '.claude');
  const listed = Array.from({ length: sessions }, (_, i) => ({
    id: `aaaa${String(i).padStart(4, '0')}`,
    kind: 'background',
    cwd: `/code/shop-${i}`,
    sessionId: crypto.randomUUID(),
    name: `task ${i}`,
    state: 'done',
    startedAt: 1796025600000 + i,
  }));
  write(
    path.join(base, 'projects/-code-shop', `${listed[0].sessionId}.jsonl`),
    `${JSON.stringify({ type: 'user', timestamp: '2026-11-30T19:00:00.000Z', message: { role: 'user', content: talk } })}\n`,
  );
  const deps = hostDeps(home, { exec: fakeExec({ home, agents: { [base]: listed } }).exec });
  const worker = await startWorker(path.join(home, 'worker'), { deps, every: 50 });
  t.after(() => {
    worker.close();
  });
  const folder = path.join(home, 'gate');
  const gate = createGate({ folder, worker: path.join(home, 'worker'), alive: 50 });
  const own = loadKey(path.join(home, 'laptop'));
  const peer = { key: own.id, name: 'laptop', rights: RIGHTS, accounts: null, added: Date.now() };
  savePeer(folder, peer);
  const roadTo = (how?: Parameters<typeof pretendRoad>[1], from = HERE) =>
    pretendRoad((stream) => void gate.serve(stream, from), how);
  return { home, folder, gate, own, peer, listed, roadTo };
}

/** Wait until the first piece of a long answer is there. */
async function some(road: ReturnType<typeof pretendRoad>): Promise<void> {
  while (road.bytes() < 10000) await wait(20);
}

test('a list of the free relay is there in seconds, and no more than it has to be', async (t) => {
  const { gate, own, roadTo } = await machine(t, { sessions: 150 });
  const road = roadTo(FREE_RELAY);
  const began = Date.now();
  const list = await createClient(own).call({ key: gate.id, open: road.open }, 'list', {});
  assert.ok(list.ok, JSON.stringify(list));
  assert.strictEqual(list.result.sessions.length, 150);
  assert.ok(JSON.stringify(list.result).length > 100000);
  assert.ok(road.bytes() < 30000, `${road.bytes()} bytes`);
  assert.ok(Date.now() - began < 5000);
});

test('a long answer may take longer than the silence that a client bears, because it comes in pieces', async (t) => {
  const talk = crypto.randomBytes(80000).toString('hex');
  const { gate, own, roadTo } = await machine(t, { talk });
  const client = createClient(own, { silent: 1200 });
  const began = Date.now();
  const answer = await client.call({ key: gate.id, open: roadTo(FREE_RELAY).open }, 'read', {
    query: 'task 0',
    turns: '1',
  });
  assert.ok(Date.now() - began > 1400, 'it was slow');
  assert.strictEqual(answer.ok && answer.result.turns[0].prompt, talk);
});

test('a road that goes silent is given up, one that breaks says so, and a new one works at once', async (t) => {
  const { gate, own, roadTo } = await machine(t, { talk: crypto.randomBytes(60000).toString('hex') });
  const client = createClient(own, { silent: 1000 });
  const silent = roadTo();
  const watching = client.watch({ key: gate.id, open: silent.open }, {});
  assert.ok((await watching.next()).value?.ok);
  await wait(1500); // the signs of life keep it open while nothing changes
  silent.freeze();
  const { value } = await watching.next();
  assert.deepStrictEqual(value, { ok: false, error: 'it has gone silent', code: 'unreachable' });

  const broken = roadTo(FREE_RELAY);
  const half = createClient(own).call({ key: gate.id, open: broken.open }, 'read', { query: 'task 0', turns: '1' });
  await some(broken);
  broken.cut();
  const lost = await half;
  assert.deepStrictEqual([lost.ok, !lost.ok && lost.code], [false, 'unreachable']);
  assert.ok((await client.call({ key: gate.id, open: roadTo().open }, 'list', {})).ok);
});

test('whoever is taken off the list in the middle of a long answer does not get the rest', async (t) => {
  const { gate, own, folder, roadTo } = await machine(t, { talk: crypto.randomBytes(100000).toString('hex') });
  const road = roadTo(FREE_RELAY);
  const answer = createClient(own).call({ key: gate.id, open: road.open }, 'read', { query: 'task 0', turns: '1' });
  await some(road);
  removePeer(folder, own.id);
  const said = await answer;
  assert.match(said.ok ? 'all of it' : said.error, /broke off|has changed what this one may ask for|hung up/);
  assert.ok(road.bytes() < 100000, `${road.bytes()} bytes`);
});

test('pieces: whole or not at all, and never larger than allowed', () => {
  const body = JSON.stringify({ ok: true, result: crypto.randomBytes(30000).toString('hex') });
  const pieces = piecesOf(body);
  const put = (all: readonly string[], max = 1e6) => {
    const join = createJoiner(max);
    return all.map((p) => join(JSON.parse(p), p)).at(-1);
  };
  assert.ok(pieces.length > 2);
  assert.strictEqual(put(pieces), body);
  assert.strictEqual(put(['{"ok":true}']), '{"ok":true}');
  assert.throws(() => put([pieces[0], pieces[2]]), /missing/);
  assert.throws(() => put([pieces[0], pieces[0]]), /missing/);
  assert.throws(() => put([pieces[0], '{"ok":true}']), /broke off/);
  assert.throws(() => put(pieces, 20000), /more than 20000 bytes/);
  const bomb = zlib.deflateRawSync(Buffer.alloc(5e7)).toString('base64');
  assert.throws(() => put([JSON.stringify({ piece: bomb, left: 0 })]), /larger than|buffer/i);
});

test('an answer that would fill the memory of the one who asked is not taken', async (t) => {
  const { home, own } = await machine(t);
  const bad = loadKey(path.join(home, 'bad'));
  const road = pretendRoad(async (stream) => {
    const request = openRequest((await firstLine(stream, 1e6, 1000)) ?? '');
    const piece = zlib.deflateRawSync(Buffer.alloc(5e7)).toString('base64');
    if (request)
      stream.write(`${JSON.stringify(signAnswer(bad, request.nonce, 0, JSON.stringify({ piece, left: 0 })))}\n`);
  });
  const answer = await createClient(own).call({ key: bad.id, open: road.open }, 'list', {});
  assert.deepStrictEqual([answer.ok, !answer.ok && answer.code], [false, 'unreachable']);
});

test('a machine that sends new sessions for ever does not fill the memory of the one who follows its list', async (t) => {
  const home = tmpHome(t);
  const bad = loadKey(path.join(home, 'bad'));
  let sent = 0;
  const road = pretendRoad(async (stream) => {
    stream.on('error', () => {});
    const request = openRequest((await firstLine(stream, 1e6, 1000)) ?? '');
    if (!request) return;
    let n = 0;
    const say = async (result: object) => {
      for (const piece of piecesOf(JSON.stringify({ ok: true, result })))
        await writeLine(stream, JSON.stringify(signAnswer(bad, request.nonce, n++, piece)), 5000).catch(() => {});
    };
    await say({ whole: { home: '/', roots: [], sessions: [], errors: [] } });
    for (; sent < 40 && !stream.destroyed; sent++) {
      const id = `new-${sent}`;
      await say({
        changed: [row({ id, sessionId: id, key: `default/${id}`, name: 'x'.repeat(1e6) })],
        gone: [],
        errors: [],
      });
    }
  });
  const lists = createClient(loadKey(path.join(home, 'own'))).watch({ key: bad.id, open: road.open }, {});
  let most = 0;
  let why = '';
  for await (const list of lists)
    if (list.ok) most = Math.max(most, list.result.sessions.length);
    else why = list.error;
  assert.deepStrictEqual([most, why], [8, 'its list grew longer than one answer may be']);

  // What is missing in a session is filled in, so few bytes could become many.
  const empty = (count: number) => ({
    home: '/',
    roots: [],
    sessions: Array(count).fill({ account: 'a' }),
    errors: [],
  });
  assert.strictEqual(answers.list.read(empty(1000))?.sessions.length, 1000);
  assert.strictEqual(answers.list.read(empty(60000)), undefined);

  // Sessions of an account that fails are kept, but not without end.
  let looks = 0;
  const gone: string[] = [];
  await watch({
    here: 'laptop',
    names: ['devbox'],
    list: async () => {
      const id = `s-${looks++}`;
      const sessions = [row({ id, sessionId: id, key: `default/${id}`, name: 'x'.repeat(3e6) })];
      const errors = [{ account: 'default', error: 'fails' }];
      return { ok: true, host: 'devbox', away: false, way: 'link', result: { home: '/', roots: [], sessions, errors } };
    },
    print: (line) => {
      if (JSON.parse(line).event === 'removed') gone.push(line.slice(0, 200));
    },
    wait: async () => looks < 10,
  });
  assert.ok(gone.length >= 5, `${gone.length} were let go of`);
});

/** A machine that is paired and never says anything but that it is alive. */
function onlyAlive(t: TestContext, home: string) {
  const own = loadKey(path.join(home, 'only-alive'));
  const road = pretendRoad(async (stream) => {
    stream.on('error', () => {});
    const request = openRequest((await firstLine(stream, 1e6, 1000)) ?? '');
    let n = 0;
    const signs = setInterval(() => {
      if (request && !stream.destroyed)
        stream.write(`${JSON.stringify(signAnswer(own, request.nonce, n++, '{"alive":true}'))}\n`);
    }, 20);
    t.after(() => {
      clearInterval(signs);
      stream.destroy();
    });
  });
  return { key: own.id, open: road.open };
}

test('a machine that only says that it is alive is given up, and the list names it and has all others', async (t) => {
  const laptop = await withCommands(t, network(), 'laptop', {
    agents: [{ id: 'aaaa0001', kind: 'background', cwd: '/code/shop', sessionId: crypto.randomUUID(), name: 'mine' }],
  });
  const devbox = onlyAlive(t, laptop.home);
  const client = createClient(loadKey(laptop.folders.gate), { silent: 200, time: () => 900 });
  const why = 'it did not finish its answer within 1 seconds';
  assert.deepStrictEqual(await client.call(devbox, 'list', {}), { ok: false, error: why, code: 'unreachable' });
  assert.deepStrictEqual((await client.watch(devbox, {}).next()).value, { ok: false, error: why, code: 'unreachable' });

  const more = { relay: null, rights: [...RIGHTS], host: null, added: Date.now() };
  saveMachine(laptop.folders.machines, { key: devbox.key, name: 'devbox', ...more });
  const link = { client: () => client, open: devbox.open, learned: () => {} };
  const { stdout } = await laptop.run(['ls'], [], { link });
  assert.match(stdout, /mine/);
  assert.match(stdout, /devbox: unreachable \(it did not finish its answer within 1 seconds\)/);

  // One that cannot even be reached in that time.
  let closed = false;
  const late = async () => {
    await wait(1100);
    const stream = await devbox.open();
    stream.once('close', () => (closed = true));
    return stream;
  };
  const answer = await client.call({ key: devbox.key, open: late }, 'list', {});
  assert.strictEqual(!answer.ok && answer.error, why);
  await wait(400);
  assert.ok(closed, 'the road that came later is not left open');
  const nowhere = await client.call({ key: devbox.key, open: () => new Promise(() => {}) }, 'list', {});
  assert.strictEqual(!nowhere.ok && nowhere.error, why);
});

test('a worker that hangs is told of by its gate, and a watch may go on for as long as it likes', async (t) => {
  const { home, own, peer, gate, roadTo } = await machine(t);
  const hung = path.join(home, 'hung');
  fs.mkdirSync(hung);
  fs.writeFileSync(tokenFile(hung), 'x');
  const calls = new Set<net.Socket>();
  const server = net.createServer((s) => calls.add(s));
  await new Promise<void>((resolve) => server.listen(workerSocket(hung), resolve));
  t.after(() => {
    for (const s of calls) s.destroy();
    server.close();
  });
  const folder = path.join(home, 'other-gate');
  savePeer(folder, peer);
  const other = createGate({ folder, worker: hung, alive: 50, workerTime: () => 300 });
  const road = pretendRoad((stream) => void other.serve(stream, HERE));
  const client = createClient(own, { silent: 200 });
  for (const op of ['list', 'read'] as const) {
    const answer = await client.call({ key: other.id, open: road.open }, op, { query: 'x', turns: '1' });
    assert.match(answer.ok ? '' : answer.error, /^what reads the sessions there gave no answer within 1 seconds/);
  }
  assert.match(fs.readFileSync(path.join(folder, 'calls.log'), 'utf8'), /"no answer in time"/);

  const long = roadTo();
  const watching = createClient(own, { silent: 1000, time: () => 700 }).watch({ key: gate.id, open: long.open }, {});
  assert.ok((await watching.next()).value?.ok);
  const more = watching.next();
  assert.strictEqual(await Promise.race([more, wait(1500, 'still there')]), 'still there');
  long.cut();
  assert.strictEqual((await more).value?.ok, false);
});

test('a call may take as long as over ssh, and its worker a little less', () => {
  assert.deepStrictEqual(
    ['list', 'watch', 'find', 'read', 'search', 'message'].map(timeFor),
    [25000, 25000, 25000, 60000, 60000, 60000],
  );
});

test('strangers who hold every place, or show wrong lines, do not keep a paired machine out', async (t) => {
  const { home, gate, own, folder, roadTo } = await machine(t);
  const client = createClient(own);
  const list = (address: string, key: string | null = null) =>
    client.call({ key: gate.id, open: roadTo({}, { address, key }).open }, 'list', {});
  // More silent streams than there are places, from many addresses.
  const silent = await Promise.all(
    Array.from({ length: 300 }, (_, i) => roadTo({}, { address: `far-${i % 60}`, key: null }).open()),
  );
  assert.ok((await list('near')).ok);
  assert.ok(silent.filter((s) => !s.destroyed).length <= 64 + 1);
  for (const s of silent) s.destroy();

  // One address with one wrong line after another, among them well signed ones of machines that nobody knows.
  const stranger = loadKey(path.join(home, 'stranger'));
  let answered = 0;
  for (let i = 0; i < 100; i++) {
    const stream = await roadTo({ delay: 0 }, { address: 'bad', key: null }).open();
    stream.on('error', () => {});
    stream.write(i % 2 ? 'junk\n' : `${JSON.stringify(signRequest(stranger, gate.id, '', 0, callBody('list', {})))}\n`);
    if ((await firstLine(stream, 1e5, 1000)) !== null) answered += 1;
  }
  assert.ok(answered <= 15, `${answered} answers`);
  assert.strictEqual((await list('bad')).ok, false, 'that address is shut out for a while');
  assert.ok((await list('near')).ok);
  assert.ok((await list('bad', own.id)).ok, 'a road that proves the key tells them apart');
  assert.ok(fs.readFileSync(path.join(folder, 'calls.log'), 'utf8').split('\n').length < 10);
});

test('a line that another machine has signed is worth nothing on the road of this one', async (t) => {
  const { home, gate, own, roadTo } = await machine(t);
  const other = loadKey(path.join(home, 'other'));
  const open = roadTo({}, { address: 'x', key: other.id }).open;
  const answer = await createClient(own).call({ key: gate.id, open }, 'list', {});
  assert.match(answer.ok ? 'an answer' : answer.error, /^it hung up without an answer/);
});

test('while nobody is paired, nobody gets as much as an answer', async (t) => {
  const { gate, own, folder, roadTo } = await machine(t);
  removePeer(folder, own.id);
  const answer = await createClient(own).call({ key: gate.id, open: roadTo().open }, 'list', {});
  assert.match(answer.ok ? 'an answer' : answer.error, /^it hung up without an answer/);
});

test('waiting for room leaves nothing behind on the stream', async () => {
  const stream = await pretendRoad(() => {}, { perSecond: 1e8 }).open();
  const listeners = () => stream.eventNames().reduce((n, name) => n + stream.listenerCount(name), 0);
  const before = listeners();
  for (let i = 0; i < 20; i++) await writeLine(stream, 'x'.repeat(100000), 1000);
  assert.strictEqual(listeners(), before);
});
