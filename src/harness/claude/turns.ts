/** A transcript turn by turn: what starts a turn, what belongs to it, and the text a reader wants of both. */

import { eachLine } from '../../util/files.ts';
import { fields, isFields, items, text, tryJson, type Fields } from '../../util/unknown.ts';
import type { ToolCall, Turn, TurnFrom } from '../types.ts';

const TOOL_TEXT_MAX = 4000; // a tool result kept for --tools is cut here
const KINDS = ['"type":"user"', '"type":"assistant"', '"type":"custom-title"', '"type":"ai-title"'];

/** What a whole transcript tells besides its turns. */
export interface Scan {
  turns: number;
  customTitle: string | null;
  aiTitle: string | null;
  openCall: ToolCall | null; // the last tool call that never got a result
}

/** The first characters of something long, and that it was cut. */
function cut(long: string): string {
  return long.length > TOOL_TEXT_MAX ? `${long.slice(0, TOOL_TEXT_MAX)}\n[cut at ${TOOL_TEXT_MAX} characters]` : long;
}

function blockText(content: unknown): string {
  if (typeof content === 'string') return content;
  return items(content)
    .map(fields)
    .map((c) => (c['type'] === 'text' ? text(c['text']) : c['type'] === 'image' ? '[image]' : null))
    .filter(Boolean)
    .join('\n');
}

/**
 * Where a user entry starts a turn, and as what. A turn starts at each message that comes into
 * the conversation from outside the model: `user` (a person's prompt, typed, queued, through
 * a channel, or the first prompt of a background session), `peer` (another session
 * or subagent's message), `notification` (a background task or plugin telling the session
 * something), `command` (a slash command). Everything else (tool results, skill bodies and
 * other meta lines, a command's output) belongs to the turn it is in, and compaction summaries
 * belong to none.
 */
export function entryKind(e: Fields): TurnFrom | 'output' | 'meta' | 'tool' | 'skip' {
  if (e['isSidechain'] || e['isCompactSummary'] || e['isVisibleInTranscriptOnly']) return 'skip';
  const c = fields(e['message'])['content'];
  if (items(c).some((x) => fields(x)['type'] === 'tool_result')) return 'tool';
  const said = blockText(c);
  const origin = isFields(e['origin']) ? e['origin']['kind'] : e['origin'];
  if (origin === 'human' || origin === 'channel') return 'user';
  if (origin === 'peer') return 'peer';
  if (origin === 'task-notification' || origin === 'plugin') return 'notification';
  if (/^\s*<command-name>/.test(said)) return 'command';
  if (/^\s*<local-command-(stdout|stderr)>/.test(said)) return 'output';
  // Claude Code writes this when a turn is stopped; nobody typed it.
  if (e['isMeta'] || /^\[Request interrupted by user/.test(said)) return 'meta';
  if (origin) return 'notification';
  return 'user';
}

/** A message as a reader wants it: a slash command as `/name args`, a notification as its summary and result, reminders gone. */
function cleanText(kind: TurnFrom | 'output' | 'meta', raw: string): string {
  const whole = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '');
  const tagged = (tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(whole)?.[1]?.trim();
  if (kind === 'command') {
    const name = tagged('command-name');
    const args = tagged('command-args');
    if (name !== undefined) return `${name}${args ? ` ${args}` : ''}`;
  }
  if (kind === 'notification') {
    const summary = tagged('summary');
    const result = tagged('result');
    if (summary !== undefined) return `${summary}${result ? `\n${result}` : ''}`;
  }
  return (kind === 'output' ? whole.replace(/<\/?local-command-(stdout|stderr)>/g, '') : whole).trim();
}

// The keys of a tool's input that say most of what it does, the best first.
const MAIN_INPUT = ['command', 'file_path', 'pattern', 'url', 'query', 'description', 'prompt'];

function toolInput(input: unknown): string {
  if (typeof input === 'string') return input;
  if (typeof input !== 'object' || input === null) return '';
  const main = MAIN_INPUT.map((key) => fields(input)[key]).find(Boolean);
  const s = typeof main === 'string' ? main : JSON.stringify(input);
  return s.length > 300 ? `${s.slice(0, 300)}...` : s;
}

/**
 * Walk a transcript turn by turn (see entryKind for what a turn is), calling onTurn with each
 * finished turn: `{ turn, from, at, prompt, items }`, items being the assistant's text, a
 * command's output, and with `tools` the tool calls and their results (cut at 4000
 * characters). Thinking is never kept. Turns count from 1. Also gathers the session's titles, and
 * the last tool call that never got a result.
 */
export function scanTurns(file: string, { tools = false } = {}, onTurn: (turn: Turn) => void = () => {}): Scan {
  const scan: Scan = { turns: 0, customTitle: null, aiTitle: null, openCall: null };
  const state: { turn: Turn | null } = { turn: null };
  const open = new Map<unknown, ToolCall>(); // the tool calls without a result so far, by id
  const begin = (from: TurnFrom, at: unknown, prompt: string): Turn => {
    if (state.turn) onTurn(state.turn);
    scan.turns += 1;
    state.turn = { turn: scan.turns, from, at: text(at), prompt, items: [] };
    return state.turn;
  };
  // A transcript can start in the middle of a turn, whose prompt is then not known.
  const turnAt = (at: unknown): Turn => state.turn ?? begin('user', at, '');

  const user = (e: Fields): void => {
    const kind = entryKind(e);
    if (kind === 'skip' || (kind === 'meta' && !tools)) return;
    const content = fields(e['message'])['content'];
    if (kind === 'tool') {
      const results = items(content).map(fields);
      for (const r of results) open.delete(r['tool_use_id']);
      if (!tools || !state.turn) return;
      for (const r of results.filter((x) => x['type'] === 'tool_result'))
        state.turn.items.push({ type: 'result', error: Boolean(r['is_error']), text: cut(blockText(r['content'])) });
      return;
    }
    const said = cleanText(kind, blockText(content));
    if (kind === 'output' || kind === 'meta') {
      const turn = turnAt(e['timestamp']);
      if (said) turn.items.push({ type: kind, text: kind === 'meta' ? cut(said) : said });
      return;
    }
    open.clear(); // whoever wrote after it knew
    begin(kind, e['timestamp'], said);
  };

  const assistant = (e: Fields): void => {
    if (e['isSidechain']) return;
    for (const b of items(fields(e['message'])['content']).map(fields)) {
      const said = b['type'] === 'text' ? text(b['text'])?.trim() : null;
      if (said) turnAt(e['timestamp']).items.push({ type: 'text', at: text(e['timestamp']), text: said });
      if (b['type'] !== 'tool_use') continue;
      const call = { tool: text(b['name']) ?? '', input: toolInput(b['input']) };
      open.set(b['id'], call);
      if (tools) turnAt(e['timestamp']).items.push({ type: 'tool', name: call.tool, input: call.input });
    }
  };

  eachLine(file, (line) => {
    // Most lines are neither, and reading one as JSON costs more than looking for these.
    if (!KINDS.some((kind) => line.includes(kind))) return;
    const e = fields(tryJson(line));
    if (e['type'] === 'custom-title') scan.customTitle = text(e['customTitle']) ?? scan.customTitle;
    else if (e['type'] === 'ai-title') scan.aiTitle = text(e['aiTitle']) ?? scan.aiTitle;
    else if (e['type'] === 'user') user(e);
    else if (e['type'] === 'assistant') assistant(e);
  });
  if (state.turn) onTurn(state.turn);
  scan.openCall = [...open.values()].at(-1) ?? null;
  return scan;
}
