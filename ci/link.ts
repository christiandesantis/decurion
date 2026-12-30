/**
 * Two machines with the link between them, as they are built and with the real road: `node --test ci/link.ts`.
 * Both run on this computer with a home folder of their own and a stand-in for Claude Code. LINK_RELAY names
 * a relay to use instead of the usual ones, LINK_AGENTS the agents.js of an installed package, and LINK_OTHER
 * that of another version for one of the two.
 * It opens a real connection to the outside, so it is no part of `npm test`.
 */

import test, { type TestContext } from 'node:test';
import assert from 'node:assert';
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';

import { NODE, write } from '../test/helpers.ts';
import { AGENTS as BUILT, machine as place } from '../test/program.ts';

const AGENTS = process.env.LINK_AGENTS || BUILT;
const RELAY = process.env.LINK_RELAY;
const began = Date.now();
const note = (what: string) =>
  process.stdout.write(`${((Date.now() - began) / 1000).toFixed(1).padStart(6)}s  ${what}\n`);

/** A program that prints a line of JSON for each thing that happens. */
function lines(child: cp.ChildProcess) {
  assert.ok(child.stdout);
  const all: string[] = [];
  readline.createInterface({ input: child.stdout }).on('line', (l) => all.push(l));
  const ended = new Promise<number | null>((resolve) => child.once('close', resolve));
  return {
    child,
    ended,
    find: async (is: (said: Record<string, never>) => unknown, seconds = 60) => {
      const until = Date.now() + seconds * 1000;
      while (Date.now() < until) {
        const found = all.map((l) => JSON.parse(l)).find(is);
        if (found) return found;
        await wait(25);
      }
      return assert.fail(`nothing like that in: ${all.join('\n')}`);
    },
  };
}

function machine(t: TestContext, name: string, agents = AGENTS) {
  const running = new Set<cp.ChildProcess>();
  // Before the home folder goes, which Windows does not allow while a program runs in it.
  t.after(async () => {
    for (const child of running) child.kill('SIGKILL');
    await wait(500);
  });
  const { project, env: base, home } = place(t);
  const env = { ...base, AGENTS_HOST: name };
  if (RELAY) write(path.join(home, 'config.json'), { link: { relay: RELAY } });
  const start = (...line: string[]) => {
    const child = cp.spawn(NODE, [agents, ...line], { cwd: project, env, stdio: ['pipe', 'pipe', 'inherit'] });
    running.add(child);
    child.once('close', () => running.delete(child));
    return lines(child);
  };
  const run = async (...line: string[]) => {
    const child = cp.spawn(NODE, [agents, ...line, '--json'], {
      cwd: project,
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let text = '';
    child.stdout.on('data', (d: Buffer) => (text += d.toString()));
    await new Promise((resolve) => child.once('close', resolve));
    return JSON.parse(text.trim().split('\n').at(-1) ?? '{}');
  };
  const link = async () => {
    const server = start('link', 'run', '--yes', '--json');
    await server.find((l) => l.running);
    for (let n = 0; n < 240; n++) {
      const status = await run('link');
      if (status.relay) return { server, status };
      await wait(250);
    }
    return assert.fail(`no relay: ${JSON.stringify(await run('link'))}`);
  };
  return { home, start, run, link };
}

type Machine = ReturnType<typeof machine>;

async function pair(host: Machine, guest: Machine, rights: string): Promise<void> {
  const inviting = host.start('pair', '--json', '--allow', rights);
  const { text } = await inviting.find((l) => l.event === 'invitation');
  const going = guest.start('pair', text, '--json');
  const { number } = await going.find((l) => l.event === 'number');
  const asking = await inviting.find((l) => l.event === 'asking');
  assert.strictEqual(asking.number, number);
  inviting.child.stdin?.write('yes\n');
  await inviting.find((l) => l.event === 'paired');
  await going.find((l) => l.event === 'paired');
  assert.deepStrictEqual([await inviting.ended, await going.ended], [0, 0]);
}

test('two machines pair, look, read and message, and lose each other and find each other again', async (t) => {
  const devbox = machine(t, 'devbox');
  const laptop = machine(t, 'laptop', process.env.LINK_OTHER || AGENTS);
  const first = await devbox.link();
  await laptop.link();
  note(`both run, by the relay ${first.status.relay}`);
  assert.strictEqual((await devbox.run('new', 'hello there', '--name', 'shop')).ok, true);

  await pair(devbox, laptop, 'list,read,message');
  note('paired');
  let at = Date.now();
  const timed = async (...line: string[]) => {
    at = Date.now();
    const r = await laptop.run(...line);
    note(`${line[0]}: ${Date.now() - at} ms`);
    return r;
  };
  const list = await timed('ls');
  assert.deepStrictEqual(
    list.hosts.map((h: { host: string; way: string; reachable: boolean }) => [h.host, h.way, h.reachable]),
    [
      ['laptop', 'here', true],
      ['devbox', 'link', true],
    ],
  );
  assert.deepStrictEqual(
    list.sessions.map((s: { name: string }) => s.name),
    ['shop'],
  );
  note(`its origin is called ${list.sessions[0].origin}`);
  assert.strictEqual((await timed('summary', 'shop')).intent, 'hello there');
  const sent = await timed('send', 'shop', 'the build is green', '--verify');
  assert.deepStrictEqual([sent.ok, sent.seen], [true, true], JSON.stringify(sent));
  assert.match(
    JSON.stringify(await timed('read', 'shop', '--turns', '1-')),
    /the build is green.*from another machine, laptop/,
  );
  assert.strictEqual((await timed('stop', 'shop')).code, 'refused');
  assert.deepStrictEqual((await devbox.run('ls')).hosts.length, 1, 'one way only');

  const watching = laptop.start('watch', '--host', 'devbox');
  await watching.find((l) => l.event === 'ready');
  await devbox.run('new', 'another', '--name', 'till');
  await watching.find((l) => l.event === 'added' && JSON.stringify(l).includes('"till"'));
  note('a new session was told of');

  first.server.child.kill('SIGKILL');
  await first.server.ended;
  at = Date.now();
  await watching.find((l) => l.event === 'host' && !JSON.stringify(l).includes('"error":null'));
  note(`the server was killed, and the other side noticed after ${Date.now() - at} ms`);
  const second = await devbox.link();
  at = Date.now();
  await watching.find((l) => l.event === 'host' && JSON.stringify(l).includes('"error":null'));
  note(`it was started again, and the watch went on after ${Date.now() - at} ms`);

  at = Date.now();
  assert.deepStrictEqual((await devbox.run('unpair', 'laptop')).peer, true);
  const lost = (l: { at?: string; event?: string; error?: string }) =>
    l.event === 'host' && Date.parse(l.at ?? '') >= at && l.error;
  await watching.find(lost);
  note(`unpaired, and the watch ended after ${Date.now() - at} ms`);
  assert.strictEqual((await laptop.run('ls')).hosts[1].error !== null, true);
  watching.child.kill();
  if (process.platform === 'linux') {
    const kb = (pid: number | undefined) => /VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1];
    note(`memory of the server: ${Math.round(Number(kb(second.server.child.pid)) / 1024)} MB`);
  }
  second.server.child.kill('SIGTERM');
  if (process.platform !== 'win32') assert.strictEqual(await second.server.ended, 0);
});
