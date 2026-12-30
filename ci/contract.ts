/**
 * What every harness is held to (src/harness/contract.ts), with its real program: each ability that a
 * session is said to have is tried through its own call, and what comes of it is looked at. A harness that
 * says it can and cannot fails here, and so does one that leaves out a call it promises.
 */

import assert from 'node:assert';
import fs from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';

import type { Found, Message, Sessions, Turn } from '../src/harness/index.ts';

/** A harness on a machine made up for it, and what differs from one to the other in how a test speaks to it. */
export interface World {
  open: () => Promise<Sessions>; // its account, opened anew as each command does
  folder: string; // where sessions are started
  answer: string; // what its stand-in says to everything
  step: (file: string) => string; // words that make it ask whether it may create a file
  elsewhere: () => Promise<{ conversation: string; end: () => Promise<void> }>; // a session that somebody else started
  slow?: (ms: number) => void; // how long its stand-in thinks
  say: (what: string) => void;
}

async function until<T>(what: string, ask: () => Promise<T | false | null | undefined>, seconds = 45): Promise<T> {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const answer = await ask();
    if (answer !== false && answer !== null && answer !== undefined) return answer;
    if (Date.now() > end) throw new Error(`waited ${seconds} seconds for ${what}`);
    await wait(300);
  }
}

const message = (text: string): Message => ({
  id: crypto.randomUUID(),
  text,
  note: null,
  from: { name: 'reader', address: null, mode: null },
});

const activity = (s: Found) => (s.running ? s.status : 'asleep');

