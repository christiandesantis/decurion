/** Pairing two machines and using the link by the commands, over a pretended road. */

import test, { type TestContext } from 'node:test';
import assert from 'node:assert';
import cp from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { invitationText, newCode } from '../src/gate/invitation.ts';
import { loadKey } from '../src/gate/keys.ts';
import { readPeers, savePeer } from '../src/gate/peers.ts';
import { talking } from '../src/link/client.ts';
import { changeMachines, readMachines } from '../src/link/machines.ts';
import { openTalk } from '../src/link/talk.ts';
import { linkWay } from '../src/reach/link.ts';
import { row, socketPath, tmpHome, WINDOWS, write, writeKey, type Arrived } from './helpers.ts';
import { machine, network, type MachineOptions } from './network.ts';

const PAYMENTS = {
  pid: 21,
  id: 'aaaa0001',
  kind: 'background',
  cwd: '/code/shop',
  sessionId: '00000001-1111-4222-8333-444444444444',
  name: 'payments',
  status: 'idle',
  state: 'done',
};

type Machine = Awaited<ReturnType<typeof machine>>;

/** Two machines, `devbox` with a session. */
async function two(t: TestContext, laptopIs: MachineOptions = {}, devboxIs: MachineOptions = {}) {
  const net = network();
  const devbox = await machine(t, net, 'devbox', { agents: [PAYMENTS], ...devboxIs });
  const laptop = await machine(t, net, 'laptop', laptopIs);
  return { net, devbox, laptop };
}

/** Pair them by the two commands. `answers` are what the person at `host` types. */
async function pairUp(host: Machine, guest: Machine, answers: Parameters<Machine['run']>[1], line: string[] = []) {
  const shown: string[] = [];
  const inviting = host.run(['pair', ...line], answers, {}, shown);
  let text: string | undefined;
  while (!(text = /agents pair (agents-pair-1\S+)/.exec(shown.join(''))?.[1]))
    await Promise.race([inviting.then((r) => assert.fail(r.error?.message)), new Promise((r) => setTimeout(r, 5))]);
  const guestSaid = await guest.run(['pair', text]);
  return { host: await inviting, guest: guestSaid, text };
}

const NUMBER = /\d{3} \d{3}/;

test('pair, look, read, message: two machines without ssh', async (t) => {
  const { devbox, laptop } = await two(t);
  const said = await pairUp(devbox, laptop, ['y', 'y', '']);
  assert.deepStrictEqual([said.host.code, said.guest.code], [0, 0], `${said.host.error} ${said.guest.error}`);
  const [there, here] = [said.host, said.guest].map((r) => NUMBER.exec(r.stdout)?.[0]);
  assert.ok(there && there === here, 'the same number on both');
  assert.match(said.host.asked[0], new RegExp(`Does laptop show ${there}\\?`));
  assert.match(said.host.stdout, /\[x\] list .*\n.*\[x\] read .*passwords and keys too\n.*\[x\] message/);
  assert.match(
    said.host.stdout,
    /laptop may now ask this machine: list, read, message\.\nOnly in this direction: this machine may not ask laptop/,
  );
  assert.match(
    said.guest.stdout,
    /This machine may now ask devbox: list, read, message\.\nOnly in this direction: devbox may not ask/,
  );

  assert.match((await laptop.run(['ls'])).stdout, /^devbox +payments +aaaa0001 /m);
  const { hosts, sessions } = JSON.parse((await laptop.run(['ls', '--json'])).stdout);
  assert.deepStrictEqual(
    hosts.map((h: { host: string; way: string }) => [h.host, h.way]),
    [
      ['laptop', 'here'],
      ['devbox', 'link'],
    ],
  );
  assert.strictEqual(sessions[0].key, `devbox/default/${PAYMENTS.sessionId}`);
  assert.strictEqual((await laptop.run(['peek', 'payments'])).code, 0);
  assert.strictEqual((await laptop.run(['wait', sessions[0].key])).code, 0);
  const stop = await laptop.run(['stop', 'payments']);
  assert.deepStrictEqual([stop.code, stop.error?.code], [4, 'refused']);
  assert.match(stop.error?.message ?? '', /look and send messages, and nothing else yet/);
  assert.strictEqual(laptop.ssh.length, 0);

  // One way only.
  assert.deepStrictEqual(readPeers(laptop.folders.gate), []);
  assert.match(
    (await laptop.run(['link'])).stdout,
    /Nobody may ask this machine\.[^]*This machine may ask:\n {2}devbox {2}list, read, message\n$/,
  );
  assert.match(
    (await devbox.run(['link'])).stdout,
    /May ask this machine:\n {2}laptop {2}list, read, message; last asked 0m ago, \w+.*: done\n\nThis machine may ask nobody/,
  );
  assert.strictEqual(JSON.parse((await devbox.run(['ls', '--json'])).stdout).hosts.length, 1);
});

