/**
 * Two machines in two private networks, each behind a router of its own, and a relay between them:
 * `node ci/networks.ts [case...]`. Needs Docker, and the packages built and installed (npm ci, npm ci --prefix
 * link, npm run build). Nothing in it can reach the outside, and it takes away what it made.
 */

import assert from 'node:assert';
import cp from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';

const ROOT = path.join(import.meta.dirname, '..');
const NAME = `agents-link-${process.pid}`;
const IMAGE = 'agents-link-networks';
const OUTSIDE = '172.29.200'; // the network between the routers, with the relay
const RELAY = `http://${OUTSIDE}.2:3340`;
const HOME = { devbox: '172.29.201', laptop: '172.29.202' } as const;

type Machine = keyof typeof HOME;
const MACHINES = ['devbox', 'laptop'] as const;

const docker = (...args: string[]) =>
  cp.execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const at = (who: string) => `${NAME}-${who}`;
const sh = (who: string, script: string) => docker('exec', at(who), 'sh', '-ec', script);

const began = Date.now();
const note = (what: string) =>
  process.stdout.write(`${((Date.now() - began) / 1000).toFixed(1).padStart(6)}s  ${what}\n`);

const ENV = Object.entries({
  FAKE_NODE: '/usr/local/bin/node',
  FAKE_SCRIPT: '/app/test/fake-claude.ts',
  FAKE_CALLS: '/tmp/calls.jsonl',
  FAKE_LAUNCHER: '/usr/local/bin/claude',
}).flatMap(([k, v]) => ['--env', `${k}=${v}`]);

function build(): void {
  docker('build', '--quiet', '--tag', IMAGE, path.join(ROOT, 'ci', 'networks'));
  docker('network', 'create', '--internal', '--subnet', `${OUTSIDE}.0/24`, at('outside'));
  docker(
    'run',
    '--detach',
    '--name',
    at('relay'),
    '--network',
    at('outside'),
    '--ip',
    `${OUTSIDE}.2`,
    IMAGE,
    'iroh-relay',
    '--dev',
  );
  for (const [i, m] of MACHINES.entries()) {
    const router = `${m}-router`;
    docker('network', 'create', '--internal', '--subnet', `${HOME[m]}.0/24`, at(m));
    docker(
      'run',
      '--detach',
      '--name',
      at(router),
      '--cap-add',
      'NET_ADMIN',
      '--sysctl',
      'net.ipv4.ip_forward=1',
      '--network',
      at('outside'),
      '--ip',
      `${OUTSIDE}.${10 + i}`,
      IMAGE,
    );
    docker('network', 'connect', '--ip', `${HOME[m]}.2`, at(m), at(router));
    docker(
      'run',
      '--detach',
      '--init',
      '--name',
      at(m),
      '--hostname',
      m,
      '--cap-add',
      'NET_ADMIN',
      '--network',
      at(m),
      '--ip',
      `${HOME[m]}.10`,
      ...ENV,
      '--volume',
      `${ROOT}:/app:ro`,
      IMAGE,
    );
    sh(
      m,
      `ip route replace default via ${HOME[m]}.2
      mkdir -p /code/shop/.git /root/.claude /root/.config/decurion
      echo '{"projects":{"/code/shop":{"hasTrustDialogAccepted":true}}}' > /root/.claude.json
      echo '{"link":{"relay":"${RELAY}"}}' > /root/.config/decurion/config.json
      printf '#!/bin/sh\\nexec node /app/test/fake-claude.ts "$@"\\n' > /usr/local/bin/claude
      chmod +x /usr/local/bin/claude`,
    );
  }
}

function clean(): void {
  const names = docker('ps', '--all', '--quiet', '--filter', `name=^${NAME}-`).split('\n').filter(Boolean);
  if (names.length) docker('rm', '--force', ...names);
  for (const n of ['outside', ...MACHINES]) cp.spawnSync('docker', ['network', 'rm', at(n)], { stdio: 'ignore' });
}

/** What a router does with what goes through it. `random` gives each connection a port of its own. */
function route(m: Machine, { random = false, udp = true } = {}): void {
  sh(
    `${m}-router`,
    `out=$(ip -o -4 addr | awk '/${OUTSIDE}/{print $2}')
    iptables -F FORWARD; iptables -t nat -F
    iptables -P FORWARD DROP
    ${udp ? '' : 'iptables -A FORWARD -p udp -j DROP'}
    iptables -A FORWARD -o "$out" -j ACCEPT
    iptables -A FORWARD -i "$out" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    iptables -t nat -A POSTROUTING -o "$out" -j MASQUERADE ${random ? '--random-fully' : ''}`,
  );
}

