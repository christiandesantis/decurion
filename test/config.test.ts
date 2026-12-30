import test from 'node:test';
import assert from 'node:assert';
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as host from './parts.ts';
import * as fleet from './parts.ts';
import type { Failure } from '../src/util/errors.ts';
import type { Env } from '../src/util/programs.ts';
import { NODE, WINDOWS, tmpHome, write, hostDeps } from './helpers.ts';

const HOME = path.resolve('/home/sam');
const check = (raw: unknown) => host.checkConfig(raw, HOME);

test('no config file means the defaults: one account, this machine, nothing switched on', async (t) => {
  const home = tmpHome(t);
  assert.deepStrictEqual(host.loadConfig(home, {}), {
    remoteControl: false,
    claude: null,
    codex: null,
    projectsRoot: home,
    defaultFolder: null,
    defaultAccount: 'default',
    accounts: [],
    hosts: [],
    autoDoneAfterDays: null,
    relay: null,
  });
});

test('a full config is read, with ~ as the home folder', async () => {
  assert.deepStrictEqual(
    check({
      remoteControl: true,
      claude: '~/bin/my-claude',
      projectsRoot: '~/code',
      defaultFolder: '~/scratch',
      defaultAccount: 'mine',
      accounts: [{ name: 'work', configDir: '~/.claude-work', folders: ['~/client', '/srv/client'] }],
      hosts: [
        { name: 'devbox', ssh: 'sam@devbox.lan', flag: 'd', hostnames: ['DEVBOX-VM'] },
        { name: 'hub' },
        { name: 'laptop', away: true },
        { name: 'tablet', reports: '~/reports/tablet.json' },
      ],
      autoDoneAfterDays: 30,
      link: { relay: 'https://relay.example' },
    }),
    {
      remoteControl: true,
      claude: path.resolve('/home/sam/bin/my-claude'),
      codex: null,
      projectsRoot: path.resolve('/home/sam/code'),
      defaultFolder: path.resolve('/home/sam/scratch'),
      defaultAccount: 'mine',
      accounts: [
        {
          name: 'work',
          harness: 'claude',
          configDir: path.resolve('/home/sam/.claude-work'),
          folders: [path.resolve('/home/sam/client'), path.resolve('/srv/client')],
        },
      ],
      hosts: [
        { name: 'devbox', ssh: 'sam@devbox.lan', flag: 'd', hostnames: ['DEVBOX-VM'], away: false, reports: null },
        { name: 'hub', ssh: 'hub', flag: null, hostnames: [], away: false, reports: null },
        { name: 'laptop', ssh: 'laptop', flag: null, hostnames: [], away: true, reports: null },
        {
          name: 'tablet',
          ssh: 'tablet',
          flag: null,
          hostnames: [],
          away: false,
          reports: path.resolve('/home/sam/reports/tablet.json'),
        },
      ],
      autoDoneAfterDays: 30,
      relay: 'https://relay.example',
    },
  );
});

test('the file is AGENTS_CONFIG, else in XDG_CONFIG_HOME, else in ~/.config', async (t) => {
  assert.strictEqual(host.configPath(HOME, {}, 'linux'), path.join(HOME, '.config/decurion/config.json'));
  assert.strictEqual(host.configPath(HOME, { XDG_CONFIG_HOME: '/x' }), path.join('/x/decurion/config.json'));
  const home = tmpHome(t);
  const file = path.join(home, 'mine.json');
  write(file, { remoteControl: true });
  assert.strictEqual(host.context(hostDeps(home, { env: { AGENTS_CONFIG: file } })).config.remoteControl, true);
  assert.throws(
    () => host.loadConfig(home, { AGENTS_CONFIG: path.join(home, 'none.json') }),
    (e: Failure) => e.code === 'config' && e.message.includes('none.json cannot be read (ENOENT)'),
  );
});

