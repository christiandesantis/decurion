// What the kernel and systemd do when one group of processes needs more memory than it may use: the program that takes the
// most is ended, the group around it and its neighbours go on, and systemd writes it down. Nothing here is our own code. The
// limits for sessions are read by these results, so this test records them, and fails when a new systemd says something else.
//
// The kernel logs every such kill, and monitoring reads that as an alarm. So this only runs on a machine that is thrown away,
// one of GitHub's own runners (.github/workflows/memory-limit.yml), and skips everything on any other, a self-hosted runner
// included. Its name does not end in .test.mjs, so that `node --test` alone never finds it.
//   sudo loginctl enable-linger "$USER"; export XDG_RUNTIME_DIR=/run/user/$(id -u); node --test ci/memory-limit.mjs
// It needs Linux with systemd 253 or later and the memory controller for the user, as on ubuntu-24.04. RESULTS names the
// file for what it has seen; keep that file.
// With REHEARSAL=1, on such a machine too, the program stays far below the limit, nothing is ended, and only the way to the results is checked.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

const rehearsal = process.env.REHEARSAL === '1';
const allowed =
  process.platform === 'linux' &&
  process.env.GITHUB_ACTIONS === 'true' &&
  process.env.RUNNER_ENVIRONMENT === 'github-hosted';
const options = {
  skip: allowed ? false : 'it makes the kernel end a process, so it runs on a runner of GitHub only',
  timeout: 90_000,
};

const LIMIT_MB = 256;
const SWAP_MB = 64;
const EAT_MB = rehearsal ? 32 : 4096;
const KILLED = 'fe6faa94e7774663a0da52717891d8ef'; // systemd: a process of this unit was ended for lack of memory
const EATER = `const a=[];for(let mb=0;mb<${EAT_MB};mb+=16)a.push(Buffer.alloc(16*1024*1024,1));`;
const MANAGER = ['org.freedesktop.systemd1', '/org/freedesktop/systemd1', 'org.freedesktop.systemd1.Manager'];
const tag = `memory-proof-${process.pid}`;
const results = { rehearsal, limitMb: LIMIT_MB, swapMb: SWAP_MB };

const run = (file, ...args) => execFileSync(file, args, { encoding: 'utf8' }).trim();
const show = (unit, ...names) =>
  Object.fromEntries(
    run('systemctl', '--user', 'show', unit, ...names.map((name) => `--property=${name}`))
      .split('\n')
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );
const groupOf = (pid) => readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().split(':').at(-1);
const inGroup = (pid, file) => readFileSync(`/sys/fs/cgroup${groupOf(pid)}/${file}`, 'utf8').trim();
const kills = (pid) => Number(/^oom_kill (\d+)$/m.exec(inGroup(pid, 'memory.events'))[1]);
/**
 * End a child and what it started. Never with the program `kill`: the one of procps-ng 4.0.4 reads a negative number that begins
 * with 1 as -1, and then ends everything that the user runs.
 */
function endGroup({ pid }) {
  if (!Number.isInteger(pid) || pid <= 1) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}
const lives = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
async function until(what, look, seconds = 60) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(100)) {
    const found = look();
    if (found !== undefined && found !== false) return found;
  }
  throw new Error(`Not within ${seconds} seconds: ${what}`);
}
/** What the journal of the user says about a unit, by the number of the message. */
const journal = (unit, since) =>
  // it may end with an error when there is no entry at all
  spawnSync('journalctl', ['--user', '--output=json', `--since=@${since}`, `MESSAGE_ID=${KILLED}`], {
    encoding: 'utf8',
  })
    .stdout.split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.USER_UNIT === unit)
    .map(({ MESSAGE, MESSAGE_ID, PRIORITY, USER_UNIT, SYSLOG_IDENTIFIER }) => ({
      MESSAGE,
      MESSAGE_ID,
      PRIORITY,
      USER_UNIT,
      SYSLOG_IDENTIFIER,
    }));
const seconds = () => Math.floor(Date.now() / 1000);