const argv = (m: Machine, line: readonly string[], script = 'dist/agents.js') => [
  'exec',
  '-i',
  '--workdir',
  '/code/shop',
  at(m),
  'node',
  `/app/${script}`,
  ...line,
];

/** One command, and what it said. */
function run(m: Machine, ...line: string[]) {
  const r = cp.spawnSync('docker', argv(m, [...line, '--json']), { encoding: 'utf8' });
  return JSON.parse(r.stdout.trim().split('\n').at(-1) || '{}');
}

/** A command that goes on, line by line. */
const start = (m: Machine, ...line: string[]) => follow(argv(m, line));

function follow(args: readonly string[]) {
  const child = cp.spawn('docker', args, { stdio: ['pipe', 'pipe', 'inherit'] });
  const all: { at: number; said: Record<string, never> }[] = [];
  readline
    .createInterface({ input: child.stdout })
    .on('line', (l) => all.push({ at: Date.now(), said: JSON.parse(l) }));
  const find = async (is: (said: Record<string, never>) => unknown, { since = 0, seconds = 60 } = {}) => {
    const until = Date.now() + seconds * 1000;
    while (Date.now() < until) {
      const found = all.find((x) => x.at >= since && is(x.said));
      if (found) return found;
      await wait(20);
    }
    return assert.fail(`nothing like that in: ${JSON.stringify(all.slice(-5))}`);
  };
  return { child, find };
}

async function serve(m: Machine): Promise<void> {
  docker(
    'exec',
    '--detach',
    at(m),
    'sh',
    '-c',
    'echo $$ > /tmp/server; exec node /app/dist/agents.js link run --yes >> /tmp/link.log 2>&1',
  );
  for (let n = 0; n < 200; n++) {
    if (run(m, 'link').relay) return;
    await wait(100);
  }
  assert.fail(`${m} reaches no relay: ${sh(m, 'cat /tmp/link.log')}`);
}

/** End the server of a machine at once, inside its container and only there. */
const kill = (m: Machine) => sh(m, 'read -r p < /tmp/server; test "$p" -gt 1; kill -9 "$p"');

async function pair(): Promise<void> {
  const inviting = start('devbox', 'pair', '--json', '--allow', 'list,read,message');
  const { text } = (await inviting.find((l) => l.event === 'invitation')).said;
  const going = start('laptop', 'pair', String(text), '--json');
  const { number } = (await going.find((l) => l.event === 'number')).said;
  assert.strictEqual((await inviting.find((l) => l.event === 'asking')).said.number, number);
  inviting.child.stdin.write('yes\n');
  await going.find((l) => l.event === 'paired');
  inviting.child.stdin.end();
}

function look(what: string): void {
  const since = Date.now();
  const list = run('laptop', 'ls');
  const there = list.hosts.find((h: { host: string }) => h.host === 'devbox');
  assert.deepStrictEqual([there?.reachable, there?.way], [true, 'link'], JSON.stringify(there));
  note(`  ${what}: a list after ${Date.now() - since} ms`);
}

/** From here on something is wrong with the way. Gives the time until a watch knows, and until it goes on. */
async function through(
  what: string,
  spoil: () => void | Promise<void>,
  mend: () => void | Promise<void>,
  ms: number,
): Promise<void> {
  const watching = start('laptop', 'watch', '--host', 'devbox');
  await watching.find((l) => l.event === 'ready');
  await spoil();
  await wait(ms);
  await mend();
  const since = Date.now();
  const name = `after-${since}`;
  assert.strictEqual(run('devbox', 'new', 'x', '--name', name, '--path', '/code/shop').ok, true);
  await watching.find((l) => JSON.stringify(l).includes(name), { since });
  note(`  ${what} for ${ms / 1000} s: a new session is told of ${Date.now() - since} ms after it is over`);
  look('and');
  watching.child.kill();
}

