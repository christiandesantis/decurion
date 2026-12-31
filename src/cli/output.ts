/** Printing an answer, for a person or as JSON. */

import { visible } from '../util/text.ts';

type Write = (s: string) => unknown;

let write: Write = (s) => process.stdout.write(s);

export function out(s: string): void {
  write(s);
}

/** Print words for a person. Some may come from a session, another machine or a pasted text, so none steers the terminal. */
export function tell(text: string): void {
  out(`${visible(text)}\n`);
}

/** Print an answer: the text for a person, or with --json the data. */
export function emit(opts: { json?: boolean | undefined }, text: string, data: object): void {
  if (opts.json) out(`${JSON.stringify(data)}\n`);
  else tell(text);
}

/** Let some time pass. */
export function pause(ms: number): Promise<true> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(true), ms);
  });
}

/** Send what the commands print somewhere else (tests). */
export function setOutput(fn: Write): void {
  write = fn;
}