test('a bad config is refused, naming the file and the key', async (t) => {
  const home = tmpHome(t);
  const file = host.configPath(home, {});
  write(file, { remotecontrol: true });
  assert.throws(
    () => host.loadConfig(home, {}),
    (e: Failure) =>
      e.code === 'config' && e.message.startsWith(`${file}: `) && e.message.includes('unknown key "remotecontrol"'),
  );
  fs.writeFileSync(file, '{ "hosts": [');
  assert.throws(() => host.loadConfig(home, {}), /config\.json is not valid JSON/);
  for (const [raw, why] of [
    [[], /must be an object/],
    [{ remoteControl: 'yes' }, /"remoteControl" must be true or false/],
    [{ projectsRoot: 'code' }, /"projectsRoot" must be a folder path/],
    [{ autoDoneAfterDays: 0 }, /"autoDoneAfterDays"/],
    [{ accounts: {} }, /"accounts" must be a list/],
    [{ accounts: [{ name: 'work' }] }, /accounts\[0\]\.configDir must be a folder path/],
    [{ accounts: [{ name: '../x', configDir: '/x' }] }, /accounts\[0\] needs a "name"/],
    [{ accounts: [{ name: 'default', configDir: '/x' }] }, /kept for the default account/],
    [
      {
        accounts: [
          { name: 'a', configDir: '/x' },
          { name: 'a', configDir: '/y' },
        ],
      },
      /used twice/,
    ],
    [{ hosts: [{ name: 'Devbox' }] }, /hosts\[0\] needs a "name" of lower-case/],
    [{ hosts: [{ name: 'a' }, { name: 'a' }] }, /listed twice/],
    [{ hosts: [{ name: 'a', flag: 'n' }] }, /free single letter/],
    [
      {
        hosts: [
          { name: 'a', flag: 'x' },
          { name: 'b', flag: 'x' },
        ],
      },
      /free single letter/,
    ],
    [{ hosts: [{ name: 'a', ssh: '-oProxyCommand=x' }] }, /must be an ssh destination/],
    [{ hosts: [{ name: 'a', port: 22 }] }, /unknown key "port"/],
    [{ claude: 'claude' }, /"claude" must be a path/],
    [{ defaultFolder: 'scratch' }, /"defaultFolder" must be a folder path/],
    [{ defaultAccount: 'my own' }, /"defaultAccount" must be a name/],
    [{ defaultAccount: 'work', accounts: [{ name: 'work', configDir: '/x' }] }, /kept for the default account/],
    [{ defaultAccount: 'mine', accounts: [{ name: 'default', configDir: '/x' }] }, /kept for the default account/],
    [{ hosts: [{ name: 'a', away: 'often' }] }, /hosts\[0\]\.away must be true or false/],
    [{ hosts: [{ name: 'a', reports: 'a.json' }] }, /hosts\[0\]\.reports must be a path/],
    [{ hosts: [{ name: 'a', reports: '/a.json', ssh: 'a.lan' }] }, /only reports, so it takes no ssh/],
  ])
    assert.throws(() => check(raw), why, JSON.stringify(raw));
});

test('hosts: names, prefixes, letters, this machine by its hostname, and its ssh destination', async () => {
  const { hosts } = check({
    hosts: [
      { name: 'hub', flag: 'r' },
      { name: 'devbox', flag: 'd', ssh: 'dev.lan', hostnames: ['DEV-VM'] },
      { name: 'devbox-two' },
    ],
  });
  const f = { hosts, here: 'laptop' };
  assert.deepStrictEqual(fleet.hostOrder(f), ['laptop', 'hub', 'devbox', 'devbox-two']);
  assert.deepStrictEqual(fleet.hostOrder({ hosts, here: 'devbox' }), ['devbox', 'hub', 'devbox-two']);
  assert.strictEqual(fleet.pickHost({}, f), null);
  assert.strictEqual(fleet.pickHost({ letters: ['r'] }, f), 'hub');
  assert.strictEqual(fleet.pickHost({ host: 'devbox' }, f), 'devbox');
  assert.strictEqual(fleet.pickHost({ host: 'devbox-t' }, f), 'devbox-two');
  assert.strictEqual(fleet.pickHost({ host: 'laptop' }, f), 'laptop');
  assert.throws(
    () => fleet.pickHost({ host: 'dev' }, f),
    /unknown host "dev"; hosts are laptop, hub, devbox, devbox-two/,
  );
  assert.throws(() => fleet.pickHost({ letters: ['r', 'd'] }, f), /use -r or -d, not both/);
  assert.throws(() => fleet.pickHost({ letters: ['r'], host: 'hub' }, f), /use --host or -r, not both/);
  assert.deepStrictEqual(
    ['laptop', 'hub', 'devbox-two'].map((n) => fleet.hostFlag(n, f)),
    ['', '-r', '--host devbox-two'],
  );
  assert.strictEqual(fleet.thisHost(hosts, { env: {}, hostname: 'dev-vm.local' }), 'devbox');
  assert.strictEqual(fleet.thisHost(hosts, { env: {}, hostname: 'Elsewhere.lan' }), 'elsewhere');
  assert.strictEqual(fleet.thisHost(hosts, { env: { AGENTS_HOST: 'hub' }, hostname: 'x' }), 'hub');
  const aliases: string[] = [];
  await fleet.run(
    'devbox',
    { op: 'list' },
    {
      ...f,
      ssh: async (alias) => {
        aliases.push(alias);
        return { code: 255, stdout: '', stderr: 'down' };
      },
    },
  );
  assert.deepStrictEqual(aliases, ['dev.lan']);
});

