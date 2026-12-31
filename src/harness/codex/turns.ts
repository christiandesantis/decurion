/** What was said in a Codex conversation, in our turns. */

import { fields, isNumber, items, text, type Fields } from '../../util/unknown.ts';
import type { Scan, ToolCall, Turn, TurnFrom } from '../types.ts';

const TOOL_TEXT_MAX = 4000; // a result kept for --tools is cut here

function cut(long: string): string {
  return long.length > TOOL_TEXT_MAX ? `${long.slice(0, TOOL_TEXT_MAX)}\n[cut at ${TOOL_TEXT_MAX} characters]` : long;
}

/** A time in milliseconds as ISO text; null for anything else. */
export function timeOf(ms: unknown): string | null {
  return isNumber(ms) && Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** The words of a person's message; what is no text is named. */
function wordsOf(content: unknown): string {
  return items(content)
    .map(fields)
    .map((c) => (c.type === 'text' ? text(c.text) : `[${text(c.type) ?? 'something'}]`))
    .filter(Boolean)
    .join('\n');
}

const FROM: Readonly<Record<string, TurnFrom>> = { delegation: 'peer', automation: 'notification' };

/** What a message from outside starts a turn with; null for what the session did itself. */
function opening(item: Fields): { from: TurnFrom; prompt: string } | null {
  if (item.type === 'userMessage') return { from: 'user', prompt: wordsOf(item.content) };
  if (item.type !== 'functionCallOutput') return null;
  return { from: FROM[text(item.kind) ?? ''] ?? 'notification', prompt: text(item.output) ?? '' };
}

/** What a session did in one step: what it ran, and what came of it. Null for a step that is none. */
function stepOf(item: Fields): { call: ToolCall; result: { error: boolean; text: string } | null } | null {
  const over = item.status !== 'inProgress';
  const failed = item.status === 'failed' || item.status === 'declined';
  if (item.type === 'commandExecution') {
    const said = text(item.aggregatedOutput) ?? '';
    const call = { tool: 'command', input: text(item.command) ?? '' };
    return { call, result: over ? { error: failed, text: said } : null };
  }
  if (item.type === 'fileChange') {
    const files = items(item.changes).flatMap((c) => text(fields(c).path) ?? []);
    return {
      call: { tool: 'edit', input: files.join(' ') },
      result: over ? { error: failed, text: text(item.status) ?? '' } : null,
    };
  }
  if (item.type === 'mcpToolCall' || item.type === 'dynamicToolCall') {
    const tool = [text(item.server) ?? text(item.namespace), text(item.tool)].filter(Boolean).join('.');
    return {
      call: { tool, input: JSON.stringify(item.arguments ?? null).slice(0, 300) },
      result: over ? { error: failed, text: text(item.status) ?? '' } : null,
    };
  }
  return null;
}

/**
 * Turns the turns of Codex, oldest first, into ours. One of Codex can hold several messages, because a
 * person may add to a turn that is under way, and each of them starts one of ours.
 */
export function createTurns({ tools }: { tools: boolean }, onTurn: (turn: Turn) => void) {
  const state: { turn: Turn | null; count: number; openCall: ToolCall | null } = {
    turn: null,
    count: 0,
    openCall: null,
  };
  const begin = (from: TurnFrom, at: string | null, prompt: string): Turn => {
    if (state.turn) onTurn(state.turn);
    state.count += 1;
    state.turn = { turn: state.count, from, at, prompt, items: [] };
    return state.turn;
  };
  return {
    add: (codexTurn: Fields): void => {
      const started = isNumber(codexTurn.startedAt) ? timeOf(codexTurn.startedAt * 1000) : null;
      state.openCall = null;
      for (const item of items(codexTurn.items).map(fields)) {
        const at = timeOf(item.startedAtMs) ?? started;
        const from = opening(item);
        if (from) {
          begin(from.from, at, from.prompt);
          continue;
        }
        const into = (state.turn ?? begin('notification', at, '')).items;
        const said = item.type === 'agentMessage' ? text(item.text) : null;
        if (said) into.push({ type: 'text', at, text: said });
        const step = stepOf(item);
        if (!step) continue;
        state.openCall = step.result ? null : step.call;
        if (!tools) continue;
        into.push({ type: 'tool', name: step.call.tool, input: step.call.input });
        if (step.result) into.push({ type: 'result', error: step.result.error, text: cut(step.result.text) });
      }
    },
    end: (): Pick<Scan, 'turns' | 'openCall'> => {
      if (state.turn) onTurn(state.turn);
      state.turn = null;
      return { turns: state.count, openCall: state.openCall };
    },
  };
}
