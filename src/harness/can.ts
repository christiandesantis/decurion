/** How a harness says what can be done with a session. */

import type { Abilities, Elsewhere } from './types.ts';

/**
 * What can be done with a session from here. This is what the commands go by too, so a program
 * that shows only what is true here never offers something that is then refused.
 *
 * | ability | the command |
 * |---|---|
 * | read | `summary`, `search`, `read` |
 * | message | `send`, as another session's words |
 * | attach | `open`, in a terminal |
 * | prompt, answer | typing the person's own words, or the answer to a question, in that terminal |
 * | stop | `stop`, and `park` and `done` ending its process |
 * | done | `done` and `park`, which mark it, asleep too |
 * | wake | `wake` |
 * | interrupt | `interrupt`: the turn ends, the session stays |
 * | take | `take`: go on with a conversation that ended as a background session |
 */
export function abilities({
  read = false,
  message = false,
  attach = false,
  stop = false,
  done = false,
  wake = false,
  take = false,
  interrupt = false,
}: Partial<Abilities> = {}): Abilities {
  return { read, message, prompt: attach, answer: attach, attach, stop, done, wake, take, interrupt };
}

/** Where else a session can be reached than through `agents`. */
export function elsewhere(link: string | null): Elsewhere[] {
  return link ? [{ where: 'remote-control', link }] : [];
}