test('a machine of somebody else starts with looking only, and more or less counts at once', async (t) => {
  const { devbox, laptop } = await two(t);
  const said = await pairUp(devbox, laptop, ['yes', '', '']);
  assert.match(said.host.stdout, /\[x\] list .*\n.*\[ \] read .*\n.*\[ \] message/);
  assert.match(said.guest.stdout, /may now ask devbox: list\.\n/);
  const no = await laptop.run(['summary', 'payments']);
  assert.match(no.error?.message ?? '', /devbox: that machine does not allow this one to read/);
  assert.match(
    (await devbox.run(['link', 'allow', 'laptop', 'read,list'])).stdout,
    /^laptop may now ask this machine: read, list, on every account/,
  );
  assert.strictEqual((await laptop.run(['summary', 'payments'])).code, 0);
  await laptop.run(['check']);
  assert.deepStrictEqual(readMachines(laptop.folders.machines)[0].rights, ['read', 'list']);
  await devbox.run(['link', 'allow', 'laptop', 'list', '--account', 'default']);
  assert.deepStrictEqual(readPeers(devbox.folders.gate)[0].accounts, ['default']);
  await devbox.run(['link', 'allow', 'laptop', 'list,message']);
  assert.deepStrictEqual(
    readPeers(devbox.folders.gate)[0].accounts,
    ['default'],
    'a limit stays until it is taken away',
  );
  assert.strictEqual((await laptop.run(['summary', 'payments'])).code, 4);
  for (const wrong of [
    ['link', 'allow', 'laptop', 'steer'],
    ['link', 'allow', 'laptop', ''],
    ['link', 'allow', 'laptop', 'list', '--account', 'nope'],
    ['link', 'allow', 'nobody', 'list'],
  ])
    assert.notStrictEqual((await devbox.run(wrong)).code, 0, wrong.join(' '));
});

test('the ticks can be changed before anything is allowed, and a no is a no at every question', async (t) => {
  const { devbox, laptop } = await two(t);
  for (const answers of [['n'], ['y', 'y', 'n'], ['y', 'n', '1', ''], ['']]) {
    const said = await pairUp(devbox, laptop, answers);
    assert.deepStrictEqual([said.host.code, said.guest.code], [4, 4], answers.join());
    assert.match(said.guest.error?.message ?? '', /the person there said no/);
    assert.deepStrictEqual([readPeers(devbox.folders.gate), readMachines(laptop.folders.machines)], [[], []]);
  }
  const said = await pairUp(devbox, laptop, ['y', 'y', '2 3', '3', '']);
  assert.match(said.guest.stdout, /may now ask devbox: list, message\./);
});

test('programs pair with lines of JSON and a yes', async (t) => {
  const { devbox, laptop } = await two(t);
  const shown: string[] = [];
  const inviting = devbox.run(['pair', '--allow', 'list', '--json'], [], { ask: () => 'yes' }, shown);
  while (!shown.length) await new Promise((r) => setTimeout(r, 5));
  const { event, text } = JSON.parse(shown[0]);
  assert.strictEqual(event, 'invitation');
  const guest = await laptop.run(['pair', text, '--json']);
  const events = (s: string) =>
    s
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
  const [invitation, asking, paired] = events((await inviting).stdout);
  const [number, done] = events(guest.stdout);
  assert.ok(Date.parse(invitation.until) > Date.now());
  assert.deepStrictEqual(
    [asking.event, asking.name, asking.key, asking.number],
    ['asking', 'laptop', laptop.key, number.number],
  );
  assert.deepStrictEqual(
    [paired.event, paired.rights, paired.way, done.way, done.name],
    ['paired', ['list'], 'in', 'out', 'devbox'],
  );
});

