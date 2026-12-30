/**
 * Two machines that run different versions read each other. What an earlier one answered is in
 * test/recorded, made by record.ts there; later.json is invented: it has words, keys and gaps that this
 * version does not know.
 */

import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { answers, type Answers, type FarOp } from '../src/host/protocol.ts';
import { isUpdate } from '../src/link/calls.ts';
import { fromReport } from '../src/reach/report.ts';
import { tmpHome, write } from './helpers.ts';
import { answersOf } from './recorded/record.ts';

const recorded = (version: string) =>
  JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'recorded', `${version}.json`), 'utf8'));
const EARLIER = recorded('before-0.4.0');
const SAME = recorded('0.4.0');
const LATER = recorded('later');
const OPS = ['check', 'list', 'find', 'resolve', 'summary', 'search', 'read', 'peek'] as const;

function read<O extends FarOp>(op: O, from: unknown): Answers[O] {
  const answer = answers[op].read(from);
  assert.ok(answer !== undefined, `${op} can be read`);
  assert.ok(answers[op](answer), `${op} is then exactly of this version`);
  return answer;
}

const NAMES = ['flaky', 'invoices', 'imports', 'docs', null];

test('every answer of an earlier version can be read, and what it did not know yet is empty', () => {
  for (const op of OPS) read(op, EARLIER[op]);
  const { sessions, errors } = read('list', EARLIER.list);
  assert.deepStrictEqual([sessions.map((s) => s.name), errors], [NAMES, []]);
  for (const s of sessions) {
    assert.deepStrictEqual([s.rest, s.since, s.formerKey, s.ask, s.direct], [null, null, null, null, []]);
    assert.deepStrictEqual([s.can.read, s.can.done, s.can.take, s.can.interrupt], [true, false, false, false]);
    assert.strictEqual(s.harness, 'unknown');
  }
  assert.deepStrictEqual(read('read', EARLIER.read).turns, EARLIER.read.turns);
});

test('what this version says itself comes back as it was', () => {
  for (const op of OPS) assert.deepStrictEqual(read(op, SAME[op]), SAME[op], op);
});

test('words and keys of a later version cost what they say, and nothing else', () => {
  for (const op of OPS) read(op, LATER[op]);
  const { sessions, errors } = read('list', LATER.list);
  assert.deepStrictEqual(
    sessions.map((s) => s.name),
    NAMES,
  );
  assert.deepStrictEqual(errors, [
    { account: 'unknown', error: '1 of its sessions cannot be read by this version of agents' },
  ]);
  const [flaky, invoices, imports, docs, ended] = sessions;
  assert.deepStrictEqual(
    [flaky.class, flaky.direct, flaky.ask, flaky.elsewhere, flaky.subagents?.[0].parent],
    ['running', ['prompt'], null, SAME.list.sessions[0].elsewhere, null],
  );
  assert.deepStrictEqual([invoices.sleep?.mark, invoices.rest?.why], [null, 'unknown']);
  assert.deepStrictEqual(
    [imports.class, imports.harness, imports.sleep?.claim, imports.rest],
    ['asleep-other', 'unknown', '', { state: 'asleep', why: 'unknown', since: null }],
  );
  assert.deepStrictEqual([docs.kind, docs.origin, docs.status], ['interactive', 'unknown', 'dreaming']);
  assert.ok(!Object.values(docs.can).includes(true), 'an ability that is not named is none');
  assert.deepStrictEqual([ended.origin, ended.rest?.why, ended.lastMessage], ['unknown', 'unknown', undefined]);
  assert.ok(sessions.every((s) => !('costs' in s) && !('steer' in s.can)));

  const [turn] = read('read', LATER.read).turns;
  assert.strictEqual(turn.from, 'unknown', 'never taken for the person');
  assert.deepStrictEqual(turn.items.slice(-1), [{ type: 'meta', text: 'a red till' }]);
  const [match] = read('search', LATER.search).matches;
  assert.deepStrictEqual([match.from, match.part], ['unknown', 'meta']);
});

