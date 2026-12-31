/** Hosts that are often away or only report their list, and the default account under another name. */

import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import type { ListAnswer } from '../src/output/schema.ts';
import { WORK, localArgv, tmpHome, write, dirs, trust, fakeExec, hostDeps, cli, row, stubSsh } from './helpers.ts';

const NOW = Date.parse('2026-11-30T20:00:00.000Z');
const ID = '00000001-1111-4222-8333-444444444444';
const deps = (home: string, config: object, more: Parameters<typeof cli>[1] = {}) => ({
  here: 'laptop',
  now: () => NOW,
  ssh: stubSsh().ssh,
  hostDeps: hostDeps(home, { exec: fakeExec({ home }).exec, config, now: () => NOW }),
  ...more,
});

test('a host that is often away is said to be away, not unreachable, and tells programs so', async (t) => {
  const home = tmpHome(t);
  dirs(home, ['.claude']);
  const d = deps(home, { hosts: [{ name: 'travelbook', away: true }, { name: 'hub' }] });
  assert.match((await cli(['ls'], d)).stdout, /\ntravelbook: away\nhub: unreachable \(/);
  const { hosts }: ListAnswer = JSON.parse((await cli(['ls', '--json'], d)).stdout);
  assert.deepStrictEqual(
    hosts.map((h) => [h.host, h.reachable, h.away]),
    [
      ['laptop', true, false],
      ['travelbook', false, true],
      ['hub', false, false],
    ],
  );
  assert.strictEqual((await cli(['ls', '--host', 'travelbook'], d)).code, 0);
});

/** What `agents ls --json` printed on another machine, itself with a host of its own. */
const REPORT = {
  schema: 1,
  ok: true,
  at: '2026-11-30T19:48:00.000Z',
  here: 'tablet-of-sam',
  hosts: [],
  unfinished: 0,
  hiddenDone: 0,
  newKey: 'ignored',
  sessions: [
    {
      host: 'tablet-of-sam',
      account: 'default',
      id: '00000001',
      sessionId: ID,
      name: 'on the train',
      kind: 'background',
      activity: 'waiting',
      running: true,
      pid: 7,
      status: 'idle',
      state: 'blocked',
      needs: 'Which seat?',
      cwd: '/Users/sam/trip',
      startedAt: 1,
      rc: true,
      link: 'https://claude.ai/code/session_01x',
      class: 'running',
      key: `tablet-of-sam/default/${ID}`,
      origin: 'background',
      can: { read: true, message: true, prompt: true, answer: true, attach: true, stop: true, wake: false },
      elsewhere: [{ where: 'remote-control', link: 'https://claude.ai/code/session_01x' }],
      found: false,
      subagents: [
        {
          id: 'a1',
          parent: ID,
          parentKind: 'session',
          type: 'Explore',
          description: 'seats',
          model: null,
          state: 'running',
          startedAt: null,
          updatedAt: null,
        },
      ],
    },
    {
      host: 'a-third-one',
      account: 'default',
      id: '00000002',
      name: 'not its own',
      kind: 'background',
      running: false,
    },
  ],
};

test('a host that reports is shown as it last was, and nothing can be done there', async (t) => {
  const home = tmpHome(t);
  dirs(home, ['.claude', 'reports']);
  const file = path.join(home, 'reports/tablet.json');
  write(file, REPORT);
  const d = deps(
    home,
    { hosts: [{ name: 'tablet', reports: '~/reports/tablet.json' }] },
    { ssh: () => assert.fail('it is never connected to') },
  );
  const j = JSON.parse((await cli(['ls', '--json', '--subagents'], d)).stdout);
  assert.deepStrictEqual(j.hosts[1], {
    host: 'tablet',
    reachable: false,
    error: null,
    roots: [],
    errors: [],
    away: false,
    reportedAt: REPORT.at,
    way: 'report',
  });
  assert.strictEqual(j.hosts[0].reportedAt, null);
  assert.strictEqual(j.sessions.length, 1, 'only its own sessions');
  const [s] = j.sessions;
  assert.deepStrictEqual(
    [s.host, s.key, s.activity, s.needs, s.origin, s.subagents[0].state],
    ['tablet', `tablet/default/${ID}`, 'waiting', 'Which seat?', 'background', 'running'],
  );
  assert.deepStrictEqual([...new Set(Object.values(s.can))], [false]);
  assert.deepStrictEqual(s.elsewhere, REPORT.sessions[0].elsewhere, 'its Remote Control link works from anywhere');
  assert.match((await cli(['ls'], d)).stdout, /tablet\s+on the train[^]*\ntablet: as it reported 12m ago\n$/);
  for (const argv of [
    ['summary', 'on the train'],
    ['stop', s.key],
    ['send', '00000001', 'hi'],
    ['open', s.key, '--print'],
    ['new', 'hi', '--host', 'tablet'],
    ['wake', 'train', '--host', 'tablet'],
  ]) {
    const r = await cli(argv, d);
    assert.deepStrictEqual([r.code, r.error?.code], [4, 'refused'], argv.join(' '));
    assert.ok(r.error);
    assert.match(r.error.message, /tablet only reports/);
  }
  const stopped = await cli(['stop', s.key], d);
  assert.ok(stopped.error);
  assert.match(stopped.error.message, /https:\/\/claude\.ai\/code\/session_01x/);
});

test('a report that is missing or is none counts as a host that does not answer', async (t) => {
  const home = tmpHome(t);
  dirs(home, ['.claude']);
  const file = path.join(home, 'tablet.json');
  const d = deps(home, { hosts: [{ name: 'tablet', reports: '~/tablet.json' }] });
  const host = async () => JSON.parse((await cli(['ls', '--json'], d)).stdout).hosts[1];
  assert.deepStrictEqual([(await host()).reachable, /no report/.test((await host()).error)], [false, true]);
  for (const text of [
    '{"schema":1,"ok":false,"error":"x"}',
    '{"schema":2,"ok":true,"sessions":[]}',
    '[',
    '{"schema":1,"ok":true,"here":"x","at":"soon","sessions":[]}',
  ]) {
    fs.writeFileSync(file, text);
    assert.match((await host()).error, /is not what agents ls --json prints/, text);
  }
});

test('watch follows a report as it changes', async (t) => {
  const home = tmpHome(t);
  dirs(home, ['.claude']);
  const file = path.join(home, 'tablet.json');
  write(file, REPORT);
  let rounds = 0;
  const r = await cli(['watch', '--host', 'tablet'], {
    ...deps(home, { hosts: [{ name: 'tablet', reports: '~/tablet.json' }] }),
    wait: async () => {
      write(file, { ...REPORT, sessions: [] });
      return ++rounds < 2;
    },
  });
  assert.strictEqual(r.code, 0, r.error?.message);
  assert.deepStrictEqual(
    r.stdout
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l).event),
    ['added', 'ready', 'removed'],
  );
});

