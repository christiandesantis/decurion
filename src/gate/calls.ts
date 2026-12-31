/** What one machine can ask another for, and which right each of it needs. */

import { isNumber, isObject, isText, shape, tryJson, type Fields, type Guarded } from '../util/unknown.ts';

/** What a machine can be allowed. None of them holds another. */
export const RIGHTS = ['list', 'read', 'message'] as const;

export type Right = (typeof RIGHTS)[number];

/** The versions of these calls that this one speaks. Within one, keys are only added. */
export const SPEAKS = { oldest: 1, newest: 1 } as const;

/** A list carries what was said too, when that is asked for. */
const listing = (ask: Fields): Right => (ask.lastMessage || ask.subagents ? 'read' : 'list');

const NEEDS: ReadonlyMap<string, (ask: Fields) => Right> = new Map([
  ['check', () => 'list'],
  ['list', listing],
  ['watch', listing],
  ['find', () => 'list'],
  ['resolve', () => 'list'],
  ['summary', () => 'read'],
  ['search', () => 'read'],
  ['read', () => 'read'],
  ['peek', () => 'read'],
  ['message', () => 'message'],
]);

/** The right that a call needs; null for a call that is not known here, for which there is none. */
export function rightFor(op: string, ask: Fields): Right | null {
  return NEEDS.get(op)?.(ask) ?? null;
}

const isCall = shape({ op: isText, ask: isObject, oldest: isNumber, newest: isNumber });

export type Call = Guarded<typeof isCall>;

/** The call in the body of a request; null for anything else. */
export function callIn(body: string): Call | null {
  const call = tryJson(body);
  return isCall(call) ? call : null;
}

export function callBody(op: string, ask: object): string {
  return JSON.stringify({ op, ask, ...SPEAKS });
}

/** Which side of a call has to be updated before the two understand each other; null when they do. */
export function outdated(there: { oldest: number; newest: number }): 'here' | 'there' | null {
  if (there.newest < SPEAKS.oldest) return 'there';
  return there.oldest > SPEAKS.newest ? 'here' : null;
}
