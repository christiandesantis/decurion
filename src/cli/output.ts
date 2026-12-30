/** Printing an answer, for a person or as JSON. */

const toStdout = (s) => process.stdout.write(s);
let write = toStdout;

export function out(s) {
  write(s);
}

/** Print an answer: the text for a person, or with --json the data. */
export function emit(opts, text, data) {
  out(opts.json ? `${JSON.stringify(data)}\n` : `${text}\n`);
}

/** Let some time pass. */
export function pause(ms) {
  return new Promise((resolve) => {
    setTimeout(() => resolve(true), ms);
  });
}

/** Send what the commands print somewhere else (tests); null puts it back. */
export function setOutput(fn) {
  write = fn || toStdout;
}