test('the default account goes by the name the config gives it, and keeps its marks', async (t) => {
  const home = tmpHome(t);
  dirs(home, ['.claude', '.claude-work', 'code/shop*']);
  const cwd = path.join(home, 'code/shop');
  const agents = {
    [path.join(home, '.claude')]: [
      { id: '00000001', kind: 'background', cwd, sessionId: ID, name: 'shop', state: 'done' },
    ],
  };
  const { exec } = fakeExec({ home, agents });
  const run = async (config: object, ...argv: string[]) =>
    cli(argv, { here: 'laptop', cwd, hostDeps: hostDeps(home, { exec, config }) });
  assert.strictEqual((await run({}, 'park', 'shop', '--note', 'later')).code, 0);
  const mine = { accounts: [WORK], defaultAccount: 'mine' };
  const j: ListAnswer = JSON.parse((await run(mine, 'ls', '--json')).stdout);
  assert.deepStrictEqual(
    j.hosts[0].roots.map((r) => r.account),
    ['mine', 'work'],
  );
  assert.deepStrictEqual(
    [j.sessions[0].account, j.sessions[0].key, j.sessions[0].class],
    ['mine', `laptop/mine/${ID}`, 'parked'],
  );
  assert.strictEqual((await run(mine, 'done', 'shop', '--account', 'mine')).code, 0);
  assert.strictEqual(JSON.parse((await run(mine, 'ls', '--all', '--json')).stdout).sessions[0].class, 'done');
  assert.strictEqual((await run(mine, 'snapshot')).code, 0);
  assert.deepStrictEqual(
    fs.readdirSync(path.join(home, 'state/marks')),
    ['default'],
    'the state folder does not follow the name',
  );
  trust(path.join(home, '.claude.json'), []);
  const refused = await run(mine, 'new', 'hi');
  assert.ok(refused.error);
  assert.match(refused.error.message, /agents trust --path \S+ in a terminal/, 'the usual account needs no flag');
  assert.strictEqual(JSON.parse((await run(mine, 'trust', '--json')).stdout).account, 'mine');
  assert.deepStrictEqual(
    JSON.parse((await run(mine, 'open', 'shop', '--json')).stdout).argv,
    localArgv(null, 'claude', 'attach', '00000001'),
  );
});

test('agent view opens in the default folder rather than at the home folder, which is never trusted', async (t) => {
  const home = tmpHome(t);
  dirs(home, ['.claude', 'scratch']);
  trust(path.join(home, '.claude.json'), [path.join(home, 'scratch')]);
  const spawned: (string | undefined)[] = [];
  await cli([], {
    ...deps(home, { defaultFolder: '~/scratch' }),
    tty: true,
    cwd: home,
    spawn: (_bin, _args, opts) => {
      spawned.push(opts?.cwd);
      return 0;
    },
  });
  assert.deepStrictEqual(spawned, [path.join(home, 'scratch')]);
});

test('what another machine calls its sessions cannot steer the terminal, nor look like another line', async (t) => {
  const { ssh } = stubSsh({
    devbox: () => ({
      ok: true,
      result: {
        home: null,
        roots: [],
        errors: [{ account: 'default', error: 'no\x1b[2J\r\x07' }],
        sessions: [row({ name: 'one\x1b]0;title\x07\x1b[31m\nlaptop  default  two\u202e', cwd: '/a\tb\x9b2J' })],
      },
    }),
  });
  const d = deps(tmpHome(t), { hosts: [{ name: 'devbox' }] }, { ssh });
  const { stdout } = await cli(['ls', '--host', 'devbox'], d);
  assert.doesNotMatch(stdout, /[^\n\x20-\x7e]/);
  assert.match(stdout, /^one laptop {2}default {2}two .* \/a b2J$/m);
});
