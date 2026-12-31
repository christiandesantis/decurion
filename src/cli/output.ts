/** Printing an answer, for a person or as JSON. */

import { visible } from '../util/text.ts';

type Write = (s: string) => unknown;

const toStdout: Write = (s) => process.stdout.write(s);
let write = toStdout;

export function out(s: string): void {
  write(s);
}

/** Print an answer: the text for a person, or with --json the data. */
export function emit(opts: { json?: boolean | undefined }, text: string, data: object): void {
  out(opts.json ? `${JSON.stringify(data)}\n` : `${visible(text)}\n`);
}

/** Let some time pass. */
export function pause(ms: number): Promise<true> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(true), ms);
  });
}

/** Send what the commands print somewhere else (tests); null puts it back. */
export function setOutput(fn: Write | null): void {
  write = fn ?? toStdout;
}