test(
  'the remote command finds node without a login shell, and what is sent along answers there with nothing installed',
  { skip: WINDOWS && 'another host answers with sh' },
  (t) => {
    const home = tmpHome(t);
    const b64 = Buffer.from(JSON.stringify({ op: 'nope' })).toString('base64');
    const command = fleet.remoteCommand(b64);
    assert.match(command, /\/opt\/homebrew\/bin\/node/);
    const r = cp.spawnSync('/bin/sh', ['-c', command], {
      input: fleet.bundle(),
      encoding: 'utf8',
      cwd: home,
      env: { HOME: home, PATH: path.dirname(NODE) },
    });
    assert.deepStrictEqual(
      JSON.parse(r.stdout.trim()),
      { ok: false, error: 'unknown operation nope', code: 'usage' },
      r.stderr,
    );
  },
);

test(
  'claude is AGENTS_CLAUDE_BIN, else the one in the config, else the first on PATH, else where the installer puts it, else the bare name',
  { skip: WINDOWS && 'see windows.test.ts' },
  (t) => {
    const home = tmpHome(t);
    const bin = (env: Env) => host.context({ home, env, config: {} }).programs.claude;
    const make = (p: string) => {
      write(p, '');
      fs.chmodSync(p, 0o755);
      return p;
    };
    assert.strictEqual(host.findBin('claude', { PATH: '' }, [path.join(home, 'none')]), 'claude');
    const local = make(path.join(home, '.local/bin/claude'));
    assert.strictEqual(bin({ PATH: '' }), local);
    const first = make(path.join(home, 'tools/claude'));
    assert.strictEqual(bin({ PATH: `relative:${path.join(home, 'none')}:${path.join(home, 'tools')}` }), first);
    assert.strictEqual(bin({ PATH: path.join(home, 'tools'), AGENTS_CLAUDE_BIN: '/opt/claude' }), '/opt/claude');
    const named = (env: Env) => host.context({ home, env, config: { claude: '~/bin/claude' } }).programs.claude;
    assert.deepStrictEqual(
      [named({ PATH: path.join(home, 'tools') }), named({ AGENTS_CLAUDE_BIN: '/opt/claude' })],
      [path.join(home, 'bin/claude'), '/opt/claude'],
      'the config names it for a shell over ssh, which gets no variables',
    );
  },
);

test('versions compare by number', async () => {
  assert.deepStrictEqual(
    [
      ['2.1.299', '2.1.299'],
      ['2.1.300', '2.1.299'],
      ['2.1.99', '2.1.299'],
      ['3.0.0', '2.1.299'],
      ['2.0.999', '2.1.0'],
    ].map(([a, b]) => host.olderThan(a, b)),
    [false, false, true, false, true],
  );
});

test('an account of Codex is named in the config, and its folder is the usual one unless it says so', async () => {
  const accounts = (list: unknown) => check({ accounts: list }).accounts.map((a) => [a.name, a.harness, a.configDir]);
  assert.deepStrictEqual(accounts([{ name: 'codex', harness: 'codex' }]), [
    ['codex', 'codex', path.resolve('/home/sam/.codex')],
  ]);
  assert.deepStrictEqual(accounts([{ name: 'two', harness: 'codex', configDir: '~/.codex-two' }]), [
    ['two', 'codex', path.resolve('/home/sam/.codex-two')],
  ]);
  assert.throws(() => accounts([{ name: 'x', harness: 'other' }]), /harness must be one of claude, codex/);
  assert.throws(() => accounts([{ name: 'x' }]), /configDir/);
});

test("a relay is reached over https, or in plain only by an address of one's own network", () => {
  const relay = (address: unknown) => check({ link: { relay: address } }).relay;
  for (const good of [
    'https://relay.example',
    'https://relay.example:8443',
    'http://192.168.1.4:3340',
    'http://[::1]:3340',
  ])
    assert.strictEqual(relay(good), good);
  for (const bad of [
    'http://relay.example',
    'http://localhost:3340',
    'http://8.8.8.8',
    'https://ada:pw@relay.example',
    'https://relay.example/?token=x',
    'relay.example',
    'file:///etc/passwd',
    '',
    7,
  ])
    assert.throws(() => relay(bad), /"link\.relay"/, String(bad));
  assert.throws(() => check({ link: { relais: 'x' } }), /unknown key "relais"/);
});
