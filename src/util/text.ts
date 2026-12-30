'use strict';

/** Words for a shell, text from a terminal, and times. */

/** Single-quote a word for sh and zsh. */
function shq(s) {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(String(s)) ? String(s) : `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/**
 * A word for the shell a person on that platform pastes it into: sh, or on Windows PowerShell.
 * Double quotes where they do, because cmd reads those too.
 */
function quote(s, platform) {
  if (platform !== 'win32') return shq(s);
  const w = String(s);
  if (/^[A-Za-z0-9_+=:./\\~-]+$/.test(w)) return w;
  return /["$`%\u201c-\u201e]|\\$/.test(w) || !w ? `'${w.replace(/['\u2018-\u201b]/g, '$&$&')}'` : `"${w}"`;
}

/** A program and its arguments as one line to paste into that shell. */
function commandLine(argv, platform) {
  const line = argv.map((w) => quote(w, platform)).join(' ');
  // PowerShell takes a quoted first word for a string unless it is called with &.
  return platform === 'win32' && /^['"]/.test(line) ? `& ${line}` : line;
}

/** Remove terminal control sequences. */
function stripAnsi(s) {
  return String(s)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-_]/g, '');
}

function toMs(v) {
  if (v === null || v === undefined || v === '') return NaN;
  return typeof v === 'number' ? v : Date.parse(v);
}

function isoOrNull(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

module.exports = { shq, quote, commandLine, stripAnsi, toMs, isoOrNull };
