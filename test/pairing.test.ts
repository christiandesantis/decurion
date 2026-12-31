/** How a machine is let in: by a text that works once and for a while, a number to compare, and a yes. */

import test, { type TestContext } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { callBody, PAIR } from '../src/gate/calls.ts';
import { commitment, digits, newRandom } from '../src/gate/compare.ts';
import { openRequest, signAnswer, signRequest } from '../src/gate/envelope.ts';
import { createGate, type From } from '../src/gate/gate.ts';
import { invitationText, newCode, proofOf, readInvitation } from '../src/gate/invitation.ts';
import { loadKey, type OwnKey } from '../src/gate/keys.ts';
import { firstLine } from '../src/gate/lines.ts';
import type { Asking, Grant } from '../src/gate/pairing.ts';
import { readPeers } from '../src/gate/peers.ts';
import { createClient, talking } from '../src/link/client.ts';
import { join } from '../src/link/join.ts';
import { openTalk } from '../src/link/talk.ts';
import { tmpHome } from './helpers.ts';
import { pretendRoad } from './road.ts';

const YES: Grant = { name: 'laptop', rights: ['list'], accounts: null };
const MINUTE = 60000;

/** A machine that can invite. `asked` has everybody whom the person was asked about. */
function devbox(t: TestContext) {
  const home = tmpHome(t);
  const folder = path.join(home, 'gate');
  const clock = { ahead: 0 };
  const now = () => Date.now() + clock.ahead;
  const gate = createGate({ folder, worker: path.join(home, 'no-worker'), alive: 30, now });
  const asked: Asking[] = [];
  const from = (key: string): From => ({ address: key, key });
  const roadOf = (key: string) => pretendRoad((stream) => void gate.serve(stream, from(key)), { delay: 1 });
  const machine = (own: OwnKey, road = roadOf(own.id)) => ({ key: gate.id, open: road.open });
  let n = 0;
  return {
    home,
    folder,
    gate,
    clock,
    asked,
    roadOf,
    machine,
    newKey: () => loadKey(path.join(home, `other-${n++}`)),
    invite: (decide: () => Promise<Grant | null> | Grant | null = () => YES) => {
      const invitation = gate.invite('devbox', async (who) => {
        asked.push(who);
        return decide();
      });
      t.after(() => {
        invitation.withdraw();
      });
      return invitation;
    },
    /** Come with a code, as a machine with that key does. */
    come: async (own: OwnKey, code: string, road = roadOf(own.id)) => {
      const shown: string[] = [];
      const answer = await join(machine(own, road), { code }, 'laptop', talking(own, { silent: 2000 }), (who) =>
        shown.push(who.number),
      );
      return { answer, shown };
    },
    log: () => fs.readFileSync(path.join(folder, 'calls.log'), 'utf8'),
  };
}

test('the number is made as Bluetooth makes it, by the samples of its specification', () => {
  // Core Specification 5.4, Vol 2, Part G, 7.2.1.2 set 1a and 7.2.2.2 set 1.
  const hex = (s: string) => Buffer.from(s, 'hex');
  const u = hex('20b003d2f297be2c5e2c83a7e9f9a5b9eff49111acf4fddbcc0301480e359de6');
  const v = hex('55188b3d32f6bb9a900afcfbeed4e72a59cb9ac2f19d7cfb6b4fdd49f47fc5fd');
  const x = hex('d5cb8454d177733effffb2ec712baeab');
  const y = hex('a6e8e7cc25a75f6e216583f7ff3dc4cf');
  assert.strictEqual(commitment(u, v, x).toString('hex'), 'd301ce92cc7b9e3f51d2924b8b33faca');
  assert.strictEqual(digits(u, v, x, y), '147 680');
});

