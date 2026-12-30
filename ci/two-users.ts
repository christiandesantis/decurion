/**
 * The gate and the worker as two users, as they are built: `sudo env PATH="$PATH" node ci/two-users.ts`.
 * Makes three users and a group, so it is for a machine that is thrown away, and does nothing elsewhere.
 */

import assert from 'node:assert';
import cp from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { loadKey } from '../src/gate/keys.ts';
import { savePeer } from '../src/gate/peers.ts';
import { createClient } from '../src/link/client.ts';

if (process.getuid?.() !== 0 || !(process.env.GITHUB_ACTIONS || fs.existsSync('/.dockerenv')))
  throw new Error('only as root on a machine that is thrown away');

const at = (...parts: string[]) => path.join('/srv/link', ...parts);
const sh = (bin: string, ...args: string[]) =>
  cp.execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const as = (user: string, ...line: string[]) => ['runuser', ['-u', user, '--', ...line]] as const;
/** Whether a user can do something, said by the shell. */
const can = (user: string, command: string) =>
  cp.spawnSync(...as(user, 'sh', '-c', command), { stdio: 'ignore' }).status === 0;

sh('groupadd', 'link');
sh('useradd', '--create-home', '--groups', 'link', 'agents');
sh('useradd', '--groups', 'link', 'gate');
sh('useradd', 'other');

// The worker's folder belongs to the group, which its files take on; the gate's own is the gate's alone.
fs.mkdirSync(at(), { recursive: true, mode: 0o755 });
for (const [folder, owner, mode] of [
  ['worker', 'agents:link', '2750'],
  ['gate', 'gate:gate', '0700'],
  ['road', 'gate:gate', '0755'],
] as const) {
  fs.mkdirSync(at(folder));
  sh('chown', owner, at(folder));
  sh('chmod', mode, at(folder));
}
// The checkout can lie in somebody's home folder, which the others cannot enter.
for (const program of ['worker.js', 'gate.js', 'package.json'])
  fs.copyFileSync(path.join(import.meta.dirname, '..', program === 'package.json' ? '' : 'dist', program), at(program));
const claude = at('claude');
const session = { id: 'aaaa0001', kind: 'background', sessionId: 'aaaa0001-full', name: 'payments', state: 'done' };
fs.writeFileSync(
  claude,
  `#!/bin/sh\ncase "$1" in --version) echo 2.1.358;; agents) echo '${JSON.stringify([session])}';; esac\n`,
  { mode: 0o755 },
);
fs.mkdirSync('/home/agents/.claude');
sh('chown', 'agents', '/home/agents/.claude');

/** Start a program as a user, and wait until it says that it is ready. */
async function start(user: string, file: string, ...args: string[]): Promise<cp.ChildProcess> {
  const env = { PATH: process.env.PATH, HOME: `/home/${user}`, AGENTS_CLAUDE_BIN: claude };
  const child = cp.spawn(...as(user, process.execPath, at(file), ...args), {
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [said] = await new Promise<Buffer[]>((resolve, reject) => {
    child.stdout.once('data', (d: Buffer) => {
      resolve([d]);
    });
    child.once('exit', () => {
      reject(new Error(`${file} did not start as ${user}`));
    });
  });
  assert.match(String(said), /"ready":true/);
  return child;
}

const programs = [
  await start('agents', 'worker.js', at('worker'), '--shared'),
  await start('gate', 'gate.js', at('gate'), at('worker'), at('road', 'gate.sock')),
];
try {
  const own = loadKey(at('caller'));
  savePeer(at('gate'), { key: own.id, name: 'laptop', rights: ['list'], accounts: null, added: Date.now() });
  sh('chown', 'gate', at('gate', 'peers.json'));
  // Root may read the gate's key to learn its public half, which pairing will hand over.
  const machine = { key: loadKey(at('gate')).id, open: async () => net.connect(at('road', 'gate.sock')) };
  const list = await createClient(own).call(machine, 'list', {});
  assert.deepStrictEqual(list.ok && list.result.sessions.map((s) => s.name), ['payments'], JSON.stringify(list));

  const agents = {
    'read the key of the gate': can('agents', `cat ${at('gate', 'key.json')}`),
    'let a machine in': can('agents', `echo '{"peers":[]}' > ${at('gate', 'peers.json')}`),
    'empty the log': can('agents', `: > ${at('gate', 'calls.log')}`),
    'replace the gate': can('agents', `rm ${at('road', 'gate.sock')}`),
  };
  assert.deepStrictEqual(agents, Object.fromEntries(Object.keys(agents).map((k) => [k, false])));
  const other = {
    'read the token': can('other', `cat ${at('worker', 'worker.token')}`),
    'see the socket of the worker': can('other', `test -S ${at('worker', 'worker.sock')}`),
  };
  assert.deepStrictEqual(other, Object.fromEntries(Object.keys(other).map((k) => [k, false])));
  assert.ok(can('gate', `cat ${at('worker', 'worker.token')}`), 'the gate can');
  process.stdout.write(
    "the gate as one user and the worker as another: a call goes through, and neither can do the other's part\n",
  );
} finally {
  for (const program of programs) program.kill();
}
