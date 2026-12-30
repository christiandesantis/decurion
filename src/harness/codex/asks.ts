/** What a Codex session asks of a person, and the answers it takes. */

import { usage } from '../../util/errors.ts';
import { fields, items, text } from '../../util/unknown.ts';
import type { Ask } from '../types.ts';
import type { Pending } from './client.ts';

const COMMAND = 'item/commandExecution/requestApproval';
const FILES = 'item/fileChange/requestApproval';
const RIGHTS = 'item/permissions/requestApproval';
const QUESTIONS = 'item/tool/requestUserInput';

const questionsOf = (p: Pending) => items(p.params.questions).map(fields);

/** What names a question for as long as it is open. The number of the request is not enough: a server that was started again counts from 0. */
export function askId({ params }: Pending): string {
  return [params.itemId, params.approvalId].flatMap((id) => text(id) ?? []).join('/');
}

/** A question as a person reads it. One without choices can only be answered in the terminal. */
export function askOf(p: Pending): Ask {
  const { method, params } = p;
  const why = text(params.reason);
  const id = askId(p);
  if (method === COMMAND) {
    const choices = items(params.availableDecisions).flatMap((d) => (typeof d === 'string' ? [d] : []));
    const what = text(params.command) ?? 'something';
    return {
      id,
      kind: 'permission',
      text: `run ${what}${why ? ` (${why})` : ''}`,
      choices: choices.length ? choices : ['accept', 'decline', 'cancel'],
    };
  }
  if (method === FILES)
    return {
      id,
      kind: 'permission',
      text: why ?? 'change files',
      choices: ['accept', 'acceptForSession', 'decline', 'cancel'],
    };
  if (method === RIGHTS) return { id, kind: 'permission', text: why ?? 'more rights', choices: ['accept', 'decline'] };
  if (method === QUESTIONS) {
    const questions = questionsOf(p);
    const [only, another] = questions;
    const said = questions.map((q) => text(q.question) ?? '').join('\n');
    // What is secret goes through no command line, where others can read it.
    if (questions.some((q) => q.isSecret === true)) return { id, kind: 'question', text: said, choices: [] };
    const labels = another ? [] : items(only?.options).flatMap((o) => text(fields(o).label) ?? []);
    return { id, kind: 'question', text: said, choices: labels };
  }
  return { id, kind: 'question', text: text(params.message) ?? method, choices: [] };
}

/** Whether a question takes an answer from here at all. */
export function answerable(p: Pending): boolean {
  return p.method === QUESTIONS ? !questionsOf(p).some((q) => q.isSecret === true) : askOf(p).choices.length > 0;
}

/**
 * The answer as Codex takes it. A permission takes one of its choices. Questions take one text each, in
 * their order: a choice, or the person's own words.
 */
export function answerTo(p: Pending, given: readonly string[]): object {
  const { choices } = askOf(p);
  if (p.method === QUESTIONS) {
    const questions = questionsOf(p);
    if (given.length !== questions.length)
      throw usage(`it asks ${questions.length} question${questions.length === 1 ? '' : 's'}, so give as many answers`);
    return { answers: Object.fromEntries(questions.map((q, i) => [text(q.id) ?? '', { answers: [given[i]] }])) };
  }
  const [decision, more] = given;
  if (more !== undefined || decision === undefined || !choices.includes(decision))
    throw usage(`it takes one of ${choices.join(', ')}`);
  if (p.method === RIGHTS)
    return decision === 'accept' ? { permissions: p.params.permissions, scope: 'turn' } : { permissions: {} };
  return { decision };
}
