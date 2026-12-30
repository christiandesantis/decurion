/** What only the person may do, and asking them. */

import { harnesses } from '../harness/index.ts';
import { Failure } from '../util/errors.ts';
import type { Deps } from './deps.ts';
import { defaultAsk } from './terminal.ts';

/** The conversation this command runs in, whichever harness keeps it; null outside of one. */
export function selfId(deps: Deps): string | null {
  for (const harness of harnesses) {
    const id = harness.selfId(deps.env ?? process.env);
    if (id !== null) return id;
  }
  return null;
}

/**
 * Refuse a session that runs this. That is a rule and no wall: any program of the same user could do by itself
 * what the command does.
 */
export function onlyThePerson(verb: string, why: string, deps: Deps): void {
  if (selfId(deps) !== null) throw new Failure(`refused: agents ${verb} ${why}`, 'refused');
}

export function ask(question: string, deps: Deps, signal?: AbortSignal): Promise<string> {
  return Promise.resolve((deps.ask ?? defaultAsk)(question, signal));
}

/** A question whose usual answer is no. */
export async function isYes(question: string, deps: Deps, signal?: AbortSignal): Promise<boolean> {
  return /^y(es)?$/i.test((await ask(`${question} [y/N] `, deps, signal)).trim());
}