export async function contract({ open, folder, answer, step, slow, elsewhere, say }: World): Promise<void> {
  /** Sessions are open for as long as one command takes, so each thing done here has its own. */
  const using = async <T>(use: (all: Sessions) => T | Promise<T>): Promise<T> => {
    const all = await open();
    try {
      return await use(all);
    } finally {
      all.close();
    }
  };
  const row = (conversation: string, ended = false) =>
    using(async (all) => {
      const s = (await all.list({ ended })).find((x) => x.sessionId === conversation);
      if (s) {
        // Speaking as the person may need the terminal; then it is no call, and `direct` does not name it.
        const { prompt: _prompt, answer: _answer, done, ...others } = s.can;
        if (s.running && s.origin === 'background') assert.ok(done, 'one that runs here can be marked');
        const calls = { ...others, ...Object.fromEntries(s.direct.map((what) => [what, true])) };
        for (const [ability, can] of Object.entries(calls))
          assert.ok(
            !can || Object.hasOwn(all, ability),
            `${ability} is said of ${s.name}, and there is no call for it`,
          );
        assert.strictEqual(
          s.rest === null,
          s.running || s.heldElsewhere,
          'rest is there when nothing runs, and only then',
        );
      }
      return s;
    });
  const is = (conversation: string, what: string) =>
    until(`it to be ${what}`, async () => {
      const s = await row(conversation);
      return s && activity(s) === what ? s : null;
    });
  const turnsOf = async (s: Found) => {
    const turns: Turn[] = [];
    await using((all) => all.read(s, { tools: false }, (turn) => turns.push(turn)));
    return turns;
  };

  const started = await using((all) => all.start(folder, { prompt: 'hello', name: 'one' }));
  assert.ok(!started.untrusted);
  const id = started.session.sessionId;
  assert.ok(id, 'a new session says which conversation it is');
  // It can be idle before its first turn, when there is nothing to read yet.
  const began = await is(id, 'idle');
  const [first] = await until('its answer', async () => {
    const turns = await turnsOf(began);
    return turns[0]?.items.some((i) => i.type === 'text' && i.text === answer) && turns;
  });
  const one = await is(id, 'idle');
  assert.deepStrictEqual([one.name, one.origin, one.cwd, one.found], ['one', 'background', folder, false]);
  assert.deepStrictEqual(
    [one.can.read, one.can.message, one.can.attach, one.can.stop, one.can.wake].join(),
    'true,true,true,true,false',
  );
  assert.ok((await using((all) => all.running())).some((s) => s.sessionId === id));
  assert.deepStrictEqual([first.from, first.prompt], ['user', 'hello']);
  assert.strictEqual((await using((all) => all.lastMessage(one)))?.text, answer);
  say('start: it runs in its folder under its name, and what was said can be read');

  const sent = await using((all) => all.message?.(one, message('the key is in place'), { verify: true }));
  assert.strictEqual(sent?.seen, true);
  const peer = await until('the message', async () => (await turnsOf(one))[1]);
  assert.strictEqual(peer.from, 'peer');
  assert.match(peer.prompt, /the key is in place/);
  say('message: it is there as the words of another session, not of the person');

  const quiet = await is(id, 'idle');
  const line = await using((all) => all.attach?.(quiet));
  assert.ok(line && line.length > 1 && line.every((word) => typeof word === 'string'));

  if (one.direct.length) {
    await using((all) => all.prompt?.(one, step(`${folder}/said-yes`)));
    const waits = await is(id, 'waiting');
    assert.strictEqual((await turnsOf(waits)).at(-1)?.from, 'user', 'what was said for the person counts as theirs');
    const { ask } = waits;
    assert.ok(ask);
    assert.ok(ask.choices.includes('accept'));
    await assert.rejects(using((all) => all.answer?.(waits, 'another question', ['accept'])));
    await using((all) => all.answer?.(waits, ask.id, ['accept']));
    await until('the step to run', () => Promise.resolve(fs.existsSync(`${folder}/said-yes`)));
    await is(id, 'idle');
    say('prompt, answer: as the person, by a call, and only the question that was seen');
    slow?.(30000);
    await using((all) => all.prompt?.(one, 'a long one'));
    const busy = await is(id, 'busy');
    assert.strictEqual(busy.can.interrupt, true);
    await using((all) => all.interrupt?.(busy));
    slow?.(0);
    await is(id, 'idle');
    say('interrupt: the turn ends, the session stays');
  }

  await using((all) => all.message?.(one, message(`\n${step('asked.txt')}\n`), { verify: false }));
  const asks = await is(id, 'waiting');
  assert.ok(asks.needs, 'one that waits says for what');
  say('a step that needs a yes: it waits, and says for what');

  assert.strictEqual(await using((all) => all.stop?.(asks)), null);
  const asleep = await is(id, 'asleep');
  assert.deepStrictEqual([asleep.can.wake, asleep.can.message, asleep.rest?.state], [true, false, 'asleep']);
  say(`stop: asleep, ${asleep.rest?.why}`);

  const woken = await using((all) => all.wake?.(asleep, {}));
  assert.strictEqual(woken?.session.sessionId, id);
  const back = await is(id, 'idle');
  assert.ok((await turnsOf(back)).length >= 2);
  say('wake: the same conversation, with all that was said');
  assert.strictEqual(await using((all) => all.stop?.(back)), null);

  const other = await elsewhere();
  const theirs = await until('the session of somebody else', () => row(other.conversation));
  assert.notStrictEqual(theirs.origin, 'background');
  await other.end();
  const ended = await until('it to end', async () => {
    const s = await row(other.conversation, true);
    return s && !s.running && s;
  });
  assert.ok(ended.can.read);
  assert.strictEqual((await turnsOf(ended))[0]?.from, 'user');
  say(`somebody else's session (${theirs.origin}): listed, and still there to read once it ended`);

  if (ended.can.wake && ended.direct.includes('prompt')) {
    await using((all) => all.prompt?.(ended, 'go on'));
    const goesOn = await is(other.conversation, 'idle');
    assert.strictEqual((await turnsOf(goesOn)).length, 2);
    say('spoken to, it goes on');
  }
  if (!ended.can.take) return;
  const taken = await using((all) => all.take?.(ended, { remoteControl: false }));
  assert.strictEqual(taken?.session.sessionId, other.conversation);
  const ours = await is(other.conversation, 'idle');
  assert.deepStrictEqual([ours.origin, ours.can.stop, ours.can.message], ['background', true, true]);
  assert.strictEqual((await turnsOf(ours)).length, (await turnsOf(ended)).length, 'nothing was said to it');
  say('take: the same conversation goes on in the background');
}
