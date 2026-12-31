/** Words for a shell, text from a terminal, and times. */

/** Single-quote a word for sh and zsh. */
export function shq(s: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * A word for the shell a person on that platform pastes it into: sh, or on Windows PowerShell.
 * Double quotes where they do, because cmd reads those too.
 */
export function quote(s: string, platform: NodeJS.Platform): string {
  if (platform !== 'win32') return shq(s);
  if (/^[A-Za-z0-9_+=:./\\~-]+$/.test(s)) return s;
  return /["$`%\u201c-\u201e]|\\$/.test(s) || !s ? `'${s.replace(/['\u2018-\u201b]/g, '$&$&')}'` : `"${s}"`;
}

/** A program and its arguments as one line to paste into that shell. */
export function commandLine(argv: readonly string[], platform: NodeJS.Platform): string {
  const line = argv.map((w) => quote(w, platform)).join(' ');
  // PowerShell takes a quoted first word for a string unless it is called with &.
  return platform === 'win32' && /^['"]/.test(line) ? `& ${line}` : line;
}

/** Remove terminal control sequences. */
export function stripAnsi(s: string): string {
  return s
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-_]/g, '');
}

/**
 * Text as it may reach a terminal. Names, messages and folders come from sessions and other machines, and a
 * control sequence in one could move the cursor, change the title or fill the clipboard.
 */
export function visible(s: string): string {
  return stripAnsi(s).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
}

/** The same as one line of a log, whatever is in it. */
export function oneLine(s: string): string {
  return visible(s.replace(/\s+/g, ' '));
}

/** A time as Claude Code writes it, a number or a text, in milliseconds; NaN for anything else. */
export function toMs(v: unknown): number {
  if (typeof v === 'number') return v;
  return typeof v === 'string' ? Date.parse(v) : NaN;
}

export function isoOrNull(ms: number): string | null {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export const NAME_MAX = 40; // the name of a session where it stands for a sender; previews cut long ones

/** A name that can stand in a line or in quotes: no `"`, `<`, `>` or line breaks, runs of spaces as one, cut short, never empty. */
export function plainName(s: string | null, max = NAME_MAX): string {
  const clean = (s ?? '').replace(/["<>]/g, '').replace(/\s+/g, ' ').trim();
  const cut = clean.length > max ? clean.slice(0, max).trim() : clean;
  return cut || 'unnamed';
}