test('the text to paste is read whole or not at all', (t) => {
  const { id: key } = loadKey(tmpHome(t));
  for (const relay of [null, 'https://relay.example:8443/x']) {
    const code = newCode();
    const text = invitationText({ key, code, relay });
    assert.match(text, /^[\w.-]+$/, 'no shell looks into it');
    assert.deepStrictEqual(readInvitation(text), { key, code, relay });
    assert.deepStrictEqual(readInvitation(` ${text.slice(0, 40)}\n  ${text.slice(40)}\n`), { key, code, relay });
    for (let n = 'agents-pair-1'.length; n < text.length; n++)
      assert.throws(() => readInvitation(text.slice(0, n)), /only a part of the text/, String(n));
    for (let n = 'agents-pair-1.'.length; n < text.length; n++)
      assert.throws(() => readInvitation(`${text.slice(0, n)}${text[n] === 'A' ? 'B' : 'A'}${text.slice(n + 1)}`));
  }
  for (const other of ['', 'hello', key, 'agents-pair-', '--help'])
    assert.throws(() => readInvitation(other), /no text of agents pair/, other);
  assert.throws(() => readInvitation('agents-pair-2.what.ever'), /later version; update agents on this one/);
  assert.doesNotMatch(Array.from({ length: 200 }, newCode).join(''), /[^A-Z2-9]|[IO]/);
});

test('both sides see the same number, and after a yes the machine may do exactly what was said', async (t) => {
  const { gate, folder, asked, invite, come, newKey, machine } = devbox(t);
  const laptop = newKey();
  const invitation = invite(() => ({ ...YES, rights: ['list', 'message'] }));
  const { answer, shown } = await come(laptop, invitation.code);
  assert.deepStrictEqual(answer, { ok: true, result: { name: 'devbox', rights: ['list', 'message'] } });
  assert.deepStrictEqual(asked, [{ key: laptop.id, name: 'laptop', number: shown[0] }]);
  assert.match(shown[0], /^\d{3} \d{3}$/);
  const [peer, ...more] = readPeers(folder);
  assert.deepStrictEqual([peer.key, peer.name, peer.rights, more], [laptop.id, 'laptop', ['list', 'message'], []]);
  assert.deepStrictEqual(await invitation.ended, { paired: peer });
  const read = await createClient(laptop).call(machine(laptop), 'read', { query: 'x', turns: '1' });
  assert.match(read.ok ? '' : read.error, /does not allow this one to read/);
  // The other direction is as closed as it was: the laptop has a gate of its own, on which nobody is.
  const theirs = createGate({ folder: path.join(folder, '../other-0'), worker: '/nowhere' });
  assert.deepStrictEqual([theirs.id, theirs.isAnybody()], [laptop.id, false]);
  const back = pretendRoad((s) => void theirs.serve(s, { address: gate.id, key: gate.id }));
  const no = await createClient(loadKey(folder)).call({ key: laptop.id, open: back.open }, 'list', {});
  assert.match(no.ok ? '' : no.error, /hung up without an answer/);
});

test('a no, a yes to nothing, and an invitation taken back let nobody in', async (t) => {
  const { folder, invite, come, newKey } = devbox(t);
  for (const said of [null, { ...YES, rights: [] }]) {
    const invitation = invite(() => said);
    const { answer } = await come(newKey(), invitation.code);
    assert.match(answer.ok ? '' : answer.error, /said no/);
    assert.deepStrictEqual(await invitation.ended, { nobody: 'no' });
  }
  const invitation = invite();
  invitation.withdraw();
  const { answer } = await come(newKey(), invitation.code);
  assert.match(answer.ok ? '' : answer.error, /was taken back/);
  assert.deepStrictEqual([await invitation.ended, readPeers(folder)], [{ nobody: 'withdrawn' }, []]);
});

