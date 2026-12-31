import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { unitFiles } from '../src/service/systemd.ts';
import type { Env, Exec, Ran } from '../src/util/programs.ts';
import { WINDOWS, tmpHome, write, hostDeps, cli } from './helpers.ts';
import { partOf } from '../src/util/parts.ts';

/** A machine whose systemctl and loginctl are recorded; `answers` gives a call's result by its verb. */
function machine(
  t: TestContext,
  {
    platform = 'linux',
    env = {},
    answers = {},
  }: { platform?: NodeJS.Platform; env?: Env; answers?: Partial<Record<string, Partial<Ran>>> } = {},
) {
  const home = tmpHome(t);
  const calls: string[][] = [];
  const exec: Exec = (bin, args) => {
    calls.push([bin, ...args]);
    return {
      code: 0,
      stdout: '',
      stderr: '',
      ...(answers[bin === 'loginctl' ? 'loginctl' : bin === 'launchctl' ? args[0] : args[1]] ?? {}),
    };
  };
  const deps = { hostDeps: { ...hostDeps(home, { exec, platform, env }), sleep: () => {} } };
  return { home, dir: path.join(home, '.config', 'systemd', 'user'), calls, deps };
}

test(
  'install writes the units, enables them, and says when they only start at login',
  { skip: WINDOWS && 'systemd is Linux only' },
  async (t) => {
    const { dir, calls, deps } = machine(t, { answers: { loginctl: { stdout: 'no\n' } } });
    const r = await cli(['service', 'install'], deps);
    assert.strictEqual(r.code, 0, r.error?.message);
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), [
      'decurion-boot.service',
      'decurion-snapshot.service',
      'decurion-snapshot.timer',
    ]);
    assert.deepStrictEqual(
      calls.filter((c) => c[0] === 'systemctl').map((c) => c.slice(2).join(' ')),
      ['show-environment', 'daemon-reload', 'enable decurion-boot.service', 'enable --now decurion-snapshot.timer'],
    );
    assert.match(r.stdout, /loginctl enable-linger/);
    const boot = fs.readFileSync(path.join(dir, 'decurion-boot.service'), 'utf8');
    assert.ok(boot.includes(`ExecStart="${process.execPath}" "${partOf('agents.js')}" boot\n`));
    assert.ok(boot.includes('Environment="PATH=/usr/bin"\n'));
  },
);

test('unit values are quoted for systemd', async () => {
  const files = unitFiles({
    node: '/opt/my node/bin/node',
    script: '/x/$y/100%/agents.js',
    env: { PATH: '/a "b"\\c:/50%', AGENTS_CONFIG: 'two\nlines', SECRET: 'never' },
  });
  const text = files['decurion-snapshot.service'];
  assert.ok(text.includes('ExecStart="/opt/my node/bin/node" "/x/$$y/100%%/agents.js" snapshot\n'), text);
  assert.ok(text.includes('Environment="PATH=/a \\"b\\"\\\\c:/50%%"\n'), text);
  assert.ok(!/AGENTS_CONFIG|SECRET/.test(text));
});

test('install --dry-run shows the units and writes nothing', async (t) => {
  const { dir, calls, deps } = machine(t);
  const r = await cli(['service', 'install', '--dry-run'], deps);
  assert.match(
    r.stdout,
    /# .*decurion-boot\.service\n\[Unit\][^]*OnUnitActiveSec=5min[^]*\(dry run: nothing written\)\n$/,
  );
  assert.ok(!fs.existsSync(dir));
  assert.deepStrictEqual(calls, []);
});

test('refused where there is no systemd: another system, or no user manager', async (t) => {
  let r = await cli(['service', 'install'], machine(t, { platform: 'freebsd' }).deps);
  assert.deepStrictEqual([r.code, r.error?.code], [4, 'refused']);
  assert.ok(r.error);
  assert.match(r.error.message, /Linux and macOS.*agents boot/);
  r = await cli(['service', 'install', '--dry-run'], machine(t, { platform: 'win32' }).deps);
  assert.deepStrictEqual([r.code, r.error?.code], [4, 'refused'], 'units are no plan for Windows');
  const none = machine(t, {
    answers: { 'show-environment': { code: 1, stderr: 'Failed to connect to bus: No medium found\n' } },
  });
  r = await cli(['service', 'install'], none.deps);
  assert.ok(r.error);
  assert.match(r.error.message, /no systemd user manager answers here: Failed to connect to bus/);
  assert.ok(!fs.existsSync(none.dir));
});

