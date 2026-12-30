'use strict';

/** A transcript turn by turn: what starts a turn, what belongs to it, and the text a reader wants of both. */

const { eachLine } = require('../../util/files');

const TOOL_TEXT_MAX = 4000; // a tool result kept for --tools is cut here

function blockText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((c) => (c.type === 'text' ? c.text || '' : c.type === 'image' ? '[image]' : ''))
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
 * @returns {'user'|'peer'|'notification'|'command'|'output'|'meta'|'tool'|'skip'}
 */
function entryKind(e) {
  if (e.isSidechain || e.isCompactSummary || e.isVisibleInTranscriptOnly) return 'skip';
  const c = e.message && e.message.content;
  if (Array.isArray(c) && c.some((x) => x.type === 'tool_result')) return 'tool';
  const text = blockText(c);
  const origin = e.origin && typeof e.origin === 'object' ? e.origin.kind : e.origin;
  if (origin === 'human' || origin === 'channel') return 'user';
  if (origin === 'peer') return 'peer';
  if (origin === 'task-notification' || origin === 'plugin') return 'notification';
  if (/^\s*<command-name>/.test(text)) return 'command';
  if (/^\s*<local-command-(stdout|stderr)>/.test(text)) return 'output';
  // Claude Code writes this when a turn is stopped; nobody typed it.
  if (e.isMeta || /^\[Request interrupted by user/.test(text)) return 'meta';
  if (origin) return 'notification';
  return 'user';
}

/** A message as a reader wants it: a slash command as `/name args`, a notification as its summary and result, reminders gone. */
function cleanText(kind, raw) {
  let t = String(raw).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '');
  if (kind === 'command') {
    const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(t);
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(t);
    if (name) return `${name[1].trim()}${args && args[1].trim() ? ` ${args[1].trim()}` : ''}`;
  }
  if (kind === 'notification') {
    const sum = /<summary>([\s\S]*?)<\/summary>/.exec(t);
    const res = /<result>([\s\S]*?)<\/result>/.exec(t);
    if (sum) return `${sum[1].trim()}${res && res[1].trim() ? `\n${res[1].trim()}` : ''}`;
  }
  if (kind === 'output') t = t.replace(/<\/?local-command-(stdout|stderr)>/g, '');
  return t.trim();
}

function toolInput(input) {
  if (!input || typeof input !== 'object') return String(input || '');
  const main =
    input.command || input.file_path || input.pattern || input.url || input.query || input.description || input.prompt;
  const s = typeof main === 'string' ? main : JSON.stringify(input);
  return s.length > 300 ? `${s.slice(0, 300)}...` : s;
}

/**
 * Walk a transcript turn by turn (see entryKind for what a turn is), calling onTurn with each
 * finished turn: `{ turn, from, at, prompt, items }`, items being the assistant's text, a
 * command's output, and with `tools` the tool calls and their results (cut at 4000
 * characters). Thinking is never kept. Turns count from 1. Also gathers the session's titles, and
 * the last tool call that never got a result.
 * @returns {{ turns: number, customTitle: string|null, aiTitle: string|null, openCall: { tool: string, input: string }|null }}
 */
function scanTurns(file, { tools = false } = {}, onTurn = () => {}) {
  let cur = null;
  let count = 0;
  let customTitle = null;
  let aiTitle = null;
  const open = new Map(); // the tool calls without a result so far, by id
  const begin = (from, at, prompt) => {
    if (cur) onTurn(cur);
    count += 1;
    cur = { turn: count, from, at: at || null, prompt, items: [] };
  };
  eachLine(file, (line) => {
    const isUser = line.includes('"type":"user"');
    const isAssistant = !isUser && line.includes('"type":"assistant"');
    const isTitle =
      !isUser && !isAssistant && (line.includes('"type":"custom-title"') || line.includes('"type":"ai-title"'));
    if (!isUser && !isAssistant && !isTitle) return;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      return;
    }
    if (e.type === 'custom-title' && e.customTitle) customTitle = e.customTitle;
    else if (e.type === 'ai-title' && e.aiTitle) aiTitle = e.aiTitle;
    else if (e.type === 'user') {
      const kind = entryKind(e);
      if (kind === 'skip' || (kind === 'meta' && !tools)) return;
      const c = e.message && e.message.content;
      if (kind === 'tool') {
        for (const r of c) open.delete(r.tool_use_id);
        if (!tools || !cur) return;
        for (const r of c.filter((x) => x.type === 'tool_result')) {
          let text = typeof r.content === 'string' ? r.content : blockText(r.content);
          if (text.length > TOOL_TEXT_MAX)
            text = `${text.slice(0, TOOL_TEXT_MAX)}\n[cut at ${TOOL_TEXT_MAX} characters]`;
          cur.items.push({ type: 'result', error: Boolean(r.is_error), text });
        }
        return;
      }
      const text = cleanText(kind, blockText(c));
      if (kind === 'output' || kind === 'meta') {
        if (!cur) begin('user', e.timestamp, '');
        if (text)
          cur.items.push({
            type: kind,
            text:
              kind === 'meta' && text.length > TOOL_TEXT_MAX
                ? `${text.slice(0, TOOL_TEXT_MAX)}\n[cut at ${TOOL_TEXT_MAX} characters]`
                : text,
          });
        return;
      }
      open.clear(); // whoever wrote after it knew
      begin(kind, e.timestamp, text);
    } else if (e.type === 'assistant' && !e.isSidechain && e.message && Array.isArray(e.message.content)) {
      for (const b of e.message.content) {
        if (b.type === 'text' && b.text && b.text.trim()) {
          if (!cur) begin('user', e.timestamp, '');
          cur.items.push({ type: 'text', at: e.timestamp || null, text: b.text.trim() });
        } else if (b.type === 'tool_use') {
          open.set(b.id, b);
          if (!tools) continue;
          if (!cur) begin('user', e.timestamp, '');
          cur.items.push({ type: 'tool', name: b.name, input: toolInput(b.input) });
        }
      }
    }
  });
  if (cur) onTurn(cur);
  const last = [...open.values()].pop();
  return {
    turns: count,
    customTitle,
    aiTitle,
    openCall: last ? { tool: last.name, input: toolInput(last.input) } : null,
  };
}

module.exports = { entryKind, scanTurns };
