/** Who gets through the door of the road by key, whoever else stands in front of it. Without iroh. */

import test from 'node:test';
import assert from 'node:assert';
import { PassThrough } from 'node:stream';
import { setImmediate as turn, setTimeout as wait } from 'node:timers/promises';
import { createDoor, type Caller, type Coming } from '../link/src/door.ts';
import { networkOf } from '../link/src/places.ts';

type Until = 'handshake' | 'stream' | 'served';

const never = () => new Promise<never>(() => {});

/** A door that knows the key `friend`, and how somebody comes to it. */
function door({ inviting = false, paired = ['friend'], ms = 1000 } = {}) {
  const served: { key: string | null; address: string }[] = [];
  const list = new Set(paired);
  const it = createDoor({
    isAnybody: () => true,
    isWelcome: (key) => inviting || list.has(key),
    isPaired: (key) => list.has(key),
    serve: (_, from) => served.push(from),
    wait: ms,
  });
  /** `until` is how far it goes before it does nothing any more. */
  const come = async (
    key: string,
    { address = '', until = 'served', shown = true }: { address?: string; until?: Until; shown?: boolean } = {},
  ) => {
    const what: string[] = [];
    let close = () => {};
    const closed = new Promise<never>((_, reject) => {
      close = () => reject(new Error('closed'));
    });
    closed.catch(() => {});
    const does = (word: string) => async () => void what.push(word);
    const caller: Caller = {
      key,
      stream: () => (until === 'stream' ? closed : Promise.resolve(new PassThrough())),
      hangUp: () => {
        what.push('hung up');
        close();
      },
      closed: never,
    };
    const coming: Coming = {
      from: async () => ({ address, key: address ? null : key }),
      isShown: async () => shown,
      show: does('has to show its address'),
      refuse: does('refused'),
      ignore: does('ignored'),
      handshake: () => (until === 'handshake' ? never() : Promise.resolve(caller)),
    };
    const count = served.length;
    const over = it.come(coming);
    await Promise.race([over, turn()]); // nothing here takes time, but for what never ends
    if (served.length > count) what.push('served');
    return what;
  };
  return { ...it, come, served, list };
}

test('however many strangers there are, a paired machine gets in, also while an invitation is open', async () => {
  for (const inviting of [false, true])
    for (const until of ['handshake', 'stream'] as const) {
      const { come } = door({ inviting });
      assert.deepStrictEqual(await come('friend', { address: '192.0.2.1:5000' }), ['served']);
      // Through a relay, with keys that cost nothing, and from many addresses.
      for (let i = 0; i < 400; i++) {
        if (inviting) await come(`stranger-${i}`, { until });
        await come(`other-${i}`, { address: `198.51.${i % 100}.${i % 250}:${i + 1000}`, until });
      }
      const how = `inviting: ${inviting}, until ${until}`;
      assert.deepStrictEqual(await come('friend'), ['served'], `by its key, ${how}`);
      assert.deepStrictEqual(await come('friend', { address: '192.0.2.1:6000' }), ['served'], `by its address, ${how}`);
    }
});

test('the oldest stranger of those with the most places makes room, and a machine that is new gets in', async () => {
  const { come } = door({ inviting: true });
  const first = await come('stranger-0', { until: 'stream' });
  for (let i = 1; i < 16 * 4; i++) await come(`stranger-${i % 16}`, { until: 'stream' });
  assert.deepStrictEqual(first, []);
  assert.deepStrictEqual(await come('new'), ['served']);
  assert.strictEqual(first[0], 'hung up');
});

test('one stranger has four places, by its key, its address or its IPv6 network', async () => {
  const { come } = door({ inviting: true });
  const from: Record<string, (i: number) => Parameters<typeof come>> = {
    key: () => ['same', { until: 'stream' }],
    address: (i) => [`a-${i}`, { address: `203.0.113.9:${i + 1}`, until: 'stream' }],
    network: (i) => [`b-${i}`, { address: `[2001:db8:0:7:${i}::1]:9`, until: 'stream' }],
  };
  for (const [what, nth] of Object.entries(from)) {
    const said: string[][] = [];
    for (let i = 0; i < 6; i++) said.push(await come(...nth(i)));
    assert.deepStrictEqual(said, [[], [], [], [], ['ignored'], ['ignored']], what);
  }
});

test('the network of an address', () => {
  assert.strictEqual(networkOf('203.0.113.9:4000'), '203.0.113.9');
  assert.strictEqual(networkOf('[::ffff:203.0.113.9]:4000'), '203.0.113.9');
  assert.strictEqual(networkOf('[2001:db8:0:7::1]:4000'), networkOf('[2001:0db8::7:ffff:0:0:2]:1'));
  assert.notStrictEqual(networkOf('[2001:db8:0:7::1]:4000'), networkOf('[2001:db8:0:8::1]:4000'));
  assert.strictEqual(networkOf('[fe80::1%eth0]:4000'), networkOf('[fe80::2]:4000'));
});

test('many who have not shown their address have to, before they cost a place', async () => {
  const { come } = door({ inviting: true });
  const said: string[][] = [];
  for (let i = 0; i < 20; i++)
    said.push(await come(`s-${i}`, { address: `198.51.100.${i}:1`, until: 'handshake', shown: false }));
  assert.deepStrictEqual(said.map((s) => s.length).indexOf(1), 16);
  assert.deepStrictEqual(said.at(-1), ['has to show its address']);
});

test('who is not welcome is refused by its key, or hung up on once that is proven, and slow ones are given up', async () => {
  const { come, callers, drop, list, served } = door({ ms: 30 });
  assert.deepStrictEqual(await come('stranger'), ['refused']);
  assert.deepStrictEqual(await come('stranger', { address: '192.0.2.7:1' }), ['hung up']);
  const slow = await come('friend', { until: 'stream' });
  await wait(60);
  assert.deepStrictEqual(slow, ['hung up']);
  assert.deepStrictEqual(served, []);

  assert.deepStrictEqual(await come('friend'), ['served']);
  assert.deepStrictEqual(callers(), ['friend']);
  drop('friend');
  // Its address is worth nothing once it is off the list.
  await come('friend', { address: '192.0.2.8:1' });
  list.clear();
  assert.deepStrictEqual(await come('friend', { address: '192.0.2.8:1' }), ['hung up']);
});
