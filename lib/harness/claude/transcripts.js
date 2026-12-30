'use strict';

/**
 * Its transcripts: finding the one of a session, and what the ends of one tell: the last message, the
 * permission mode, where it came from. Turns are in turns.js.
 */

const fs = require('node:fs');
const path = require('node:path');

const { readJson } = require('../../util/files');
const { isoOrNull, toMs } = require('../../util/text');
const { originOf } = require('./sessions');

/**
 * The transcript of a session on a root: the job's own record of it for a background session,
 * else `<root>/projects/<cwd with every other character a dash>/<sessionId>.jsonl`, else that
 * file under any project folder (a long folder name is shortened there). Null when none exists.
 */
function transcriptFile(root, s, st) {
  if (!s.sessionId && !(st && st.linkScanPath)) return null;
  const tries = [];
  if (st && st.linkScanPath) tries.push(st.linkScanPath);
  if (s.sessionId && s.cwd)
    tries.push(path.join(root.dir, 'projects', s.cwd.replace(/[^A-Za-z0-9]/g, '-'), `${s.sessionId}.jsonl`));
  for (const f of tries) if (fs.existsSync(f)) return f;
  if (!s.sessionId) return null;
  let dirs = [];
  try {
    dirs = fs.readdirSync(path.join(root.dir, 'projects'));
  } catch {}
  for (const d of dirs) {
    const f = path.join(root.dir, 'projects', d, `${s.sessionId}.jsonl`);
    if (fs.existsSync(f)) return f;
  }
  return null;
}

/**
 * The transcripts an account keeps, by conversation id; those of subagents and copies Claude Code
 * has set aside are not among them.
 * @returns {Map<string, string>}
 */
function transcripts(root) {
  const base = path.join(root.dir, 'projects');
  const found = new Map();
  let folders = [];
  try {
    folders = fs.readdirSync(base);
  } catch {}
  for (const folder of folders) {
    let files = [];
    try {
      files = fs.readdirSync(path.join(base, folder));
    } catch {}
    for (const f of files) {
      const m = CONVERSATION_FILE.exec(f);
      if (m) found.set(m[1], path.join(base, folder, f));
    }
  }
  return found;
}

const FACTS_BYTES = 256 * 1024; // of each end of a transcript that is looked through for what it says of itself
const CONVERSATION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;

/** The JSON lines of a part of a file; a line that is cut or cannot be read is left out. */
function linesOf(fd, start, length) {
  const buf = Buffer.alloc(length);
  const text = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, length, start));
  return text.split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

/**
 * What a transcript says of its conversation, from its two ends: where it was last continued
 * from, its folder and name, when it began and when something was last said. Null when nothing was.
 * @returns {{ origin: string, name: string|null, cwd: string|null, startedAt: number, endedAt: string }|null}
 */
function transcriptFacts(file) {
  let entries;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const { size } = fs.fstatSync(fd);
      const head = Math.min(size, FACTS_BYTES);
      const tail = Math.min(size - head, FACTS_BYTES);
      entries = [...linesOf(fd, 0, head), ...(tail ? linesOf(fd, size - tail, tail) : [])];
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  const said = entries.filter(
    (e) => e && (e.type === 'user' || e.type === 'assistant') && Number.isFinite(toMs(e.timestamp)),
  );
  if (!said.length) return null;
  const last = (key, from = entries) => (from.findLast((e) => e && e[key]) || {})[key] || null;
  const { entrypoint } = said.findLast((e) => e.entrypoint) || {};
  // What the app sends says that a person wrote it; what a script is given does not.
  const byApp = said.some((e) => e.clientPlatform === 'desktop_app' || (e.origin && e.origin.kind === 'human'));
  return {
    origin: said.some((e) => e.sessionKind === 'bg') ? 'background' : originOf(entrypoint, byApp),
    name: last('customTitle') || last('aiTitle'),
    cwd: last('cwd', said),
    startedAt: toMs(said[0].timestamp),
    endedAt: isoOrNull(toMs(said.at(-1).timestamp)),
  };
}

