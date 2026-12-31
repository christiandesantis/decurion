/** What 0.2.0 left under the name it had, session-herd, goes on being used or is taken over, so an update loses nothing. */

import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import type { TestContext } from 'node:test';
import type { Exec } from '../src/util/programs.ts';
import * as host from './parts.ts';
import { WINDOWS, tmpHome, write, dirs, fakeExec, hostDeps, cli } from './helpers.ts';

const FORMER = 'session-herd';

test('the config is read where it was, until there is one in the new place', async (t) => {
  const home = tmpHome(t);
  for (const platform of ['linux', 'win32'] as const) {
    const now = host.configPath(home, {}, platform);
    const before = path.join(path.dirname(path.dirname(now)), FORMER, 'config.json');
    assert.match(now, /decurion/);
    write(before, { remoteControl: true });
    assert.strictEqual(host.configPath(home, {}, platform), before);
    assert.strictEqual(host.loadConfig(home, {}, platform).remoteControl, true);
    write(now, { remoteControl: false });
    assert.strictEqual(host.configPath(home, {}, platform), now);
    assert.strictEqual(host.loadConfig(home, {}, platform).remoteControl, false);
    assert.ok(fs.existsSync(before), 'a file of the person is never moved');
  }
});

test('marks and snapshots stay where they are, and a new machine starts under the new name', async (t) => {
  const home = tmpHome(t);
  dirs(home, ['.claude']);
  const id = '00000001';
  const agents = {
    [path.join(home, '.claude')]: [
      { id, kind: 'background', cwd: home, sessionId: `${id}-full`, name: 'till', state: 'done' },
    ],
  };
  const { exec } = fakeExec({ home, agents });
  const state = path.join(home, 'state');
  const run = async (...argv: string[]) =>
    cli([...argv, '--json'], {
      here: 'laptop',
      hostDeps: {
        ...hostDeps(home, { exec }),
        env: { PATH: '/usr/bin', AGENTS_CLAUDE_BIN: 'claude', XDG_STATE_HOME: state },
      },
    });
  const file = path.join(state, FORMER, 'marks/default', `${id}.json`);
  write(file, {
    mark: 'parked',
    at: '2026-11-30T10:00:00.000Z',
    id,
    note: 'later',
    handoff: path.join(state, FORMER, 'handoffs/till.md'),
  });
  assert.strictEqual(JSON.parse((await run('ls')).stdout).sessions[0].sleep.mark.note, 'later');
  assert.strictEqual((await run('done', 'till')).code, 0);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).mark, 'done');
  assert.deepStrictEqual(fs.readdirSync(state), [FORMER], 'two folders would split them');
  fs.rmSync(state, { recursive: true });
  assert.strictEqual((await run('done', 'till')).code, 0);
  assert.strictEqual(fs.readdirSync(state).length, 1);
  assert.match(fs.readdirSync(state)[0], /^decurion/);
});

const onLinux = { skip: WINDOWS && 'systemd is Linux only' };
const OLD_UNITS = [`${FORMER}-boot.service`, `${FORMER}-snapshot.service`, `${FORMER}-snapshot.timer`];

/** A Linux machine on which 0.2.0 installed its units, run from `script`. */
function installed(t: TestContext, script: string) {
  const home = tmpHome(t);
  dirs(home, ['.claude']);
  const dir = path.join(home, '.config/systemd/user');
  for (const name of OLD_UNITS) write(path.join(dir, name), `[Service]\nExecStart="/usr/bin/node" "${script}" boot\n`);
  const calls: string[] = [];
  const claude = fakeExec({ home }).exec;
  const exec: Exec = (bin, args, opts) => {
    if (!['systemctl', 'loginctl'].includes(bin)) return claude(bin, args, opts);
    calls.push(args.slice(1).join(' '));
    return { code: 0, stdout: args[1] === 'is-enabled' ? 'enabled\n' : '', stderr: '' };
  };
  return { dir, calls, deps: { here: 'laptop', hostDeps: hostDeps(home, { exec, platform: 'linux' }) } };
}

test('service install takes the old units over: never two that bring the same sessions back', onLinux, async (t) => {
  const { dir, calls, deps } = installed(t, '/gone/agents.js');
  const r = await cli(['service', 'install'], deps);
  assert.strictEqual(r.code, 0, r.error?.message);
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), [
    'decurion-boot.service',
    'decurion-snapshot.service',
    'decurion-snapshot.timer',
  ]);
  assert.deepStrictEqual(
    calls.filter((c) => c.includes('able')),
    [
      'enable decurion-boot.service',
      'enable --now decurion-snapshot.timer',
      `disable --now ${FORMER}-boot.service`,
      `disable --now ${FORMER}-snapshot.timer`,
    ],
    'the new ones are there before the old ones go',
  );
  assert.match(r.stdout, /in place of session-herd-boot\.service/);
});

test('until then status shows the old units, and uninstall removes them', onLinux, async (t) => {
  const { dir, deps } = installed(t, '/gone/agents.js');
  assert.match(
    (await cli(['service'], deps)).stdout,
    /^session-herd-boot\.service\s+on\nsession-herd-snapshot\.timer\s+on\n/,
  );
  assert.match((await cli(['service', 'uninstall'], deps)).stdout, /^removed session-herd-boot\.service, /);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('ls says so when the old units run a program that is gone, and only then', onLinux, async (t) => {
  const gone = await cli(['ls'], installed(t, '/gone/agents.js').deps);
  assert.match(
    gone.stdout,
    /session-herd-boot\.service runs \/gone\/agents\.js, which is gone.*agents service install/,
  );
  const works = await cli(['ls'], installed(t, import.meta.filename).deps);
  assert.doesNotMatch(works.stdout, /service/);
});
