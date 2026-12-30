'use strict';

/** Reading a session: its state, its screen, and its conversation turn by turn. */

const harness = require('../harness');
const { Failure } = require('../util/errors');
const { notOurs, resolve } = require('./find');
const { roots } = require('./folders');

/** State, last message and, for a background session, its recent screen. */
function peek(h, query, { lines = 15, account } = {}) {
  const t = resolve(h, query, { account });
  const s = t.session;
  const root = roots(h).find((r) => r.account === t.root.account);
  const st = s.kind === 'background' ? harness.jobState(root, s.id) : null;
  return {
    ...t,
    detail: st && st.state === 'blocked' ? st.needs || st.detail || null : null,
    result: st && st.output ? st.output.result || null : null,
    lastMessage: harness.lastMessage(harness.transcriptFile(root, s, st)),
    screen: s.id ? harness.screen(h, root, s.id, lines) : null,
    where: notOurs(s),
  };
}

/** The session, its root, its job state (background only) and its transcript file. */
function transcriptTarget(h, req) {
  const t = resolve(h, req.query, req);
  const s = t.session;
  const root = roots(h).find((r) => r.account === t.root.account);
  const st = s.kind === 'background' ? harness.jobState(root, s.id) : null;
  const file = harness.transcriptFile(root, s, st);
  return { t, s, st, file, root };
}

function requireTranscript(file, s) {
  if (!file) throw new Failure(`no transcript for ${s.name || s.id || s.sessionId} on this host`, 'not-found');
}

/**
 * What a session is about and where it stands, without its whole conversation: the job's
 * state for a background session (the status line agent view shows, what it needs, the reply
 * it suggests, the original ask, when it last changed), its name and title, its last few
 * prompts from a person and the assistant's last message, each with its turn number, and the step
 * it was cut off in, when its process ended in the middle of one.
 * Compaction summaries are never used: they go stale.
 * @param {{ query: string, account?: string, prompts?: number }} req
 */
function summary(h, req) {
  const { t, s, st, file, root } = transcriptTarget(h, req);
  const want = req.prompts === undefined ? 3 : Math.max(0, Number(req.prompts) || 0);
  const prompts = [];
  let first = null;
  let last = null;
  let scan = { turns: 0, customTitle: null, aiTitle: null, openCall: null };
  if (file) {
    scan = harness.scanTurns(file, {}, (turn) => {
      if (turn.from === 'user' && turn.prompt) {
        if (!first) first = { turn: turn.turn, at: turn.at, text: turn.prompt };
        prompts.push({ turn: turn.turn, at: turn.at, text: turn.prompt });
        if (prompts.length > want) prompts.shift();
      }
      const texts = turn.items.filter((i) => i.type === 'text');
      if (texts.length)
        last = { turn: turn.turn, at: texts[texts.length - 1].at || turn.at, text: texts[texts.length - 1].text };
    });
  }
  const job = harness.jobFields(st);
  return {
    ...t,
    name: s.name || (st && st.name) || scan.customTitle || null,
    title: scan.aiTitle,
    job,
    intent: (job && job.intent) || (first && first.text) || null,
    intentFrom: job && job.intent ? 'job' : first ? 'transcript' : null,
    turns: scan.turns,
    cutOff: s.running || s.heldElsewhere ? null : scan.openCall,
    prompts: want ? prompts : [],
    lastMessage: last,
    subagents: harness.subagents(file, s, (harness.registry(root).find((e) => e.pid === s.pid) || {}).startedAt),
    transcript: file,
  };
}

/** A short piece of text around the first of the words found in it. */
function snippet(text, words, width = 200) {
  const flat = text.replace(/\s+/g, ' ').trim();
  const low = flat.toLowerCase();
  const at = Math.min(...words.map((w) => low.indexOf(w)).filter((i) => i >= 0));
  const from = Math.max(0, at - Math.floor(width * 0.35));
  const to = Math.min(flat.length, from + width);
  return `${from > 0 ? '...' : ''}${flat.slice(from, to)}${to < flat.length ? '...' : ''}`;
}

