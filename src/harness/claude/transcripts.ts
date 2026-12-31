/**
 * Its transcripts: finding the one of a session, and what the ends of one tell: the last message, the
 * permission mode, where it came from. Turns are in turns.ts.
 */

import fs from 'node:fs';
import path from 'node:path';

import { namesIn, readJson } from '../../util/files.ts';
import { isoOrNull, toMs } from '../../util/text.ts';
import { fields, isFields, items, text, tryJson, type Fields } from '../../util/unknown.ts';
import type { JobState, Origin, Reason, RootRef, Said, Subagent } from '../types.ts';
import { originOf } from './sessions.ts';

/**
 * The transcript of a session on a root: the job's own record of it for a background session,
 * else `<root>/projects/<cwd with every other character a dash>/<sessionId>.jsonl`, else that
 * file under any project folder (a long folder name is shortened there). Null when none exists.
 */
export function transcriptFile(
  root: RootRef,
  s: { sessionId: string | null; cwd?: string | null },
  st: JobState | null,
): string | null {
  const tries: string[] = [];
  if (st?.transcript) tries.push(st.transcript);
  if (s.sessionId && s.cwd)
    tries.push(path.join(root.dir, 'projects', s.cwd.replace(/[^A-Za-z0-9]/g, '-'), `${s.sessionId}.jsonl`));
  for (const f of tries) if (fs.existsSync(f)) return f;
  if (!s.sessionId) return null;
  for (const d of namesIn(path.join(root.dir, 'projects'))) {
    const f = path.join(root.dir, 'projects', d, `${s.sessionId}.jsonl`);
    if (fs.existsSync(f)) return f;
  }
  return null;
}

/**
 * The transcripts an account keeps, by conversation id; those of subagents and copies Claude Code
 * has set aside are not among them.
 */
export function transcripts(root: RootRef): Map<string, string> {
  const base = path.join(root.dir, 'projects');
  const found = new Map<string, string>();
  for (const folder of namesIn(base)) {
    for (const f of namesIn(path.join(base, folder))) {
      const [, id] = CONVERSATION_FILE.exec(f) ?? [];
      if (id) found.set(id, path.join(base, folder, f));
    }
  }
  return found;
}

const FACTS_BYTES = 256 * 1024; // of each end of a transcript that is looked through first for what it says of itself
const LONGEST_BYTES = 16 * 1024 * 1024; // of an end that is looked through when one long entry, such as a picture, fills it
const CONVERSATION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;

/** The JSON lines of a part of a file; a line that is cut or cannot be read is left out. */
function linesOf(fd: number, start: number, length: number): Fields[] {
  const buf = Buffer.alloc(length);
  const part = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, length, start));
  return part.split('\n').map(tryJson).filter(isFields);
}

/** Look through more and more of a file until something is found, up to `all` of it or LONGEST_BYTES. */
function widen<T>(first: number, all: number, look: (bytes: number) => T, found: (seen: T) => boolean) {
  const most = Math.min(all, LONGEST_BYTES);
  for (let bytes = Math.min(first, most); ; bytes = Math.min(bytes * 4, most)) {
    const seen = look(bytes);
    if (bytes === most || found(seen)) return { bytes, seen };
  }
}

/** Whether somebody said something in an entry, at a time that can be read. */
function isSaid(e: Fields): boolean {
  return (e.type === 'user' || e.type === 'assistant') && Number.isFinite(toMs(e.timestamp));
}

