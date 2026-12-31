/**
 * The harness: the program that thinks and keeps the sessions. Claude Code is the only one so far,
 * so what the rest of this package calls is what src/harness/claude gives. Another one, Codex
 * first, gets a folder beside it that answers the same calls, and this file then says which of them
 * an account belongs to. DESIGN.md lists the calls.
 */

export * from './claude/index.ts';
export type { Machine } from './machine.ts';
export * from './types.ts';
