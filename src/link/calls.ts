/**
 * What goes over the link beyond the operations of src/host: a message from another machine, and the
 * list as it changes. Both sides use this file.
 */

import { rowId } from '../host/list.ts';
import { isAccountError, isAnswer, isRow, type Answers, type Row } from '../host/protocol.ts';
import { either, isFlag, isText, listOf, orNull, shape, type Guarded } from '../util/unknown.ts';

/** The operations of src/host that go over the link as they are. None of them starts or steers anything. */
export const PLAIN = ['check', 'list', 'find', 'resolve', 'summary', 'search', 'read', 'peek'] as const;

export type Plain = (typeof PLAIN)[number];

/**
 * A message to a session: its words. How it is handed over is up to the harness there. `from` is what
 * the sender calls itself; which machine it is, the gate knows.
 */
export const isMessage = shape({ query: isText, text: isText, from: isText }, { account: isText, verify: isFlag });

export type Message = Guarded<typeof isMessage>;

/** That a message was delivered, and with `verify` whether it was seen. Nothing of the session: a right to message is none to look. */
export const isDelivered = shape({ msgId: isText, seen: orNull(isFlag) });

export type Delivered = Guarded<typeof isDelivered>;

export const isWatch = shape({}, { lastMessage: isFlag, subagents: isFlag });

export type Watch = Guarded<typeof isWatch>;

/** A line of the list as it changes: the whole of it first, and then what is different. */
export const isUpdate = either(
  shape({ whole: isAnswer.list }),
  shape({ changed: listOf(isRow), gone: listOf(isText), errors: listOf(isAccountError) }),
);

export type Update = Guarded<typeof isUpdate>;

type List = Answers['list'];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What makes `before` into `after`; null when nothing does. */
export function updateFrom(before: List | null, after: List): Update | null {
  if (!before) return { whole: after };
  const old = new Map(before.sessions.map((s) => [rowId(s), s]));
  const kept = new Set(after.sessions.map(rowId));
  const changed = after.sessions.filter((s) => !same(old.get(rowId(s)), s));
  const gone = [...old.keys()].filter((id) => !kept.has(id));
  if (!changed.length && !gone.length && same(before.errors, after.errors)) return null;
  return { changed, gone, errors: after.errors };
}

/** The list after an update; null when a change comes before any list. */
export function updated(before: List | null, update: Update): List | null {
  if ('whole' in update) return update.whole;
  if (!before) return null;
  const rows = new Map<string, Row>(before.sessions.map((s) => [rowId(s), s]));
  for (const id of update.gone) rows.delete(id);
  for (const s of update.changed) rows.set(rowId(s), s);
  return { ...before, sessions: [...rows.values()], errors: update.errors };
}