/** The entries at the two ends of a transcript, so that something was said in each where that is so; null when it cannot be read. */
function endsOf(file: string): Fields[] | null {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const { size } = fs.fstatSync(fd);
      const holds = (entries: Fields[]) => entries.some(isSaid);
      const head = widen(FACTS_BYTES, size, (n) => linesOf(fd, 0, n), holds);
      if (head.bytes === size) return head.seen;
      // The two may overlap: a line that lies across the end of the first would be in neither otherwise.
      const tail = widen(FACTS_BYTES, size, (n) => linesOf(fd, size - n, n), holds);
      return [...head.seen, ...tail.seen];
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** What a transcript says of its conversation. */
export interface TranscriptFacts {
  origin: Origin; // where it was last continued from
  name: string | null;
  cwd: string | null;
  startedAt: number;
  endedAt: string | null; // when something was last said
  why: Reason; // what its last entry says of how it ended
}

// Tools that ask the person something, so an open call of one is a question and no step.
const ASKING = new Set<unknown>(['AskUserQuestion', 'ExitPlanMode']);

/**
 * How a conversation ended, as far as the last thing in it says: a question or a step that never got its
 * result, or a message that nobody answered. After an answer that came to its end nothing says why.
 */
function endOf(last: Fields | undefined): Reason {
  const { content } = fields(last?.message);
  const parts = items(content).map(fields);
  if (last?.type === 'assistant') {
    const calls = parts.filter((p) => p.type === 'tool_use');
    if (!calls.length) return 'unknown';
    return calls.some((c) => ASKING.has(c.name)) ? 'asked' : 'interrupted';
  }
  // Claude Code writes this when a person stops a turn.
  const said = text(content) ?? parts.map((p) => text(p.text) ?? '').join('');
  return said.startsWith('[Request interrupted by user') ? 'stopped' : 'interrupted';
}

/** What a transcript says of its conversation, from its two ends. Null when nothing was said. */
export function transcriptFacts(file: string): TranscriptFacts | null {
  const entries = endsOf(file) ?? [];
  const said = entries.filter(isSaid);
  const [first] = said;
  if (!first) return null;
  const last = (key: string, from = entries) => text(from.findLast((e) => e[key])?.[key]);
  // What the app sends says that a person wrote it; what a script is given does not.
  const byApp = said.some((e) => e.clientPlatform === 'desktop_app' || fields(e.origin).kind === 'human');
  return {
    origin: said.some((e) => e.sessionKind === 'bg') ? 'background' : originOf(last('entrypoint', said), byApp),
    name: last('customTitle') ?? last('aiTitle'),
    cwd: last('cwd', said),
    startedAt: toMs(first.timestamp),
    endedAt: isoOrNull(toMs(said.at(-1)?.timestamp)),
    why: endOf(said.findLast((e) => !e.isSidechain && !e.isMeta)),
  };
}

// By transcript: its size and time when read, and what was found.
const lastMessages = new Map<string, { size: number; mtimeMs: number; message: Said | null }>();

/**
 * The last thing the session's assistant wrote, from the tail of its transcript, as
 * `{ at, text }`; null when there is none. Kept until the file changes.
 */
export function lastMessage(file: string | null): Said | null {
  if (!file) return null;
  try {
    const { size, mtimeMs } = fs.statSync(file);
    const seen = lastMessages.get(file);
    if (seen?.size === size && seen.mtimeMs === mtimeMs) return seen.message;
    const fd = fs.openSync(file, 'r');
    try {
      const look = (bytes: number) => lastSaid(fd, size - bytes, bytes);
      const { seen: message } = widen(TAIL_BYTES, size, look, (said) => said !== null);
      lastMessages.set(file, { size, mtimeMs, message });
      return message;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** The last thing the assistant wrote in a part of a transcript. */
function lastSaid(fd: number, start: number, length: number): Said | null {
  const buf = Buffer.alloc(length);
  const part = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, length, start));
  for (const line of part.split('\n').reverse()) {
    if (!line.includes('"type":"assistant"')) continue;
    const e = fields(tryJson(line));
    if (e.type !== 'assistant' || e.isSidechain) continue;
    const said = items(fields(e.message).content)
      .map(fields)
      .flatMap((c) => (c.type === 'text' ? [text(c.text) ?? ''] : []))
      .filter(Boolean)
      .join('\n')
      .trim();
    if (!said) continue;
    return { at: text(e.timestamp), text: said };
  }
  return null;
}

/**
 * The subagents of a session, from the `subagents` folder Claude Code keeps next to its
 * transcript, oldest first. `parent` is the subagent that started it, null when the session's
 * own conversation did. A subagent counts as running while its session runs, Claude Code has not
 * written down that it finished, and its transcript changed since `since`, when the session's
 * process started (epoch milliseconds).
 */
export function subagents(
  file: string | null,
  s: { sessionId: string | null; running: boolean },
  since: number | null = null,
): Subagent[] {
  if (!file || !s.sessionId) return [];
  const dir = path.join(path.dirname(file), s.sessionId, 'subagents');
  const found = namesIn(dir).flatMap((name): Subagent[] => {
    const [, id] = /^agent-(.+)\.meta\.json$/.exec(name) ?? [];
    const meta = id ? readJson(path.join(dir, name)) : null;
    if (!id || !isFields(meta)) return [];
    const own = path.join(dir, `agent-${id}.jsonl`);
    const changed = fs.statSync(own, { throwIfNoEntry: false })?.mtimeMs ?? null;
    return [
      {
        id,
        parent: text(meta.parentAgentId),
        type: text(meta.agentType),
        description: text(meta.description),
        model: text(meta.model),
        running: s.running && !meta.finished && changed !== null && changed >= (since ?? 0),
        startedAt: firstTimestamp(own),
        updatedAt: changed === null ? null : new Date(changed).toISOString(),
      },
    ];
  });
  return found.sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)) || a.id.localeCompare(b.id));
}

/** The first timestamp in a transcript, from its first bytes; null when there is none. */
function firstTimestamp(file: string): string | null {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(64 * 1024);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      return /"timestamp":"(\d{4}-[^"]+)"/.exec(buf.toString('utf8', 0, n))?.[1] ?? null;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

const TAIL_BYTES = 1024 * 1024; // the end of a transcript read for a recent entry

/**
 * The last permission mode a transcript records (`bypassPermissions`, `auto`, `default` and so
 * on), read backwards from its end in chunks so a long transcript is not read whole unless the
 * mode was never written; null when there is none or no file.
 */
export function lastPermissionMode(file: string | null): string | null {
  if (!file) return null;
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    const size = fs.fstatSync(fd).size;
    const overlap = 64;
    for (let end = size; end > 0; end -= TAIL_BYTES - overlap) {
      const start = Math.max(0, end - TAIL_BYTES);
      const buf = Buffer.alloc(end - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      const hit = [...buf.toString('utf8').matchAll(/"permissionMode":"([A-Za-z]+)"/g)].at(-1);
      if (hit?.[1]) return hit[1];
      if (start === 0) break;
    }
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

/** Whether the end of a file holds a string. */
function tailHas(file: string, needle: string): boolean {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, TAIL_BYTES);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      return buf.includes(needle);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

/** Whether a message has reached the conversation: its id is in the end of the transcript. */
export function hasMessage(file: string | null, msgId: string | null): boolean {
  return Boolean(file && msgId && tailHas(file, `"msg_id":"${msgId}"`));
}