test('wrong codes, however many and from however many sides, neither get in nor use the invitation up', async (t) => {
  const { asked, folder, invite, come, newKey, log } = devbox(t);
  const { code } = invite();
  const near = `${code.slice(0, 11)}${code[11] === 'A' ? 'B' : 'A'}`;
  const tried = await Promise.all(Array.from({ length: 60 }, (_, i) => come(newKey(), i % 2 ? newCode() : near)));
  assert.ok(tried.every(({ answer, shown }) => !answer.ok && !shown.length));
  const one = newKey();
  for (let i = 0; i < 40; i++) assert.strictEqual((await come(one, near)).answer.ok, false);
  assert.deepStrictEqual([asked, readPeers(folder)], [[], []]);
  assert.ok(log().split('\n').length < 5, 'they do not fill the log');
  assert.ok((await come(newKey(), code)).answer.ok);
});

test('the text works once, and for five minutes', async (t) => {
  const { folder, clock, gate, invite, come, newKey, log } = devbox(t);
  const [first, second] = [newKey(), newKey()];
  const used = invite();
  assert.ok((await come(first, used.code)).answer.ok);
  assert.match(JSON.stringify((await come(first, used.code)).answer), /was used/);
  assert.match(JSON.stringify((await come(second, used.code)).answer), /somebody else has seen it/);
  assert.match(log(), /"outcome":"the code came twice"/);

  const late = invite();
  assert.throws(() => invite(), /open already/);
  clock.ahead = 5 * MINUTE + 1;
  const { answer } = await come(second, late.code);
  assert.match(answer.ok ? '' : answer.error, /older than five minutes/);
  assert.deepStrictEqual(
    readPeers(folder).map((p) => p.key),
    [first.id],
  );
  assert.ok(gate.isAnybody(), 'one is paired');
});