/**
 * The turns of a session's transcript that hold every one of the words (any case, part of a
 * word counts), newest first, `limit` from `offset`, each with its turn number and a snippet
 * from the part that holds the most of them. Prompts and the assistant's text are searched;
 * with `tools` also tool calls, their results and meta lines.
 * @param {{ query: string, account?: string, words: string[], limit?: number, offset?: number, tools?: boolean }} req
 */
function search(h, req) {
  const words = (req.words || []).map((w) => String(w).toLowerCase()).filter(Boolean);
  if (!words.length) throw new Failure('give the words to search for', 'usage');
  const limit = req.limit === undefined ? 10 : Number(req.limit);
  const offset = req.offset === undefined ? 0 : Number(req.offset);
  if (!(Number.isInteger(limit) && limit > 0) || !(Number.isInteger(offset) && offset >= 0))
    throw new Failure('--limit takes a positive whole number and --offset zero or more', 'usage');
  const { t, s, file } = transcriptTarget(h, req);
  requireTranscript(file, s);
  const hits = [];
  const scan = harness.scanTurns(file, { tools: Boolean(req.tools) }, (turn) => {
    const parts = [
      { part: 'prompt', text: turn.prompt || '' },
      ...turn.items.map((i) => ({
        part: i.type === 'text' ? 'reply' : i.type,
        text: i.type === 'tool' ? `${i.name} ${i.input}` : i.text,
      })),
    ];
    const lows = parts.map((p) => p.text.toLowerCase());
    if (!words.every((w) => lows.some((l) => l.includes(w)))) return;
    let best = 0;
    let bestN = -1;
    lows.forEach((l, i) => {
      const n = words.filter((w) => l.includes(w)).length;
      if (n > bestN) {
        best = i;
        bestN = n;
      }
    });
    hits.push({
      turn: turn.turn,
      from: turn.from,
      at: turn.at,
      part: parts[best].part,
      snippet: snippet(parts[best].text, words),
    });
  });
  hits.reverse();
  const page = hits.slice(offset, offset + limit);
  return {
    ...t,
    words,
    total: hits.length,
    offset,
    limit,
    next: offset + limit < hits.length ? offset + limit : null,
    turns: scan.turns,
    matches: page,
  };
}

/** `A-B`, `A`, or `A-` (to the last turn) as [from, to|null]. */
function parseTurns(spec) {
  const m = /^\s*(\d+)\s*(?:(-)\s*(\d+)?)?\s*$/.exec(String(spec || ''));
  if (!m) throw new Failure('--turns takes a turn number or a range: 12, 10-14 or 10-', 'usage');
  const from = Number(m[1]);
  const to = m[3] !== undefined ? Number(m[3]) : m[2] ? null : from;
  if (from < 1 || (to !== null && to < from)) throw new Failure('--turns counts from 1 and a range goes up', 'usage');
  return [from, to];
}

/**
 * Some turns of a session's transcript: the message that started each, the assistant's text
 * and a command's output, and with `tools` the tool calls and their results too.
 * @param {{ query: string, account?: string, turns: string, tools?: boolean }} req
 */
function read(h, req) {
  const [from, to] = parseTurns(req.turns);
  const { t, s, file } = transcriptTarget(h, req);
  requireTranscript(file, s);
  const kept = [];
  const scan = harness.scanTurns(file, { tools: Boolean(req.tools) }, (turn) => {
    if (turn.turn >= from && (to === null || turn.turn <= to)) kept.push(turn);
  });
  if (from > scan.turns) throw new Failure(`it has ${scan.turns} turns`, 'not-found');
  return { ...t, from, to: to === null ? scan.turns : Math.min(to, scan.turns), total: scan.turns, turns: kept };
}

module.exports = { parseTurns, snippet, peek, summary, search, read };
