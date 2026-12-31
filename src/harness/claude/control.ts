/** What it can be told to do with a background session. */

import { Failure } from '../../util/errors.ts';
import { stripAnsi } from '../../util/text.ts';
import { text } from '../../util/unknown.ts';
import type { Machine } from '../contract.ts';
import type { Root, Start } from '../types.ts';
import { lastLine, onRoot } from './program.ts';

export const RC_LINK_WAIT_MS = 12000; // a new session registers its Remote Control id a few seconds after it starts
export const SESSION_ID_WAIT_MS = 5000; // how long a new session has to write down its session id

/** The session, or that Claude Code does not trust the folder. `idle` is one without a first prompt. */
export type Begun = { untrusted: true } | { untrusted?: never; id: string; name: string | null; idle: boolean };

/** Start a background session in a folder, or go on with a conversation there that nothing has open. */
export function startBackground(
  h: Machine,
  root: Root,
  dir: string,
  asked: Start,
  conversation: string | null = null,
): Begun {
  const { name, worktree, model, effort, prompt, remoteControl } = asked;
  // --remote-control takes an optional name, so it must not sit right before the prompt.
  const args = [...(conversation ? ['--resume', conversation] : []), '--bg'];
  if (remoteControl) args.push('--remote-control');
  if (name) args.push('--name', name);
  if (worktree) args.push('--worktree', worktree);
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  if (prompt) args.push('--', prompt);
  const r = onRoot(h, root, args, { cwd: dir, timeout: 90000 });
  const out = stripAnsi(`${r.stdout}\n${r.stderr}`);
  if (out.includes('Workspace not trusted')) return { untrusted: true };
  const m =
    /backgrounded · ([0-9a-f]{6,}) · ([^\n]+)/.exec(out) ?? /backgrounded · ([0-9a-f]{6,})( \([^\n]*)?/.exec(out);
  const [, id, rest = ''] = m ?? [];
  if (r.code !== 0 || !id)
    throw new Failure(
      `claude ${conversation ? '--resume --bg' : '--bg'} failed in ${dir}: ${out.trim().split('\n').pop() || `exit ${r.code}`}`,
    );
  const idle = / \(idle[^)]*\)\s*$/;
  return { id, name: text(rest.replace(idle, '').trim()), idle: idle.test(rest) };
}

/** End a background session's process; its conversation is kept. Gives why it failed, or null. */
export function stopBackground(h: Machine, root: Root, id: string): string | null {
  const r = onRoot(h, root, ['stop', id]);
  return r.code === 0 ? null : `claude stop ${id} failed: ${lastLine(r)}`;
}

/** End a background session and take it off the list of Claude Code; its transcript stays. */
export function removeBackground(h: Machine, root: Root, id: string): void {
  onRoot(h, root, ['stop', id]);
  onRoot(h, root, ['rm', id]);
}

/** The program and arguments that start a sleeping background session again, with its conversation. */
export function respawnArgv(h: Machine, id: string): [string, ...string[]] {
  return [h.programs.claude, 'respawn', id];
}

/**
 * A readable tail of a background session's terminal output (`claude logs`), which is a raw
 * screen stream: cursor moves become line breaks, every other control sequence goes.
 */
export function screenText(raw: string, lines = 15): string {
  const plain = raw.replace(/\x1b\[\d*(?:;\d*)?[HfBE]/g, '\n').replace(/\r/g, '\n');
  const out: string[] = [];
  for (const line of stripAnsi(plain).split('\n')) {
    const t = line.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').replace(/\s+$/, '');
    // Spinner frames and redrawn counters are fragments of a few characters.
    if (t.replace(/[^A-Za-z0-9]/g, '').length < 4) continue;
    if (out.length && out[out.length - 1] === t) continue;
    out.push(t);
  }
  return out.slice(-lines).join('\n');
}

/** What a background session's terminal shows, as text; null when Claude Code cannot say. */
export function screen(h: Machine, root: Root, id: string, lines?: number): string | null {
  const r = onRoot(h, root, ['logs', id]);
  return r.code === 0 ? screenText(r.stdout, lines) : null;
}

/** The arguments that open a background session in the terminal they run in. */
export function attachArgs(id: string): string[] {
  return ['attach', id];
}

/** The arguments that open Claude Code's own list of sessions; those started from it then have Remote Control. */
export function agentViewArgs(remoteControl: boolean): string[] {
  return ['agents', ...(remoteControl ? ['--settings', '{"remoteControlAtStartup":true}'] : [])];
}