test('changes of a list are read in the same way', () => {
  const [flaky, , broken] = LATER.list.sessions;
  const update = isUpdate.read({ changed: [flaky, broken], gone: ['x', 7], later: 1 });
  assert.ok(update && 'changed' in update);
  assert.deepStrictEqual([update.changed.length, update.gone, update.errors.length], [1, ['x'], 1]);
  const whole = isUpdate.read({ whole: LATER.list });
  assert.ok(whole && 'whole' in whole && whole.whole.sessions.length === 5);
  for (const other of [{}, null, { gone: [] }, { whole: {} }]) assert.strictEqual(isUpdate.read(other), undefined);
});

/** The same value with one thing in it changed, for every place in it. */
function* spoiled(value: unknown, junk: unknown): Generator {
  yield junk;
  if (Array.isArray(value))
    for (const [i, x] of value.entries()) for (const y of spoiled(x, junk)) yield value.with(i, y);
  else if (typeof value === 'object' && value !== null)
    for (const [key, x] of Object.entries(value)) for (const y of spoiled(x, junk)) yield { ...value, [key]: y };
}

test('one thing that is wrong or missing costs one session at most, whatever and wherever it is', () => {
  const list = SAME.list;
  for (const junk of [undefined, null, '', 'a-new-word', -1, true, {}, [], [[]]]) {
    for (const op of OPS)
      for (const bad of spoiled(SAME[op], junk)) {
        const answer = answers[op].read(bad);
        assert.ok(answer === undefined || answers[op](answer));
      }
    for (const [i, s] of list.sessions.entries())
      for (const bad of spoiled(s, junk)) {
        const { sessions, errors } = read('list', { ...list, sessions: list.sessions.with(i, bad) });
        assert.ok(sessions.length === 5 || (sessions.length === 4 && errors.length === 1), JSON.stringify(bad));
      }
  }
});

test('what stands in a command to paste is a plain word, whoever sent it', () => {
  const [s] = SAME.list.sessions;
  for (const bad of ['x; rm -rf ~', '$(id)', '-rf', '\x1b[2J', 'a b', '../x']) {
    const { sessions } = read('list', {
      ...SAME.list,
      sessions: [{ ...s, id: bad, sessionId: bad, key: `default/${bad}` }],
    });
    assert.deepStrictEqual([sessions[0].id, sessions[0].sessionId, sessions[0].key], [null, null, null], bad);
    assert.strictEqual(read('list', { ...SAME.list, sessions: [{ ...s, account: bad }] }).sessions.length, 0, bad);
  }
});

/** The kind of every value, by its place. Lists are looked at as far as their first entry. */
function kinds(value: unknown, at = ''): string[] {
  if (Array.isArray(value)) return [`${at} list`, ...(value.length ? kinds(value[0], `${at}[]`) : [])];
  if (typeof value !== 'object' || value === null) return [`${at} ${value === null ? 'null' : typeof value}`];
  return Object.entries(value).flatMap(([key, x]) => kinds(x, `${at}.${key}`));
}

test('an earlier version finds in the answers of this one all that it knows', async (t) => {
  const now = JSON.parse(JSON.stringify(await answersOf(tmpHome(t))));
  const missing = (then: unknown, today: unknown) => {
    const there = new Set(kinds(today));
    return kinds(then).filter((k) => !there.has(k));
  };
  for (const op of OPS) assert.deepStrictEqual(missing(SAME[op], now[op]), [], op);
  for (const [i, s] of EARLIER.list.sessions.entries())
    assert.deepStrictEqual(missing(s, now.list.sessions[i]), [], s.name);
});

test('a report of another version is read by the same rules', (t) => {
  const file = path.join(tmpHome(t), 'report.json');
  const at = '2026-11-30T20:00:00.000Z';
  const sessions = LATER.list.sessions.map((s: { key: string }) => ({ ...s, host: 'tablet', key: `tablet/${s.key}` }));
  write(file, { schema: 1, ok: true, at, here: 'tablet', sessions });
  const r = fromReport('tablet', file, { op: 'list' });
  assert.ok(r.ok);
  assert.deepStrictEqual(
    r.result.sessions.map((s) => s.name),
    NAMES,
  );
  assert.ok(r.result.sessions.every((s) => s.reported && !s.can.read && s.key?.startsWith('default/')));
});