test('taking back: at once, on either side, and the other one is told when it can be', async (t) => {
  const { devbox, laptop } = await two(t);
  await pairUp(devbox, laptop, ['y', 'y', '']);
  assert.match((await devbox.run(['unpair', 'laptop'])).stdout, /laptop may not ask this machine any more/);
  assert.match(
    (await laptop.run(['ls'])).stdout,
    /devbox: (failed|unreachable) \((that machine does not know this one|it refuses this machine)/,
  );
  assert.match(
    (await laptop.run(['unpair', 'devbox'])).stdout,
    /asks devbox for nothing any more\. devbox could not be told/,
  );
  assert.strictEqual((await laptop.run(['unpair', 'devbox'])).code, 5);

  await pairUp(devbox, laptop, ['y', 'y', '']);
  assert.match((await laptop.run(['unpair', 'devbox'])).stdout, /devbox has taken it off its list/);
  assert.deepStrictEqual([readPeers(devbox.folders.gate), readMachines(laptop.folders.machines)], [[], []]);
});

test('what another machine or a pasted text says does not steer the terminal, nor look like a line of ours', async (t) => {
  const escape = '\x1b]52;c;eA==\x07\x1b[2J';
  const { devbox, laptop } = await two(t);
  const text = invitationText({ key: devbox.key, code: newCode(), relay: `https://relay.example/${escape}` });
  const pasted = await laptop.run(['pair', text]);
  assert.match(pasted.stdout, /through the relay https:\/\/relay\.example\/\.\.\./);

  await pairUp(devbox, laptop, ['y', 'y', '']);
  const link = linkWay(laptop.folders.gate, () => {});
  const road = () => link.open(readMachines(laptop.folders.machines)[0]);
  const talk = await openTalk({ key: devbox.key, open: road }, talking(loadKey(laptop.folders.gate)), 5000);
  await talk.send('may', {});
  await talk.next();
  talk.close();
  const other = await openTalk({ key: devbox.key, open: road }, talking(loadKey(laptop.folders.gate)), 5000);
  await other.send(`x: done\n  backup  list${escape}`, {});
  assert.strictEqual((await other.next())?.ok, false);
  other.close();
  let status = '';
  while (!status.includes('unknown')) status = (await devbox.run(['link'])).stdout;
  assert.match(status, /^ {2}laptop {2}list, read, message; last asked .*, x: done backup list: unknown$/m);

  const picking = await laptop.run(['open'], [''], {
    link: {
      ...link,
      client: () => ({ ...link.client(), call: async () => ({ ok: false, error: escape, code: 'failed' }) }),
    },
  });
  assert.match(picking.stdout, /devbox: failed \(\)/);
  for (const { stdout } of [pasted, picking]) assert.ok(!/[\x07\x1b]/.test(stdout), JSON.stringify(stdout));
});

test('a machine that did not ask for a month may ask again once the person allows it anew', async (t) => {
  const { devbox, laptop } = await two(t);
  await pairUp(devbox, laptop, ['y', 'y', '']);
  const month = Date.now() - 40 * 86400000;
  savePeer(devbox.folders.gate, { ...readPeers(devbox.folders.gate)[0], added: month });
  fs.rmSync(path.join(devbox.folders.gate, 'seen.json'), { force: true });
  assert.match((await devbox.run(['link'])).stdout, /did not ask for 30 days/);
  assert.match((await laptop.run(['ls'])).stdout, /devbox: failed \(that machine does not know this one/);
  assert.match(
    (await devbox.run(['link', 'allow', 'laptop', 'list'])).stdout,
    /^laptop may now ask this machine: list/,
  );
  assert.match((await laptop.run(['ls'])).stdout, /payments/);
});

test('only the owner can read who is paired, whatever is written first', { skip: WINDOWS }, async (t) => {
  const before = process.umask(0o022);
  t.after(() => process.umask(before));
  const { devbox, laptop } = await two(t);
  const base = path.dirname(laptop.folders.gate);
  await laptop.stop();
  fs.chmodSync(base, 0o755); // as an earlier version may have left it
  const road = async () => Promise.reject(new Error('no road'));
  await laptop.run(['link', 'on'], ['y'], { road: async () => ({ version: 1, openRoad: road }) });
  assert.strictEqual(fs.statSync(base).mode & 0o777, 0o700);
  await laptop.again();
  await pairUp(devbox, laptop, ['y', 'y', '']);
  await laptop.run(['ls']);
  const files = [
    path.join(base, 'agreed.json'),
    laptop.folders.machines,
    ...['peers.json', 'seen.json', 'calls.log', 'key.json'].map((f) => path.join(devbox.folders.gate, f)),
  ];
  assert.deepStrictEqual(
    files.map((f) => [path.basename(f), (fs.statSync(f).mode & 0o777).toString(8)]),
    files.map((f) => [path.basename(f), '600']),
  );
});

test('taking back a machine by either of its two names takes back all of it', async (t) => {
  for (const name of ['lap', 'laptop']) {
    const { devbox, laptop } = await two(t, {}, { config: { hosts: [{ name: 'lap', ssh: 'lap' }] } });
    await pairUp(devbox, laptop, ['y', 'y', '']);
    await pairUp(laptop, devbox, ['y', 'y', '']);
    changeMachines(devbox.folders.machines, (all) => all.map((m) => ({ ...m, host: 'lap' })));
    const status = (await devbox.run(['link'])).stdout;
    assert.match(status, / {2}laptop {2}list, read, message;[^]* {2}lap {2}list, read, message; ssh for the rest/);

    const said = await devbox.run(['unpair', name]);
    assert.match(said.stdout, /may not ask this machine any more[^]*asks laptop for nothing any more/, name);
    assert.deepStrictEqual(readPeers(devbox.folders.gate), [], name);
    assert.deepStrictEqual(readMachines(devbox.folders.machines), [], name);
    assert.deepStrictEqual(readPeers(laptop.folders.gate), [], 'and the other one was told');
  }
});

test('one machine by two ways is one row: the link for what it may, ssh for the rest, and never one for the other', async (t) => {
  const sshDevbox: { key?: string } = {};
  const answer = (req: Arrived): unknown => {
    const session = row({
      id: PAYMENTS.id,
      sessionId: PAYMENTS.sessionId,
      name: 'over ssh',
      key: `default/${PAYMENTS.sessionId}`,
    });
    const target = { session, root: { account: 'default', dir: '/x' }, home: '/x' };
    if (req.op === 'check')
      return {
        ok: true,
        result: { harnesses: [], accounts: [], config: null, state: '/x', link: sshDevbox.key ?? null },
      };
    if (req.op === 'stop') return { ok: true, result: { ...target, stopped: true } };
    if (req.op === 'list') return { ok: true, result: { home: '/x', roots: [], errors: [], sessions: [session] } };
    return { ok: false, error: `not over ssh: ${req.op}`, code: 'failed' };
  };
  const { devbox, laptop, net } = await two(t, {
    config: { hosts: [{ name: 'hub', ssh: 'hub' }] },
    ssh: { hub: answer },
  });
  const names = async (...more: string[]) =>
    JSON.parse((await laptop.run(['ls', '--json', ...more])).stdout).sessions.map(
      (s: { host: string; name: string }) => [s.host, s.name],
    );

  // The host has another key: two machines, whatever they are called.
  sshDevbox.key = laptop.key;
  await pairUp(devbox, laptop, ['y', 'y', '']);
  assert.deepStrictEqual(await names(), [
    ['hub', 'over ssh'],
    ['devbox', 'payments'],
  ]);
  // It has the same key: one.
  sshDevbox.key = devbox.key;
  assert.match((await laptop.run(['check'])).stdout, /hub/);
  assert.deepStrictEqual(await names(), [['hub', 'payments']]);
  assert.deepStrictEqual(await names('--ssh'), [['hub', 'over ssh']]);

  laptop.ssh.length = 0;
  assert.match((await laptop.run(['stop', 'payments'])).stdout, /^stopped over ssh/);
  assert.deepStrictEqual(
    laptop.ssh.map((c) => c.req.op),
    ['stop'],
  );

  // The link fails: that is said, and ssh is not used in its place.
  await devbox.stop();
  net.cut();
  laptop.ssh.length = 0;
  const lost = await laptop.run(['peek', 'payments', '--host', 'hub']);
  assert.match(lost.error?.message ?? '', /This was over the link; --ssh asks hub over ssh/);
  assert.match((await laptop.run(['ls'])).stdout, /hub: unreachable/);
  assert.strictEqual(laptop.ssh.length, 0);
});

test('a name in the config is not enough to be taken for the paired machine', async (t) => {
  const { devbox, laptop } = await two(t, { config: { hosts: [{ name: 'devbox', ssh: 'elsewhere' }] } });
  await pairUp(devbox, laptop, ['y', 'y', '']);
  const { hosts } = JSON.parse((await laptop.run(['ls', '--json'])).stdout);
  assert.deepStrictEqual(
    hosts.map((h: { host: string; way: string; reachable: boolean }) => [h.host, h.way, h.reachable]),
    [
      ['laptop', 'here', true],
      ['devbox', 'ssh', false],
      ['devbox-2', 'link', true],
    ],
  );
});

test('a host that gets the name of a paired machine later is still another one', async (t) => {
  const { devbox, laptop } = await two(t);
  await pairUp(devbox, laptop, ['y', 'y', '']);
  laptop.deps.config = { hosts: [{ name: 'devbox', ssh: 'elsewhere' }] };
  const { hosts } = JSON.parse((await laptop.run(['ls', '--json'])).stdout);
  assert.deepStrictEqual(
    hosts.map((h: { host: string; way: string }) => [h.host, h.way]),
    [
      ['laptop', 'here'],
      ['devbox', 'ssh'],
    ],
  );
});

test('a key that two hosts claim belongs to neither', async (t) => {
  const claimed: { key?: string } = {};
  const answer = () => ({
    ok: true,
    result: { harnesses: [], accounts: [], config: null, state: '/x', link: claimed.key ?? null },
  });
  const hosts = [{ name: 'one' }, { name: 'two' }];
  const { devbox, laptop } = await two(t, { config: { hosts }, ssh: { one: answer, two: answer } });
  claimed.key = devbox.key;
  await pairUp(devbox, laptop, ['y', 'y', '']);
  assert.deepStrictEqual(
    readMachines(laptop.folders.machines).map((m) => [m.name, m.host]),
    [['devbox', null]],
  );
});

test('a message goes over the link, says so, and claims no way to answer', async (t) => {
  const { devbox, laptop } = await two(t);
  const base = path.join(devbox.home, '.claude');
  const inbox = socketPath(devbox.home);
  writeKey(base, 21, inbox, 'key');
  write(path.join(base, 'sessions/21.json'), {
    pid: 21,
    kind: 'bg',
    jobId: PAYMENTS.id,
    sessionId: PAYMENTS.sessionId,
    messagingSocketPath: inbox,
    peerProtocol: 1,
  });
  const got: string[] = [];
  const server = net.createServer((c) => c.on('data', (d) => got.push(String(d))));
  await new Promise<void>((resolve) => server.listen(inbox, resolve));
  t.after(() => server.close());
  await pairUp(devbox, laptop, ['y', 'y', '']);
  const sent = JSON.parse((await laptop.run(['send', 'payments', 'the build', 'is green', '--json'])).stdout);
  assert.deepStrictEqual(
    [sent.ok, sent.session.name, sent.from, sent.fromMode, sent.replyHint, sent.notes.length],
    [true, 'payments', null, null, null, 1],
  );
  assert.match(
    got.join(''),
    /the build is green[^]*This came from another machine, laptop, and not from the person here/,
  );
  assert.strictEqual(laptop.ssh.length, 0);
  // The gate writes a call down once it is over, which is a moment after its answer.
  const last = async () => JSON.parse((await devbox.run(['link', '--json'])).stdout).peers[0].last;
  while ((await last()).op !== 'message') await new Promise((r) => setTimeout(r, 10));
  assert.deepStrictEqual([(await last()).about, (await last()).outcome], [`default/${PAYMENTS.sessionId}`, 'done']);
  const long = await laptop.run(['send', 'payments', 'x'.repeat(300000)]);
  assert.deepStrictEqual(
    [long.error?.code, long.error?.message],
    ['usage', 'devbox: that is too long to send over the link'],
  );
});

test('watch follows a paired machine, and again after the way broke off', async (t) => {
  const { devbox, laptop, net } = await two(t);
  await pairUp(devbox, laptop, ['y', 'y', '']);
  const shown: string[] = [];
  const events = () =>
    shown
      .map((l) => JSON.parse(l))
      .filter((e) => e.host === 'devbox' || e.session?.host === 'devbox')
      .map((e) => e.event);
  let left = 40;
  const watching = laptop.run(
    ['watch', '--host', 'devbox'],
    [],
    { wait: () => new Promise((r) => setTimeout(() => r(left-- > 0), 20)) },
    shown,
  );
  const until = async (n: number) => {
    while (events().length < n) await new Promise((r) => setTimeout(r, 5));
  };
  await until(1);
  net.cut();
  await until(3);
  assert.deepStrictEqual(
    events().slice(0, 3),
    ['added', 'host', 'host'],
    'gone, and back, and the session was never removed',
  );
  left = 0;
  await devbox.stop();
  net.cut();
  assert.strictEqual((await watching).code, 0);
});

test('without the server, in a session and without a terminal: a clear no', async (t) => {
  const { devbox, laptop } = await two(t);
  const ID = PAYMENTS.sessionId;
  for (const line of [['pair'], ['pair', 'x'], ['link', 'on'], ['link', 'run'], ['link', 'allow', 'laptop', 'list']]) {
    const r = await devbox.run(line, ['y'], { env: { CLAUDE_CODE_SESSION_ID: ID } });
    assert.deepStrictEqual([r.code, r.asked], [4, []], line.join(' '));
    assert.match(r.error?.message ?? '', /a session cannot use it/);
  }
  assert.match((await devbox.run(['pair'])).error?.message ?? '', /it needs a terminal, or --allow/);
  assert.match((await laptop.run(['pair', 'agents-pair-1.half'])).error?.message ?? '', /only a part of the text/);
  await devbox.stop();
  assert.match(
    (await devbox.run(['pair'], ['y'])).error?.message ?? '',
    /the link is not running on this machine; agents link on/,
  );
  assert.match((await devbox.run(['link'])).stdout, /^link +off; agents link on starts it/);
});

test(
  'switching it on says once what that means, and only then sets it up',
  { skip: WINDOWS && 'there is no service for it' },
  async (t) => {
    const net = network();
    const devbox = await machine(t, net, 'devbox');
    await devbox.stop();
    const ran: string[] = [];
    const { exec } = devbox.deps;
    assert.ok(exec);
    devbox.deps.exec = (bin, args, opts) => {
      if (!/(systemctl|loginctl)$/.test(bin)) return exec(bin, args, opts);
      ran.push(args.filter((a) => a !== '--user').join(' '));
      if (args.includes('restart')) void devbox.stop().then(devbox.again);
      return { code: 0, stdout: 'yes\n', stderr: '' };
    };
    const road = async () => ({ version: 1 as const, openRoad: net.openRoad });
    const unit = path.join(devbox.home, '.config/systemd/user/decurion-link.service');

    const no = await devbox.run(['link', 'on'], ['n'], { road });
    assert.deepStrictEqual([no.code, ran, fs.existsSync(unit)], [4, [], false]);
    for (const what of [
      /UDP port and asks your router/,
      /free relays of the makers of iroh/,
      /A relay sees .* It cannot read/,
      /published at dns\.iroh\.link/,
      /Nobody gets in before you have said yes/,
      /Every program that runs as you/,
    ])
      assert.match(no.stdout, what);
    const quiet = await devbox.run(['link', 'on'], [], { road });
    assert.match(quiet.error?.message ?? '', /this needs a yes first/);

    const on = await devbox.run(['link', 'on'], ['y'], { road });
    assert.strictEqual(on.code, 0, on.error?.message);
    assert.match(on.stdout, /the link is on, and starts again at every boot/);
    assert.match(fs.readFileSync(unit, 'utf8'), /ExecStart="[^"]+" "[^"]+agents\.js" link run\nRestart=always/);
    assert.ok(ran.includes('restart decurion-link.service'));
    const again = await devbox.run(['link', 'on'], [], { road });
    assert.deepStrictEqual([again.code, again.asked], [0, []], 'said once');
    devbox.deps.config = { link: { relay: 'https://relay.example' } };
    const other = await devbox.run(['link', 'on'], ['n'], { road });
    assert.match(
      other.stdout,
      /through the relay https:\/\/relay\.example [^]*Nothing about this machine is published/,
    );

    await devbox.stop();
    assert.match((await devbox.run(['link', 'off'])).stdout, /^off\. Nobody can reach this machine/);
    assert.strictEqual(fs.existsSync(unit), false);
    const missing = await devbox.run(['link', 'on'], ['y'], {
      road: () => Promise.reject(new Error('npm install -g x')),
    });
    assert.deepStrictEqual([missing.error?.message, missing.asked], ['npm install -g x', []]);
  },
);

test('a lock that was left behind before the clock was put back holds nothing up', async (t) => {
  const file = path.join(tmpHome(t), 'machines.json');
  write(`${file}.lock`, '');
  const later = new Date(Date.now() + 86400000);
  fs.utimesSync(`${file}.lock`, later, later);
  const files = pathToFileURL(path.join(import.meta.dirname, '../src/util/files.ts')).href;
  const code = `import { withLock } from ${JSON.stringify(files)}; withLock(${JSON.stringify(file)}, () => console.log('done'));`;
  const r = cp.spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 20000 });
  assert.strictEqual(r.stdout, 'done\n', r.stderr);
  assert.ok(!fs.existsSync(`${file}.lock`));
});