const CASES: Record<string, () => Promise<void>> = {
  routers: async () => {
    for (const m of MACHINES) route(m);
    look('both behind a router');
  },
  ports: async () => {
    for (const m of MACHINES) route(m, { random: true });
    look('routers that give each connection a new port');
  },
  'no-udp': async () => {
    for (const m of MACHINES) route(m, { udp: false });
    look('no UDP at all');
    for (const m of MACHINES) route(m);
  },
  long: async () => {
    const talk = Array.from({ length: 60000 }, () => Math.random().toString(36).slice(2)).join(' ');
    docker(
      'exec',
      at('devbox'),
      'sh',
      '-ec',
      `f=$(ls -t /root/.claude/projects/*/*.jsonl | tail -1); node -e '
      const fs = require("fs"); const t = Array.from({ length: 60000 }, () => Math.random().toString(36).slice(2)).join(" ");
      fs.appendFileSync(process.argv[1], JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { role: "assistant", content: [{ type: "text", text: t }] } }) + "\\n")' "$f"`,
    );
    const since = Date.now();
    const read = run('laptop', 'read', 'shop', '--turns', '1-');
    assert.ok(JSON.stringify(read).length > talk.length / 2, JSON.stringify(read).slice(0, 200));
    note(`  a conversation of ${Math.round(JSON.stringify(read).length / 1000)} KB after ${Date.now() - since} ms`);
  },
  'asleep-20': () =>
    through(
      'the machine asked asleep',
      () => void docker('pause', at('devbox')),
      () => void docker('unpause', at('devbox')),
      20000,
    ),
  'asleep-150': () =>
    through(
      'the machine asked asleep',
      () => void docker('pause', at('devbox')),
      () => void docker('unpause', at('devbox')),
      150000,
    ),
  'caller-150': () =>
    through(
      'the machine that asks asleep',
      () => void docker('pause', at('laptop')),
      () => void docker('unpause', at('laptop')),
      150000,
    ),
  killed: () =>
    through(
      'the server killed',
      () => void kill('devbox'),
      () => serve('devbox'),
      3000,
    ),
  relay: () =>
    through(
      'the relay gone',
      () => void docker('pause', at('relay')),
      () => void docker('unpause', at('relay')),
      20000,
    ),
  address: () =>
    through(
      'another address',
      () => {
        docker('network', 'disconnect', at('laptop'), at('laptop'));
        docker('network', 'connect', '--ip', `${HOME.laptop}.77`, at('laptop'), at('laptop'));
        sh('laptop', `ip route replace default via ${HOME.laptop}.2`);
      },
      () => {},
      1000,
    ),
  unpaired: async () => {
    const watching = start('laptop', 'watch', '--host', 'devbox');
    await watching.find((l) => l.event === 'ready');
    const since = Date.now();
    assert.strictEqual(run('devbox', 'unpair', 'laptop').peer, true);
    const { at: when } = await watching.find((l) => l.event === 'host', { since });
    note(`  unpaired in the middle of a watch: it ended ${when - since} ms after the command began`);
    assert.strictEqual(run('laptop', 'ls').hosts[1].error === null, false);
    watching.child.kill();
    await pair();
  },
  // The last one, because its invitation stays open.
  strangers: async () => {
    const inviting = start('devbox', 'pair', '--json', '--allow', 'list');
    await inviting.find((l) => l.event === 'invitation');
    const strangers = follow(argv('laptop', [String(run('devbox', 'link').key), RELAY], 'ci/strangers.ts'));
    const { held } = (await strangers.find((l) => l.held)).said;
    // Twice as many come as there are places. How many of those that lost theirs know it by now differs.
    assert.ok(Number(held) >= 40, `${String(held)} connections of strangers`);
    look(`an invitation is open and strangers hold ${String(held)} connections`);
    strangers.child.stdin.end();
    inviting.child.kill();
  },
};

const wanted = process.argv.slice(2);
try {
  build();
  for (const m of MACHINES) route(m);
  for (const m of MACHINES) await serve(m);
  note('two networks, two routers, a relay, and the link on both machines');
  assert.strictEqual(run('devbox', 'new', 'hello', '--name', 'shop', '--path', '/code/shop').ok, true);
  await pair();
  note('paired');
  for (const [name, does] of Object.entries(CASES)) {
    if (wanted.length && !wanted.includes(name)) continue;
    note(name);
    await does();
  }
  const memory = docker('stats', '--no-stream', '--format', '{{.Name}} {{.MemUsage}}', ...MACHINES.map(at));
  note(`memory of all in each container: ${memory.replaceAll(`${NAME}-`, '').replaceAll('\n', ', ')}`);
} catch (e) {
  for (const m of MACHINES)
    process.stderr.write(cp.spawnSync('docker', ['exec', at(m), 'cat', '/tmp/link.log'], { encoding: 'utf8' }).stdout);
  throw e;
} finally {
  clean();
}
