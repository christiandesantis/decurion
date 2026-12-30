import test from 'node:test';
import assert from 'node:assert';
import path from 'node:path';
import { watch } from '../src/output/watch.ts';
import type { AccountError, Row } from '../src/host/protocol.ts';
import type { Reply } from '../src/reach/index.ts';
import type { JobFields } from '../src/harness/types.ts';
import { row, tmpHome, dirs, fakeExec, hostDeps, cli } from './helpers.ts';

const s = (id: string | null, over: Partial<Row> = {}) => row({ id, sessionId: `${id}-full`, name: id, ...over });
const ok = (sessions: Row[], errors: AccountError[] = []): Reply<'list'> => ({
  ok: true,
  result: { home: null, roots: [], sessions, errors },
});
const down: Reply<'list'> = { ok: false, error: 'timed out', code: 'unreachable' };

/** Run the watcher over a list of answers per host, one per round, and give the events it printed. */
async function follow(rounds: Record<string, Reply<'list'>[]>, opts: { seconds?: number } = {}) {
  const names = Object.keys(rounds);
  const lines: string[] = [];
  const left = Object.fromEntries(names.map((n) => [n, [...rounds[n]]]));
  const waits: number[] = [];
  let current = '';
  await watch({
    here: names[0],
    names,
    now: () => 0,
    print: (l) => lines.push(l),
    ...opts,
    list: async (name) => {
      current = name;
      const reply = left[name].shift();
      assert.ok(reply);
      return { host: name, away: false, way: 'ssh', ...reply };
    },
    wait: async (ms) => {
      waits.push(ms);
      return left[current].length > 0;
    },
  });
  assert.ok(
    lines.every((l) => l.endsWith('\n') && !l.slice(0, -1).includes('\n')),
    'one line each',
  );
  const events = lines.map((l) => JSON.parse(l));
  assert.ok(events.every((e) => e.schema === 1 && e.at === '1970-01-01T00:00:00.000Z'));
  return {
    waits,
    events: events.map((e) =>
      e.session
        ? `${e.event} ${e.session.name} ${e.session.activity}`
        : e.event === 'host'
          ? `host ${e.host} ${e.reachable} ${e.error}`
          : e.event,
    ),
    raw: events,
  };
}

const written = (updatedAt: string): JobFields => ({
  state: 'working',
  tempo: null,
  detail: null,
  needs: null,
  suggestedReply: null,
  intent: null,
  updatedAt,
  result: null,
});

test('every session first, then ready, then only what changed', async () => {
  const { events, raw, waits } = await follow({
    laptop: [
      ok([s('a'), s('b')]),
      ok([s('a'), s('b')]),
      ok([s('a', { status: 'busy', state: 'working' }), s('b')]),
      ok([s('a', { status: 'busy', state: 'working', job: written('later') }), s('c')]),
      ok([s('a', { status: 'busy', state: 'working', job: written('later still') }), s('c')]),
    ],
  });
  assert.deepStrictEqual(events, [
    'added a idle',
    'added b idle',
    'ready',
    'changed a working',
    'changed a working',
    'added c idle',
    'removed b idle',
  ]);
  assert.deepStrictEqual(Object.keys(raw[0]), ['schema', 'at', 'event', 'session']);
  assert.deepStrictEqual([...new Set(waits)], [2000]);
});

test('one conversation open in two terminals is two sessions to follow', async () => {
  const open = (pid: number, key: Row['key']) =>
    s(null, { sessionId: 'one', name: `pid ${pid}`, kind: 'interactive', pid, key, class: null });
  const { events } = await follow({
    laptop: [ok([open(1, 'default/one'), open(2, 'default/one+2')]), ok([open(1, 'default/one')])],
  });
  assert.deepStrictEqual(events, ['added pid 1 idle', 'added pid 2 idle', 'ready', 'removed pid 2 idle']);
});

test('a host that stops answering keeps its sessions and is told once, and again when it is back', async () => {
  const { events, raw } = await follow({ laptop: [ok([s('a')]), down, down, ok([s('a')])] });
  assert.deepStrictEqual(events, ['added a idle', 'ready', 'host laptop false timed out', 'host laptop true null']);
  assert.deepStrictEqual(Object.keys(raw[2]), ['schema', 'at', 'event', 'host', 'reachable', 'error']);
});

test('an account that fails to list keeps its sessions', async () => {
  const { events } = await follow({
    laptop: [
      ok([s('a'), s('w', { account: 'work' })]),
      ok([s('a')], [{ account: 'work', error: 'boom' }]),
      ok([s('a')]),
    ],
  });
  assert.deepStrictEqual(events, [
    'added a idle',
    'added w idle',
    'ready',
    'host laptop true work account: boom',
    'host laptop true null',
    'removed w idle',
  ]);
});

test('ready waits for every host, and another host is asked less often', async () => {
  const { events, waits } = await follow({ laptop: [ok([])], hub: [down] });
  assert.deepStrictEqual(events, ['host hub false timed out', 'ready']);
  assert.deepStrictEqual(
    waits.sort((a, b) => a - b),
    [2000, 10000],
  );
  assert.deepStrictEqual((await follow({ laptop: [ok([])] }, { seconds: 5 })).waits, [5000]);
});

test('agents watch checks Claude Code once and lists again each round', async (t) => {
  const home = tmpHome(t);
  dirs(home, ['.claude']);
  const agents = {
    [path.join(home, '.claude')]: [
      { id: 'aaaa0001', kind: 'background', cwd: home, sessionId: 'x', name: 'one', state: 'done' },
    ],
  };
  const fx = fakeExec({ home, agents });
  let rounds = 0;
  const r = await cli(['watch', '--interval', '3'], {
    here: 'laptop',
    hostDeps: hostDeps(home, { exec: fx.exec }),
    wait: async () => ++rounds < 3,
  });
  assert.strictEqual(r.code, 0, r.error?.message);
  assert.deepStrictEqual(
    r.stdout
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l).event),
    ['added', 'ready'],
  );
  assert.deepStrictEqual([fx.calls.length, fx.checks.length], [3, 1]);
  assert.strictEqual((await cli(['watch', '--interval', '0'], { hostDeps: hostDeps(home) })).code, 2);
});