const lastMessages = new Map(); // by transcript: its size and time when read, and what was found

/**
 * The last thing the session's assistant wrote, from the tail of its transcript, as
 * `{ at, text }`; null when there is none. Kept until the file changes.
 */
function lastMessage(file) {
  if (!file) return null;
  let stat;
  let text;
  try {
    stat = fs.statSync(file);
    const seen = lastMessages.get(file);
    if (seen && seen.size === stat.size && seen.mtimeMs === stat.mtimeMs) return seen.message;
    const buf = Buffer.alloc(Math.min(stat.size, 1024 * 1024));
    const fd = fs.openSync(file, 'r');
    try {
      fs.readSync(fd, buf, 0, buf.length, stat.size - buf.length);
    } finally {
      fs.closeSync(fd);
    }
    text = buf.toString('utf8');
  } catch {
    return null;
  }
  let message = null;
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0 && !message; i--) {
    if (!lines[i].includes('"type":"assistant"')) continue;
    let e;
    try {
      e = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (e.type !== 'assistant' || e.isSidechain || !e.message || !Array.isArray(e.message.content)) continue;
    const t = e.message.content
      .filter((c) => c.type === 'text' && c.text)
      .map((c) => c.text)
      .join('\n')
      .trim();
    if (t) message = { at: e.timestamp || null, text: t };
  }
  lastMessages.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, message });
  return message;
}

/**
 * The subagents of a session, from the `subagents` folder Claude Code keeps next to its
 * transcript, oldest first. `parent` is the subagent that started it, null when the session's
 * own conversation did. A subagent counts as running while its session runs, Claude Code has not
 * written down that it finished, and its transcript changed since `since`, when the session's
 * process started (epoch milliseconds).
 * @returns {{ id: string, parent: string|null, type: string|null, description: string|null, model: string|null, running: boolean, startedAt: string|null, updatedAt: string|null }[]}
 */
function subagents(file, s, since = 0) {
  if (!file || !s.sessionId) return [];
  const dir = path.join(path.dirname(file), s.sessionId, 'subagents');
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const m = /^agent-(.+)\.meta\.json$/.exec(name);
    const meta = m && readJson(path.join(dir, name));
    if (!meta) continue;
    let stat = null;
    try {
      stat = fs.statSync(path.join(dir, `agent-${m[1]}.jsonl`));
    } catch {}
    out.push({
      id: m[1],
      parent: meta.parentAgentId || null,
      type: meta.agentType || null,
      description: meta.description || null,
      model: meta.model || null,
      running: Boolean(s.running && !meta.finished && stat && stat.mtimeMs >= since),
      startedAt: firstTimestamp(path.join(dir, `agent-${m[1]}.jsonl`)),
      updatedAt: stat ? new Date(stat.mtimeMs).toISOString() : null,
    });
  }
  return out.sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)) || a.id.localeCompare(b.id));
}

/** The first timestamp in a transcript, from its first bytes; null when there is none. */
function firstTimestamp(file) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(64 * 1024);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const m = /"timestamp":"(\d{4}-[^"]+)"/.exec(buf.toString('utf8', 0, n));
      return m ? m[1] : null;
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
function lastPermissionMode(file) {
  if (!file) return null;
  let fd;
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
      const hits = [...buf.toString('utf8').matchAll(/"permissionMode":"([A-Za-z]+)"/g)];
      if (hits.length) return hits[hits.length - 1][1];
      if (start === 0) break;
    }
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

/** Whether the end of a file holds a string. */
function tailHas(file, needle) {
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
function hasMessage(file, msgId) {
  return Boolean(file && msgId && tailHas(file, `"msg_id":"${msgId}"`));
}

module.exports = {
  transcriptFile,
  transcripts,
  transcriptFacts,
  lastMessage,
  subagents,
  lastPermissionMode,
  hasMessage,
};