test('status and uninstall', { skip: WINDOWS && 'systemd is Linux only' }, async (t) => {
  const { home, dir, calls, deps } = machine(t, {
    answers: { 'is-enabled': { stdout: 'enabled\n' }, loginctl: { stdout: 'yes\n' } },
  });
  assert.match(
    (await cli(['service'], deps)).stdout,
    /decurion-boot\.service\s+not installed\n.*not installed\nlast snapshot none yet\n$/,
  );
  assert.match((await cli(['service', 'uninstall'], deps)).stdout, /^nothing installed/);
  await cli(['service', 'install'], deps);
  write(path.join(home, 'state/running.json'), { savedAt: Date.parse('2026-11-30T10:00:00.000Z'), roots: {} });
  assert.match(
    (await cli(['service', 'status'], deps)).stdout,
    /boot\.service\s+on\n.*timer\s+on\nlast snapshot 2026-11-30 10:00 UTC\n$/,
  );
  calls.length = 0;
  await cli(['service', 'uninstall'], deps);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
  assert.deepStrictEqual(
    calls.map((c) => c.slice(2).join(' ')),
    [
      'show-environment',
      'disable --now decurion-boot.service',
      'disable --now decurion-snapshot.timer',
      'daemon-reload',
    ],
  );
  assert.strictEqual((await cli(['service', 'bogus'], deps)).code, 2);
});

// --- macOS ------------------------------------------------------------------------------------

const onMac = { skip: WINDOWS && 'launchd is macOS only' };
const domain = () => `gui/${process.getuid?.()}`;

test('on macOS install writes two launch agents: one for the next login, one that starts now', onMac, async (t) => {
  const { home, calls, deps } = machine(t, {
    platform: 'darwin',
    env: { PATH: '/opt/my <tools>/bin:/usr/bin', SECRET: 'never' },
  });
  const agents = path.join(home, 'Library', 'LaunchAgents');
  const r = await cli(['service', 'install'], deps);
  assert.strictEqual(r.code, 0, r.error?.message);
  assert.deepStrictEqual(fs.readdirSync(agents).sort(), ['decurion-boot.plist', 'decurion-snapshot.plist']);
  assert.deepStrictEqual(
    calls.map((c) => c.join(' ')),
    [
      `launchctl enable ${domain()}/decurion-boot`,
      `launchctl enable ${domain()}/decurion-snapshot`,
      `launchctl bootout ${domain()}/decurion-snapshot`,
      `launchctl bootstrap ${domain()} ${path.join(agents, 'decurion-snapshot.plist')}`,
    ],
    'boot is left for the next login: loading it would run it now',
  );
  const [boot, snapshot] = ['boot', 'snapshot'].map((n) =>
    fs.readFileSync(path.join(agents, `decurion-${n}.plist`), 'utf8'),
  );
  assert.match(boot, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(boot, /<key>AbandonProcessGroup<\/key>\s*<true\/>/, 'else launchd ends the sessions boot brings back');
  assert.match(snapshot, /<key>StartInterval<\/key>\s*<integer>300<\/integer>/);
  assert.doesNotMatch(snapshot, /RunAtLoad/);
  assert.ok(boot.includes(`<string>${partOf('agents.js')}</string>\n    <string>boot</string>`), boot);
  assert.ok(boot.includes('<key>PATH</key>\n    <string>/opt/my &lt;tools&gt;/bin:/usr/bin</string>'), boot);
  assert.doesNotMatch(boot, /never/);
  assert.match(r.stdout, /next login/);
});

test('on macOS: a dry run, status, uninstall, and a launchd that says no', onMac, async (t) => {
  const { home, calls, deps } = machine(t, {
    platform: 'darwin',
    answers: { 'print-disabled': { stdout: '\t"decurion-boot" => disabled\n' } },
  });
  const agents = path.join(home, 'Library', 'LaunchAgents');
  assert.match(
    (await cli(['service', 'install', '--dry-run'], deps)).stdout,
    /# .*decurion-boot\.plist\n<\?xml[^]*\(dry run: nothing written\)\n$/,
  );
  assert.ok(!fs.existsSync(agents));
  assert.deepStrictEqual(calls, []);
  await cli(['service', 'install'], deps);
  assert.match(
    (await cli(['service', 'status'], deps)).stdout,
    /boot\.plist\s+installed, but not enabled\n.*snapshot\.plist\s+on\nlast snapshot none yet\n$/,
  );
  calls.length = 0;
  assert.match(
    (await cli(['service', 'uninstall'], deps)).stdout,
    /^removed decurion-boot\.plist, decurion-snapshot\.plist/,
  );
  assert.deepStrictEqual(fs.readdirSync(agents), []);
  assert.deepStrictEqual(
    // The empty list asserted above has left the compiler with no element type.
    calls.map((c: string[]) => c[1]),
    ['bootout', 'bootout'],
  );
  const no = machine(t, {
    platform: 'darwin',
    answers: { bootstrap: { code: 125, stderr: 'Bootstrap failed: 125: Domain does not support specified action\n' } },
  });
  const r = await cli(['service', 'install'], no.deps);
  assert.strictEqual(r.code, 1);
  assert.ok(r.error);
  assert.match(
    r.error.message,
    /launchctl bootstrap.*Domain does not support specified action.*signed in on the Mac's own screen/,
  );
});

test('systemd gives boot the time that all its steps may take', async () => {
  const boot = unitFiles({ node: '/n', script: '/s', env: {} })['decurion-boot.service'];
  // The network may take 90 seconds, and so may each session.
  const [, seconds] = /^TimeoutStartSec=(\d+)$/m.exec(boot) ?? [];
  assert.ok(Number(seconds) >= 90 + 30 * 90, seconds);
});
