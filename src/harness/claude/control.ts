/** What it can be told to do with a background session. */

import { Failure } from '../../util/errors.ts';
import { stripAnsi } from '../../util/text.ts';
import { lastLine, onRoot } from './program.ts';

export const RC_LINK_WAIT_MS = 12000; // a new session registers its Remote Control id a few seconds after it starts
export const SESSION_ID_WAIT_MS = 5000; // how long a new session has to write down its session id

/**
 * Start a background session in a folder.
 * @returns {{ untrusted: true } | { id: string, name: string|null, idle: boolean }} `untrusted` when Claude Code does not trust the folder
 */
export function startBackground(h, root, dir, { name, worktree, model, effort, prompt, remoteControl }) {
  // --remote-control takes an optional name, so it must not sit right before the prompt.
  const args = ['--bg'];
  if (remoteControl) args.push('--remote-control');
  if (name) args.push('--name', name);
  if (worktree) args.push('--worktree', worktree);
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  if (prompt) args.push('--', prompt);
  const r = onRoot(h, root, args, { cwd: dir, timeout: 90000 });
  const out = stripAnsi(`${r.stdout}\n${r.stderr}`);
  if (/Workspace not trusted/.test(out)) return { untrusted: true };
  const m =
    /backgrounded · ([0-9a-f]{6,}) · ([^\n]+)/.exec(out) || /backgrounded · ([0-9a-f]{6,})( \([^\n]*)?/.exec(out);
  if (r.code !== 0 || !m)
    throw new Failure(`claude --bg failed in ${dir}: ${out.trim().split('\n').pop() || `exit ${r.code}`}`);
  return {
    id: m[1],
    name: (m[2] || '').replace(/ \(idle[^)]*\)\s*$/, '').trim() || null,
    idle: / \(idle[^)]*\)\s*$/.test(m[2] || ''),
  };
}

/** End a background session's process; its conversation is kept. Gives why it failed, or null. */
export function stopBackground(h, root, id) {
  const r = onRoot(h, root, ['stop', id]);
  return r.code === 0 ? null : `claude stop ${id} failed: ${lastLine(r)}`;
}

/** The program and arguments that start a sleeping background session again, with its conversation. */
export function respawnArgv(h, id) {
  return [h.program, 'respawn', id];
}

/**
 * A readable tail of a background session's terminal output (`claude logs`), which is a raw
 * screen stream: cursor moves become line breaks, every other control sequence goes.
 */
export function screenText(raw, lines = 15) {
  const text = String(raw)
    .replace(/\x1b\[\d*(?:;\d*)?[HfBE]/g, '\n')
    .replace(/\r/g, '\n');
  const out = [];
  for (const line of stripAnsi(text).split('\n')) {
    const t = line.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').replace(/\s+$/, '');
    // Spinner frames and redrawn counters are fragments of a few characters.
    if ((t.match(/[A-Za-z0-9]/g) || []).length < 4) continue;
    if (out.length && out[out.length - 1] === t) continue;
    out.push(t);
  }
  return out.slice(-lines).join('\n');
}

/** What a background session's terminal shows, as text; null when Claude Code cannot say. */
export function screen(h, root, id, lines) {
  const r = onRoot(h, root, ['logs', id]);
  return r.code === 0 ? screenText(r.stdout, lines) : null;
}

/** The arguments that open a background session in the terminal they run in. */
export function attachArgs(id) {
  return ['attach', id];
}

/** The arguments that open Claude Code's own list of sessions; those started from it then have Remote Control. */
export function agentViewArgs(remoteControl) {
  return ['agents', ...(remoteControl ? ['--settings', '{"remoteControlAtStartup":true}'] : [])];
}