test('an invitation that nobody takes ends by itself after five minutes, and makes room for another', async (t) => {
  const { invite } = devbox(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const late = invite();
  let how: unknown = null;
  void late.ended.then((e) => (how = e));
  t.mock.timers.tick(5 * MINUTE - 1);
  await Promise.resolve();
  assert.strictEqual(how, null);
  t.mock.timers.tick(1);
  assert.deepStrictEqual(await late.ended, { nobody: 'late' });
  invite();
});

test('two machines with the same text: neither gets in, even if the person says yes then', async (t) => {
  const { asked, folder, invite, come, newKey } = devbox(t);
  let yes: (g: Grant) => void = () => {};
  const invitation = invite(() => new Promise<Grant>((resolve) => (yes = resolve)));
  const first = come(newKey(), invitation.code);
  while (!asked.length) await wait(5);
  const second = await come(newKey(), invitation.code);
  assert.deepStrictEqual(await invitation.ended, { nobody: 'twice' });
  yes(YES);
  for (const { answer } of [await first, second])
    assert.match(answer.ok ? '' : answer.error, /somebody else has seen it.*in another way/);
  await wait(20);
  assert.deepStrictEqual([asked.length, readPeers(folder)], [1, []]);

  // At the very same moment too.
  const again = invite(() => new Promise<Grant>(() => {}));
  const both = await Promise.all([come(newKey(), again.code), come(newKey(), again.code)]);
  assert.ok(both.every(({ answer }) => !answer.ok));
  assert.deepStrictEqual([await again.ended, readPeers(folder)], [{ nobody: 'twice' }, []]);
});

test('a machine that goes away while the person thinks is not let in by a late yes', async (t) => {
  const { asked, folder, invite, come, newKey, roadOf } = devbox(t);
  let yes: (g: Grant) => void = () => {};
  const invitation = invite(() => new Promise<Grant>((resolve) => (yes = resolve)));
  const own = newKey();
  const road = roadOf(own.id);
  const coming = come(own, invitation.code, road);
  while (!asked.length) await wait(5);
  await wait(100);
  road.cut();
  assert.deepStrictEqual(await invitation.ended, { nobody: 'gone' });
  yes(YES);
  assert.strictEqual((await coming).answer.ok, false);
  await wait(20);
  assert.deepStrictEqual(readPeers(folder), []);
});

test('nobody learns the number before both are bound to what it is made of', async (t) => {
  const { asked, invite, come, newKey, machine, gate, roadOf } = devbox(t);
  // The machine that is asked binds itself first: it cannot show another random number afterwards.
  const own = newKey();
  const liar = newKey();
  const code = newCode();
  const road = pretendRoad(async (stream) => {
    const first = openRequest((await firstLine(stream, 1e6, 1000)) ?? '');
    const answer = (n: number, result: object) =>
      first &&
      stream.write(`${JSON.stringify(signAnswer(liar, first.nonce, n, JSON.stringify({ ok: true, result })))}\n`);
    const [keyB, keyA] = [liar.id, own.id].map((k) => Buffer.from(k, 'base64url'));
    answer(0, { commitment: commitment(keyB, keyA, newRandom()).toString('base64url'), name: 'devbox' });
    await firstLine(stream, 1e6, 1000);
    answer(1, { random: newRandom().toString('base64url') });
  });
  const shown: string[] = [];
  const lied = await join({ key: liar.id, open: road.open }, { code }, 'x', talking(own), (w) => shown.push(w.number));
  assert.match(lied.ok ? '' : lied.error, /broke the rules/);
  assert.deepStrictEqual(shown, []);

  // The machine that asks gets the commitment only, until it has sent its own number.
  const invitation = invite(() => null);
  const talk = await openTalk(machine(own), talking(own), MINUTE);
  await talk.send(PAIR, (nonce: string) => ({
    proof: proofOf(invitation.code, { to: gate.id, from: own.id, nonce }),
    name: 'x',
  }));
  const said = await talk.next();
  assert.deepStrictEqual(Object.keys(JSON.parse(JSON.stringify(said)).result), ['commitment', 'name']);
  await talk.send(PAIR, { random: 'too short' });
  assert.strictEqual(await talk.next().catch(() => null), null);
  assert.deepStrictEqual([await invitation.ended, asked], [{ nobody: 'gone' }, []]);
  talk.close();

  // What follows on the same stream has to come from the same machine.
  const changed = invite();
  const how = talking(own);
  const stream = await roadOf(own.id).open();
  const first = await openTalk({ key: gate.id, open: async () => stream }, how, MINUTE);
  await first.send(PAIR, (nonce: string) => ({
    proof: proofOf(changed.code, { to: gate.id, from: own.id, nonce }),
    name: 'x',
  }));
  assert.ok(await first.next());
  const epoch = how.gates.get(gate.id)?.epoch ?? '';
  const theirs = signRequest(
    newKey(),
    gate.id,
    epoch,
    Date.now(),
    callBody(PAIR, { random: newRandom().toString('base64url') }),
  );
  stream.write(`${JSON.stringify(theirs)}\n`);
  assert.deepStrictEqual(await changed.ended, { nobody: 'gone' });
  first.close();

  // With the same key and code of its own choice it never gets the same number.
  const numbers = new Set<string>();
  for (let i = 0; i < 12; i++) numbers.add((await come(own, invite(() => null).code)).shown[0]);
  assert.ok(numbers.size > 10);
});

test('without a peer and without an invitation there is no answer, and a paired machine can take itself off', async (t) => {
  const { gate, folder, clock, invite, come, newKey, machine } = devbox(t);
  const own = newKey();
  assert.strictEqual(gate.isAnybody(), false);
  assert.match(JSON.stringify((await come(own, newCode())).answer), /hung up without an answer/);
  const { code } = invite();
  assert.ok(gate.isAnybody());
  assert.ok((await come(own, code)).answer.ok);
  const client = createClient(own);
  assert.deepStrictEqual(await client.may(machine(own)), { ok: true, result: { rights: ['list'] } });
  assert.deepStrictEqual(await client.leave(machine(own)), { ok: true, result: { rights: [] } });
  assert.deepStrictEqual(readPeers(folder), []);
  clock.ahead = 5 * MINUTE + 1;
  assert.strictEqual(gate.isAnybody(), false);
});
