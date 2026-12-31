/**
 * What goes over the link beyond the operations of src/host: a message from another machine, and the
 * list as it changes. Both sides use this file.
 */

import { rowId } from '../host/list.ts';
import { answers, isAccountError, isRow, leftOut, type Answers, type Row } from '../host/protocol.ts';
import {
  either,
  fields,
  form,
  isFlag,
  isText,
  listOf,
  needed,
  orNull,
  shape,
  type Form,
  type Guarded,
} from '../util/unknown.ts';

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
export const isDelivered = shape({ msgId: needed(isText), seen: orNull(isFlag) });

export type Delivered = Guarded<typeof isDelivered>;

export const isWatch = shape({}, { lastMessage: isFlag, subagents: isFlag });

export type Watch = Guarded<typeof isWatch>;

const isWhole = shape({ whole: needed(answers.list) });
const isChange = shape({ changed: needed(listOf(isRow)), gone: listOf(isText), errors: listOf(isAccountError) });

/** A line of the list as it changes: the whole of it first, and then what is different. */
export const isUpdate: Form<Guarded<typeof isWhole> | Guarded<typeof isChange>> = either(
  isWhole,
  form(isChange, (v) => {
    const change = isChange.read(v);
    return change && { ...change, errors: [...change.errors, ...leftOut(fields(v).changed, change.changed)] };
  }),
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
function updated(before: List | null, update: Update): List | null {
  if ('whole' in update) return update.whole;
  if (!before) return null;
  const rows = new Map<string, Row>(before.sessions.map((s) => [rowId(s), s]));
  for (const id of update.gone) rows.delete(id);
  for (const s of update.changed) rows.set(rowId(s), s);
  return { ...before, sessions: [...rows.values()], errors: update.errors };
}

/**
 * Follows a list that another machine sends. That one may send new rows for ever, so what is kept here never holds
 * more than one answer may.
 * @returns what takes each update and gives the list after it; null when a change comes before any list
 */
export function createFollowed(max: number): (update: Update) => List | null {
  let list: List | null = null;
  let sizes = new Map<string, number>(); // of the rows, in characters of JSON
  return (update) => {
    if ('whole' in update) sizes = new Map();
    else for (const id of update.gone) sizes.delete(id);
    for (const s of 'whole' in update ? update.whole.sessions : update.changed)
      sizes.set(rowId(s), JSON.stringify(s).length);
    let size = 0;
    for (const n of sizes.values()) size += n;
    if (size > max) throw new Error('its list grew longer than one answer may be');
    list = updated(list, update);
    return list;
  };
}