/** A shell that runs the program, says how that ended, and then goes on, as a session does with a build. */
function session() {
  const script = `read -r _; ${JSON.stringify(process.execPath)} -e '${EATER}'; echo "ended $?"; exec sleep 300`;
  const child = spawn('bash', ['-c', script], { stdio: ['pipe', 'pipe', 'ignore'], detached: true });
  child.said = '';
  child.stdout.on('data', (chunk) => (child.said += chunk));
  return child;
}
const started = [];
let neighbour;
before(() => {
  if (!allowed) return;
  results.systemd = run('systemctl', '--version').split('\n')[0];
  results.kernel = run('uname', '-r');
  neighbour = spawn('sleep', ['300'], { stdio: 'ignore', detached: true });
  started.push(neighbour);
});
after(() => {
  if (!allowed) return;
  for (const child of started) endGroup(child);
  spawnSync('systemctl', ['--user', 'stop', `${tag}.service`]);
  const file = process.env.RESULTS ?? 'memory-limit.results.json';
  writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`);
  console.log(JSON.stringify(results, null, 2));
});

test(
  'a process that runs already is put into a limited scope, and only what takes too much there is ended',
  options,
  async () => {
    const since = seconds();
    const scope = `${tag}.scope`;
    const shell = session();
    started.push(shell);
    // prettier-ignore
    run('busctl', '--user', 'call', ...MANAGER, 'StartTransientUnit', 'ssa(sv)a(sa(sv))', scope, 'fail', '5',
    'PIDs', 'au', '1', String(shell.pid),
    'MemoryMax', 't', String(LIMIT_MB * 1024 * 1024),
    'MemorySwapMax', 't', String(SWAP_MB * 1024 * 1024),
    'OOMPolicy', 's', 'continue',
    'CollectMode', 's', 'inactive-or-failed',
    '0');
    await until('it is in its scope', () => groupOf(shell.pid).endsWith(`/${scope}`));
    assert.equal(inGroup(shell.pid, 'memory.max'), String(LIMIT_MB * 1024 * 1024));
    assert.equal(kills(shell.pid), 0);

    const began = Date.now();
    shell.stdin.write('go\n');
    const [, code] = await until('the program ended', () => /ended (\d+)/.exec(shell.said) ?? undefined);
    await sleep(1000); // the journal is written a moment later
    results.scope = {
      exitCodeInShell: Number(code),
      secondsUntilItEnded: Math.round((Date.now() - began - 1000) / 100) / 10,
      killsCounted: kills(shell.pid),
      sessionGoesOn: lives(shell.pid),
      neighbourGoesOn: lives(neighbour.pid),
      unit: show(scope, 'ActiveState', 'SubState', 'Result'),
      journal: journal(scope, since),
    };
    assert.equal(results.scope.sessionGoesOn, true);
    assert.equal(results.scope.neighbourGoesOn, true);
    assert.deepEqual(results.scope.unit, { ActiveState: 'active', SubState: 'running', Result: 'success' });
    if (rehearsal) return assert.deepEqual([code, results.scope.killsCounted, results.scope.journal], ['0', 0, []]);
    assert.equal(code, '137');
    assert.ok(results.scope.killsCounted >= 1);
    assert.ok(results.scope.journal.length >= 1);
    assert.equal(results.scope.journal[0].USER_UNIT, scope);
  },
);

test('a service that limits itself outlives what it runs, and can count what was ended', options, async () => {
  const since = seconds();
  const unit = `${tag}.service`;
  const report = `/tmp/${tag}.report`;
  const events = '/sys/fs/cgroup$(cut -d: -f3 /proc/self/cgroup)/memory.events';
  const script = [
    `systemctl --user set-property --runtime ${unit} MemoryMax=${LIMIT_MB}M MemorySwapMax=${SWAP_MB}M`,
    `before=$(grep "^oom_kill " ${events})`,
    // the program offers itself to the kernel, so that the one who reports is not chosen
    `(echo 500 > /proc/self/oom_score_adj; exec ${process.execPath} -e '${EATER}')`,
    'code=$?',
    `after=$(grep "^oom_kill " ${events})`,
    `echo "$code|$before|$after" > ${report}`,
  ].join('\n');
  // prettier-ignore
  spawnSync('systemd-run', ['--user', '--quiet', '--no-block', `--unit=${unit}`, '--property=Type=oneshot', '--property=RemainAfterExit=yes',
    '--property=KillMode=mixed', '--property=OOMPolicy=continue', 'bash', '-c', script]);
  await until('it has reported', () => spawnSync('test', ['-s', report]).status === 0);
  await sleep(1000);
  const [code, first, last] = readFileSync(report, 'utf8').trim().split('|');
  results.service = {
    exitCodeInShell: Number(code),
    eventsBefore: first,
    eventsAfter: last,
    neighbourGoesOn: lives(neighbour.pid),
    unit: show(unit, 'ActiveState', 'Result', 'ExecMainCode', 'ExecMainStatus'),
    journal: journal(unit, since),
  };
  spawnSync('rm', ['-f', report]);
  assert.equal(results.service.neighbourGoesOn, true);
  assert.equal(results.service.unit.Result, 'success');
  assert.equal(first, 'oom_kill 0');
  if (rehearsal) return assert.deepEqual([code, last], ['0', 'oom_kill 0']);
  assert.equal(code, '137');
  assert.match(last, /^oom_kill [1-9]\d*$/);
});
