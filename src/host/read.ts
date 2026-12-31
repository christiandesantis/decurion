/** Reading a session: its state, its screen, and its conversation turn by turn. */

import type { Scan, Sessions, Turn } from '../harness/index.ts';
import { Failure } from '../util/errors.ts';
import { notOurs, resolve } from './find.ts';
import type { Host } from './context.ts';
import { accountOf } from './folders.ts';
import { withSessions } from './list.ts';
import type { Answers, Asked, Row, Target } from './protocol.ts';

interface Which {
  query: string;
  account?: string | undefined;
}

/** A session, and something that is done with its harness while it is open. */
async function reading<T>(h: Host, req: Which, use: (all: Sessions, t: Target) => Promise<T>): Promise<T> {
  const t = await resolve(h, req.query, req);
  return withSessions(h, accountOf(h, t), (all) => use(all, t));
}

/** State, last message and, for a background session, its recent screen. */
export function peek(h: Host, req: Asked['peek']): Promise<Answers['peek']> {
  return reading(h, req, async (all, t) => {
    const { session: s } = t;
    return {
      ...t,
      detail: s.job?.state === 'blocked' ? (s.job.needs ?? s.job.detail) : null,
      result: s.job?.result ?? null,
      lastMessage: await all.lastMessage(s),
      screen: (await all.screen?.(s, req.lines)) ?? null,
      where: notOurs(s),
    };
  });
}

/** Refuse what has no conversation to read. */
function requireRead(scan: Scan, s: Row): void {
  if (!scan.file) throw new Failure(`no transcript for ${s.name || s.id || s.sessionId} on this host`, 'not-found');
}

/**
 * What a session is about and where it stands, without its whole conversation: the job's
 * state for a background session (the status line agent view shows, what it needs, the reply
 * it suggests, the original ask, when it last changed), its name and title, its last few
 * prompts from a person and the assistant's last message, each with its turn number, and the step
 * it was cut off in, when its process ended in the middle of one.
 * Compaction summaries are never used: they go stale.
 */
export function summary(h: Host, req: Asked['summary']): Promise<Answers['summary']> {
  return reading(h, req, async (all, t) => {
    const { session: s } = t;
    const want = Math.max(0, req.prompts ?? 3);
    const prompts: Answers['summary']['prompts'] = [];
    const ends: { first: string | null; last: Answers['summary']['lastMessage'] } = { first: null, last: null };
    const scan = await all.read(s, { tools: false }, ({ turn, from, at, prompt, items }) => {
      if (from === 'user' && prompt) {
        ends.first ??= prompt;
        prompts.push({ turn, at, text: prompt });
        if (prompts.length > want) prompts.shift();
      }
      const said = items.findLast((i) => i.type === 'text');
      if (said) ends.last = { turn, at: said.at ?? at, text: said.text };
    });
    const { job } = s;
    return {
      ...t,
      name: s.name ?? scan.customTitle,
      title: scan.aiTitle,
      job,
      intent: job?.intent ?? ends.first,
      intentFrom: job?.intent ? 'job' : ends.first ? 'transcript' : null,
      turns: scan.turns,
      cutOff: s.running || s.heldElsewhere ? null : scan.openCall,
      prompts,
      lastMessage: ends.last,
      subagents: await all.subagents(s),
      transcript: scan.file,
    };
  });
}

/** A short piece of text around the first of the words found in it. */
export function snippet(text: string, words: readonly string[], width = 200): string {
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
 */
export async function search(h: Host, req: Asked['search']): Promise<Answers['search']> {
  const words = req.words.map((w) => w.toLowerCase()).filter(Boolean);
  if (!words.length) throw new Failure('give the words to search for', 'usage');
  const { limit = 10, offset = 0 } = req;
  if (!(Number.isInteger(limit) && limit > 0) || !(Number.isInteger(offset) && offset >= 0))
    throw new Failure('--limit takes a positive whole number and --offset zero or more', 'usage');
  return reading(h, req, async (all, t) => {
    const hits: Answers['search']['matches'] = [];
    const scan = await all.read(t.session, { tools: req.tools ?? false }, ({ turn, from, at, prompt, items }) => {
      const parts = [
        { part: 'prompt' as const, text: prompt },
        ...items.map((i) => ({
          part: i.type === 'text' ? ('reply' as const) : i.type,
          text: i.type === 'tool' ? `${i.name} ${i.input}` : i.text,
        })),
      ].map((p) => ({ ...p, holds: words.filter((w) => p.text.toLowerCase().includes(w)) }));
      if (!words.every((w) => parts.some((p) => p.holds.includes(w)))) return;
      const best = parts.reduce((a, b) => (b.holds.length > a.holds.length ? b : a));
      hits.push({ turn, from, at, part: best.part, snippet: snippet(best.text, words) });
    });
    requireRead(scan, t.session);
    hits.reverse();
    const next = offset + limit < hits.length ? offset + limit : null;
    const matches = hits.slice(offset, offset + limit);
    return { ...t, words, total: hits.length, offset, limit, next, turns: scan.turns, matches };
  });
}

/** `A-B`, `A`, or `A-` (to the last turn) as [from, to|null]. */
export function parseTurns(spec: string): [from: number, to: number | null] {
  const m = /^\s*(\d+)\s*(?:(-)\s*(\d+)?)?\s*$/.exec(spec);
  if (!m) throw new Failure('--turns takes a turn number or a range: 12, 10-14 or 10-', 'usage');
  const from = Number(m[1]);
  const to = m[3] !== undefined ? Number(m[3]) : m[2] ? null : from;
  if (from < 1 || (to !== null && to < from)) throw new Failure('--turns counts from 1 and a range goes up', 'usage');
  return [from, to];
}

/**
 * Some turns of a session's transcript: the message that started each, the assistant's text
 * and a command's output, and with `tools` the tool calls and their results too.
 */
export async function read(h: Host, req: Asked['read']): Promise<Answers['read']> {
  const [from, to] = parseTurns(req.turns);
  return reading(h, req, async (all, t) => {
    const turns: Turn[] = [];
    const scan = await all.read(t.session, { tools: req.tools ?? false }, (turn) => {
      if (turn.turn >= from && (to === null || turn.turn <= to)) turns.push(turn);
    });
    requireRead(scan, t.session);
    const total = scan.turns;
    if (from > total) throw new Failure(`it has ${total} turns`, 'not-found');
    return { ...t, from, to: Math.min(to ?? total, total), total, turns };
  });
}
