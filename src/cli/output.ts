'use strict';

/** Printing an answer, for a person or as JSON. */

const toStdout = (s) => process.stdout.write(s);
let write = toStdout;

function out(s) {
  write(s);
}

/** Print an answer: the text for a person, or with --json the data. */
function emit(opts, text, data) {
  out(opts.json ? `${JSON.stringify(data)}\n` : `${text}\n`);
}

/** Let some time pass. */
function pause(ms) {
  return new Promise((resolve) => {
    setTimeout(() => resolve(true), ms);
  });
}

/** Send what the commands print somewhere else (tests); null puts it back. */
function setOutput(fn) {
  write = fn || toStdout;
}

module.exports = { out, emit, pause, setOutput };
