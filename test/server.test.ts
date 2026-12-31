/** The server of the link: who gets through the road, and who through the door for commands. */

import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { loadKey } from '../src/gate/keys.ts';
import { firstLine } from '../src/gate/lines.ts';
import { removePeer, savePeer } from '../src/gate/peers.ts';
import { createClient } from '../src/link/client.ts';
import { askServer, roadThrough } from '../src/road/control.ts';
import { howToInstall } from '../src/road/load.ts';
import { machine, network } from './network.ts';

const PEER = { name: 'laptop', rights: ['list'] as const, accounts: null, added: Date.now() };

test('only a paired machine gets through the road, and whoever is taken off is cut there at once', async (t) => {
  const net_ = network();
  const dropped: string[] = [];
  const watched = {
    ...net_,
    openRoad: async (options: Parameters<typeof net_.openRoad>[0]) => {
      const road = await net_.openRoad(options);
      const drop = (key: string) => {
        dropped.push(key);
        road.drop(key);
      };
      return { ...road, drop };
    },
  };
  const devbox = await machine(t, watched, 'devbox');
  const laptop = await machine(t, net_, 'laptop');
  const other = await machine(t, net_, 'other');
  savePeer(devbox.folders.gate, { ...PEER, key: laptop.key });
  const to = (from: typeof laptop) => ({
    key: devbox.key,
    open: () => roadThrough(from.folders.gate, { key: devbox.key, relay: null }),
  });
  const client = createClient(loadKey(laptop.folders.gate));
  assert.ok((await client.call(to(laptop), 'list', {})).ok);
  const no = await createClient(loadKey(other.folders.gate)).call(to(other), 'list', {});
  assert.match(no.ok ? '' : no.error, /it refuses this machine/);

  const watching = client.watch(to(laptop), {});
  assert.ok((await watching.next()).value?.ok);
  const since = Date.now();
  removePeer(devbox.folders.gate, laptop.key);
  assert.strictEqual((await watching.next()).value?.ok, false);
  assert.ok(Date.now() - since < 3000, 'sooner than the next sign of life');
  assert.deepStrictEqual(dropped, [laptop.key]);
});

test('the door for commands opens with the token only, and knows what it does not know', async (t) => {
  const { folders, key } = await machine(t, network(), 'devbox');
  const { socket, token } = JSON.parse(fs.readFileSync(path.join(folders.gate, 'control.json'), 'utf8'));
  const say = async (what: object | string) => {
    const s = net.connect(socket);
    s.on('error', () => {});
    s.write(`${typeof what === 'string' ? what : JSON.stringify(what)}\n`);
    const line = await firstLine(s, 1e5, 3000);
    s.destroy();
    return line && JSON.parse(line);
  };
  for (const wrong of [
    'junk',
    {},
    { do: 'status', what: {} },
    { token: 'x', do: 'status', what: {} },
    { token: '', do: 'invite', what: { name: 'x' } },
  ])
    assert.strictEqual(await say(wrong), null, JSON.stringify(wrong));
  assert.strictEqual((await say({ token, do: 'status', what: {} })).id, key);
  assert.match((await say({ token, do: 'later', what: {} })).error, /another version/);
  assert.match((await say({ token, do: 'road', what: { key: 'short' } })).error, /no machine/);
  await assert.rejects(askServer(path.join(folders.gate, 'nowhere'), 'status'), /not running/);
});

test('the second package comes from the release of this version, and never by its name alone', () => {
  const from = 'https://github.com/christiandesantis/decurion/releases/download/v0.4.0/decurion-link.tgz';
  assert.strictEqual(howToInstall('0.4.0', '/x/code/dist/agents.js'), `npm install --global ${from}`);
  assert.strictEqual(
    howToInstall('0.4.0', '/home/ada/.local/lib/node_modules/decurion/dist/agents.js'),
    `npm install --global --prefix /home/ada/.local ${from}`,
  );
});
