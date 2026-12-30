'use strict';

/**
 * What `agents` knows of Claude Code: its commands, the files it keeps and what is in them, and how
 * a session takes a message. Everything else in this package works on what these functions give
 * and names no file or flag of Claude Code. DESIGN.md says which parts Claude Code documents.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { HostError, shq, readJson, systemProgram, isScript, shimTarget, findExe, findBin, samePath, realOrSelf, stripAnsi, eachLine, toMs, isoOrNull } = require('./base');

// The oldest Claude Code this works with: it reads --bg only before a bare --, and 2.1.281 and
// 2.1.257 brought the trust check and resuming in place that this also relies on.
const MIN_CLAUDE = '2.1.299';

// --- the program ----------------------------------------------------------------------------

/** The command lines of the running processes by pid; on Windows the program names, which are quicker to get. */
function processTable(platform, exec, env) {
  const table = new Map();
  const r = platform === 'win32' ? exec(systemProgram(env, 'tasklist.exe'), ['/FO', 'CSV', '/NH']) : exec('ps', ['-axo', 'pid=,command=']);
  for (const line of r.stdout.split('\n')) {
    const m = platform === 'win32' ? /^"([^"]*)","(\d+)"/.exec(line) : /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m) table.set(Number(platform === 'win32' ? m[2] : m[1]), platform === 'win32' ? m[1] : m[2]);
  }
  return table;
}

/**
 * Whether a pid is a live Claude Code process. `claude agents --json` can carry the pid of a
 * process that has exited, and after a reboot that pid may belong to something else.
 */
function makeLiveCheck(platform, exec, env) {
  let table = null;
  return (pid) => {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
    } catch (e) {
      if (e.code !== 'EPERM') return false;
    }
    if (platform === 'linux') {
      try {
        return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('claude');
      } catch {
        return false;
      }
    }
    table = table || processTable(platform, exec, env);
    // Without a list of programs, a live pid is all there is to go by.
    if (platform === 'win32') return !table.size || /^(claude|\d+\.\d+\.\d+)/i.test(table.get(pid) || '');
    return (table.get(pid) || '').includes('claude');
  };
}

/** Where `claude` is on Windows: the one that is named, PATH, or where the installer, npm or WinGet puts it. */
function claudeExe(home, env, named) {
  if (named) return (isScript(named) && shimTarget(named)) || named;
  return findExe('claude', env, [
    path.join(home, '.local', 'bin', 'claude.exe'),
    path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm', 'claude.cmd'),
    path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Microsoft', 'WinGet', 'Links', 'claude.exe'),
  ]);
}

const checkedClaude = new WeakMap(); // the binary each exec was last checked with

/** The `claude` to run: AGENTS_CLAUDE_BIN, else the one the config names, else the first on PATH, else where its installers put it. */
function claudeProgram(home, env, platform, configured) {
  const named = env.AGENTS_CLAUDE_BIN || configured;
  if (platform === 'win32') return claudeExe(home, env, named);
  return named || findBin('claude', env, [path.join(home, '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude']);
}

/** Whether version `a` (`2.1.299`) is older than `b`. */
function olderThan(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

/**
 * Check that Claude Code is installed here and new enough. A version line this cannot read
 * passes, so a change to it does not lock anyone out.
 * @throws {HostError} code `claude-missing` or `claude-old`
 */
function requireClaude(h) {
  // Once per process is enough, and `agents watch` lists many times in one.
  if (checkedClaude.get(h.exec) === h.claudeBin) return;
  if (h.platform === 'win32' && isScript(h.claudeBin)) throw new HostError(`${h.claudeBin} is a script, and this cannot tell which program it runs. Set AGENTS_CLAUDE_BIN to the path of claude.exe, or "claude" in the config file.`, 'claude-missing');
  const r = h.exec(h.claudeBin, ['--version'], { cwd: h.home, env: h.env, timeout: 30000 });
  if (r.missing) throw new HostError(`Claude Code is not installed on this host, or not on PATH (looked for ${h.claudeBin}). Install it from https://code.claude.com/docs/en/setup, or set "claude" in the config file, or AGENTS_CLAUDE_BIN, to its path.`, 'claude-missing');
  const m = /(\d+\.\d+\.\d+)/.exec(r.stdout);
  if (r.code !== 0) throw new HostError(`${h.claudeBin} --version failed: ${(r.stderr || r.stdout).trim().split('\n').pop() || `exit ${r.code}`}`, 'claude-missing');
  if (m && olderThan(m[1], MIN_CLAUDE)) throw new HostError(`Claude Code ${m[1]} is too old: agents needs ${MIN_CLAUDE} or later. Update it with: claude update`, 'claude-old');
  checkedClaude.set(h.exec, h.claudeBin);
}

/**
 * Check that an account is signed in, from the exit code and JSON of `claude auth status`. An
 * answer this cannot read passes; Claude Code then reports the problem itself.
 * @throws {HostError} code `claude-login`, with the command that signs in
 */
function requireLogin(h, root) {
  const r = h.exec(h.claudeBin, ['auth', 'status'], { cwd: h.home, env: rootEnv(h, root), timeout: 30000 });
  if (r.code === 0) return;
  let status = null;
  try {
    status = JSON.parse(r.stdout);
  } catch {}
  if (status && status.loggedIn === false) throw new HostError(`Claude Code is not signed in on the ${root.account} account. Sign in with: ${rootPrefix(root, h.platform)}claude auth login`, 'claude-login');
}

// --- accounts -------------------------------------------------------------------------------

/** The default account's config folder: the caller's CLAUDE_CONFIG_DIR when no configured account has it, else `~/.claude`. */
function defaultDir(h) {
  const usual = path.join(h.home, '.claude');
  if (!h.env.CLAUDE_CONFIG_DIR) return usual;
  const dir = path.resolve(h.env.CLAUDE_CONFIG_DIR);
  return h.config.accounts.some((a) => samePath(a.configDir, dir)) ? usual : dir;
}

/** A config folder as an account root. Claude Code keeps `.claude.json` inside it, except for `~/.claude`, whose file is next to it. */
function makeRoot(h, account, dir) {
  const plain = samePath(dir, path.join(h.home, '.claude'));
  return { account, dir, plain, configFile: plain ? path.join(h.home, '.claude.json') : path.join(dir, '.claude.json') };
}

/** The environment that puts `claude` on an account; for `~/.claude` that is no CLAUDE_CONFIG_DIR at all. */
function rootEnv(h, root) {
  const env = { ...h.env };
  // Windows takes any case of the name for the same variable, a copy of the environment does not.
  for (const k of Object.keys(env)) if (k === 'CLAUDE_CONFIG_DIR' || (h.platform === 'win32' && k.toUpperCase() === 'CLAUDE_CONFIG_DIR')) delete env[k];
  if (!root.plain) env.CLAUDE_CONFIG_DIR = root.dir;
  return env;
}

/** The same as a shell prefix for a command a person runs: empty for `~/.claude`. */
function rootPrefix(root, platform) {
  if (root.plain) return '';
  return platform === 'win32' ? `$env:CLAUDE_CONFIG_DIR = '${root.dir.replace(/'/g, "''")}'; ` : `CLAUDE_CONFIG_DIR=${shq(root.dir)} `;
}

/**
 * Whether Claude Code has the folder trusted on that account. Trust is kept per folder in
 * `.claude.json` and covers the folders below it. Null when that file cannot be read.
 */
function trusted(root, dir) {
  const cfg = readJson(root.configFile);
  if (!cfg) return null;
  // On Windows it writes them with /, and the case of a path means nothing.
  const key = (p) => (process.platform === 'win32' ? p.replace(/\\/g, '/').toLowerCase() : p);
  const accepted = new Set(Object.entries(cfg.projects || {}).filter(([, v]) => v && v.hasTrustDialogAccepted).map(([p]) => key(p)));
  // Claude Code records the real path, which differs under a linked folder.
  return [...new Set([dir, realOrSelf(dir)])].some((from) => {
    for (let p = from; ; p = path.dirname(p)) {
      if (accepted.has(key(p))) return true;
      if (path.dirname(p) === p) return false;
    }
  });
}

// --- its list, its registry and its jobs ------------------------------------------------------

// Where a session comes from. Claude Code runs a background one itself, whatever it was started from.
const ORIGINS = ['background', 'terminal', 'desktop', 'editor', 'script', 'cloud', 'unknown'];

// By the `entrypoint` of a process, whose values Claude Code documents for its telemetry. What a
// session of an app or an editor runs in its shell inherits the name.
const ORIGIN_OF = {
  cli: 'terminal', 'claude-desktop': 'desktop', 'claude-desktop-3p': 'desktop', 'local-agent': 'desktop', 'claude-vscode': 'editor',
  'sdk-cli': 'script', 'sdk-ts': 'script', 'sdk-py': 'script', remote: 'cloud', remote_desktop: 'cloud', remote_mobile: 'cloud',
};

/** Where a process comes from. `byApp` is a second sign that the desktop app itself drives it, without which its name is only inherited. */
function originOf(entrypoint, byApp) {
  const origin = Object.hasOwn(ORIGIN_OF, String(entrypoint)) ? ORIGIN_OF[entrypoint] : 'unknown';
  return origin === 'desktop' && !byApp ? 'unknown' : origin;
}

/** What a failed `claude` command said, in one line. */
function lastLine(r) {
  return stripAnsi(r.stderr || r.stdout).trim().split('\n').pop() || `exit ${r.code}`;
}

/** Run `claude` on an account, in the home folder unless told otherwise. */
function onRoot(h, root, args, opts = {}) {
  return h.exec(h.claudeBin, args, { cwd: h.home, env: rootEnv(h, root), ...opts });
}

/**
 * An account's sessions as `claude agents --json --all` gives them. `--all` always, because
 * without it Claude Code leaves out a sleeping session whose state is `done`, which is the one
 * that claims it finished.
 */
function listed(h, root) {
  const r = onRoot(h, root, ['agents', '--json', '--all'], { timeout: 30000 });
  if (r.code !== 0) throw new HostError(`claude agents --json failed on the ${root.account} account: ${lastLine(r)}`);
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new HostError(`claude agents --json printed something that is not JSON on the ${root.account} account`);
  }
}

/**
 * The sessions with a process on an account, from the file each keeps while it runs. A file left
 * by one that crashed is among them, so check the pid.
 * @returns {{ pid: number, background: boolean, id: string|null, sessionId: string|null, name: string|null, cwd: string|null, origin: string, status: string|null, statusAt: number|null, startedAt: number|null, link: string|null, socket: string|null, protocol: number|undefined }[]}
 */
function registry(root) {
  const dir = path.join(root.dir, 'sessions');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {}
  return files.map((f) => readJson(path.join(dir, f))).filter((e) => e && e.pid).map((e) => ({
    pid: e.pid, background: e.kind === 'bg', id: e.jobId || null, sessionId: e.sessionId || null, name: e.name || null, cwd: e.cwd || null, status: e.status || null,
    origin: e.kind === 'bg' ? 'background' : originOf(e.entrypoint, Boolean(e.hostSessionId)),
    statusAt: e.statusUpdatedAt || null, startedAt: e.startedAt || null, link: rcLink(e.bridgeSessionId), socket: e.messagingSocketPath || null, protocol: e.peerProtocol,
  }));
}

/** The claude.ai address of a Remote Control session id. */
function rcLink(bridgeId) {
  return bridgeId ? `https://claude.ai/code/${String(bridgeId).replace(/^cse_/, 'session_')}` : null;
}

/**
 * A readable tail of a background session's terminal output (`claude logs`), which is a raw
 * screen stream: cursor moves become line breaks, every other control sequence goes.
 */
function screenText(raw, lines = 15) {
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

/** What a job's saved state says about the work, for `ls` and `summary`; null without one. */
function jobFields(st) {
  if (!st) return null;
  return {
    state: st.state || null, tempo: st.tempo || null, detail: st.detail || null, needs: st.needs || null,
    suggestedReply: st.suggestedReply || null, intent: st.intent || null, updatedAt: st.updatedAt || null,
    result: (st.output && st.output.result) || null,
  };
}

/** Look up a job's saved state on a root. */
function jobState(root, id) {
  return id ? readJson(path.join(root.dir, 'jobs', id, 'state.json')) : null;
}

/** The ids of an account's background sessions that Claude Code still keeps. */
function jobIds(root) {
  try {
    return fs.readdirSync(path.join(root.dir, 'jobs')).filter((id) => /^[0-9a-f]{6,}$/.test(id)).sort();
  } catch {
    return [];
  }
}

/** The background sessions a supervisor that has died still had running. */
function strandedIds(h, root) {
  const roster = readJson(path.join(root.dir, 'daemon', 'roster.json'));
  return roster && roster.workers && !h.isLive(roster.supervisorPid) ? Object.keys(roster.workers) : [];
}

// --- what it can be told to do --------------------------------------------------------------

/** Whether a background job is a shell command (`claude --bg --exec`), which has no conversation. */
function isShellCommand(st) {
  return Boolean(st && st.template === 'exec');
}

/**
 * Why a background session cannot be opened or started again, in words that follow its name; null
 * when it can. `heldElsewhere` is a conversation another process has open, which Claude Code refuses. The
 * other two it would do, but not as asked: a shell command (`claude --bg --exec`) would run once
 * more, and a session whose transcript is gone would be sent its first prompt again.
 * @param {{ running: boolean, heldElsewhere: boolean }} s
 * @param {object|null} st its job state
 * @param {string|null} transcript
 */
function wontOpen(s, st, transcript) {
  if (isShellCommand(st)) return 'is a shell command and no session; starting it again would run it again';
  if (s.heldElsewhere) return 'has its conversation open in another process, and Claude Code opens it only once';
  if (!s.running && st && st.linkScanPath && !transcript) return 'has no conversation left on this disk, so starting it again would send it its first prompt again';
  return null;
}

/**
 * Start a background session in a folder.
 * @returns {{ untrusted: true } | { id: string, name: string|null, idle: boolean }} `untrusted` when Claude Code does not trust the folder
 */
function startBackground(h, root, dir, { name, worktree, model, effort, prompt, remoteControl }) {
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
  const m = /backgrounded · ([0-9a-f]{6,}) · ([^\n]+)/.exec(out) || /backgrounded · ([0-9a-f]{6,})( \([^\n]*)?/.exec(out);
  if (r.code !== 0 || !m) throw new HostError(`claude --bg failed in ${dir}: ${out.trim().split('\n').pop() || `exit ${r.code}`}`);
  return { id: m[1], name: (m[2] || '').replace(/ \(idle[^)]*\)\s*$/, '').trim() || null, idle: / \(idle[^)]*\)\s*$/.test(m[2] || '') };
}

/** End a background session's process; its conversation is kept. Gives why it failed, or null. */
function stopBackground(h, root, id) {
  const r = onRoot(h, root, ['stop', id]);
  return r.code === 0 ? null : `claude stop ${id} failed: ${lastLine(r)}`;
}

/** The program and arguments that start a sleeping background session again, with its conversation. */
function respawnArgv(h, id) {
  return [h.claudeBin, 'respawn', id];
}

/** What a background session's terminal shows, as text; null when Claude Code cannot say. */
function screen(h, root, id, lines) {
  const r = onRoot(h, root, ['logs', id]);
  return r.code === 0 ? screenText(r.stdout, lines) : null;
}

/** The arguments that open a background session in the terminal they run in. */
function attachArgs(id) {
  return ['attach', id];
}

/** The arguments that open Claude Code's own list of sessions; those started from it then have Remote Control. */
function agentViewArgs(remoteControl) {
  return ['agents', ...(remoteControl ? ['--settings', '{"remoteControlAtStartup":true}'] : [])];
}

// --- transcripts ----------------------------------------------------------------------------

const TOOL_TEXT_MAX = 4000; // a tool result kept for --tools is cut here

/**
 * The transcript of a session on a root: the job's own record of it for a background session,
 * else `<root>/projects/<cwd with every other character a dash>/<sessionId>.jsonl`, else that
 * file under any project folder (a long folder name is shortened there). Null when none exists.
 */
function transcriptFile(root, s, st) {
  if (!s.sessionId && !(st && st.linkScanPath)) return null;
  const tries = [];
  if (st && st.linkScanPath) tries.push(st.linkScanPath);
  if (s.sessionId && s.cwd) tries.push(path.join(root.dir, 'projects', s.cwd.replace(/[^A-Za-z0-9]/g, '-'), `${s.sessionId}.jsonl`));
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
    const t = e.message.content.filter((c) => c.type === 'text' && c.text).map((c) => c.text).join('\n').trim();
    if (t) message = { at: e.timestamp || null, text: t };
  }
  lastMessages.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, message });
  return message;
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
  const said = entries.filter((e) => e && (e.type === 'user' || e.type === 'assistant') && Number.isFinite(toMs(e.timestamp)));
  if (!said.length) return null;
  const last = (key, from = entries) => (from.findLast((e) => e && e[key]) || {})[key] || null;
  const { entrypoint } = said.findLast((e) => e.entrypoint) || {};
  // What the app sends says that a person wrote it; what a script is given does not.
  const byApp = said.some((e) => e.clientPlatform === 'desktop_app' || (e.origin && e.origin.kind === 'human'));
  return {
    origin: said.some((e) => e.sessionKind === 'bg') ? 'background' : originOf(entrypoint, byApp),
    name: last('customTitle') || last('aiTitle'), cwd: last('cwd', said), startedAt: toMs(said[0].timestamp), endedAt: isoOrNull(toMs(said.at(-1).timestamp)),
  };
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
      id: m[1], parent: meta.parentAgentId || null, type: meta.agentType || null, description: meta.description || null, model: meta.model || null,
      running: Boolean(s.running && !meta.finished && stat && stat.mtimeMs >= since),
      startedAt: firstTimestamp(path.join(dir, `agent-${m[1]}.jsonl`)), updatedAt: stat ? new Date(stat.mtimeMs).toISOString() : null,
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

function blockText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((c) => (c.type === 'text' ? c.text || '' : c.type === 'image' ? '[image]' : '')).filter(Boolean).join('\n');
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
  const main = input.command || input.file_path || input.pattern || input.url || input.query || input.description || input.prompt;
  const s = typeof main === 'string' ? main : JSON.stringify(input);
  return s.length > 300 ? `${s.slice(0, 300)}...` : s;
}

/**
 * Walk a transcript turn by turn (see entryKind for what a turn is), calling onTurn with each
 * finished turn: `{ turn, from, at, prompt, items }`, items being the assistant's text, a
 * command's output, and with `tools` the tool calls and their results (cut at 4000
 * characters). Thinking is never kept. Also gathers the session's titles. Turns count from 1.
 * @returns {{ turns: number, customTitle: string|null, aiTitle: string|null }}
 */
function scanTurns(file, { tools = false } = {}, onTurn = () => {}) {
  let cur = null;
  let count = 0;
  let customTitle = null;
  let aiTitle = null;
  const begin = (from, at, prompt) => {
    if (cur) onTurn(cur);
    count += 1;
    cur = { turn: count, from, at: at || null, prompt, items: [] };
  };
  eachLine(file, (line) => {
    const isUser = line.includes('"type":"user"');
    const isAssistant = !isUser && line.includes('"type":"assistant"');
    const isTitle = !isUser && !isAssistant && (line.includes('"type":"custom-title"') || line.includes('"type":"ai-title"'));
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
        if (!tools || !cur) return;
        for (const r of c.filter((x) => x.type === 'tool_result')) {
          let text = typeof r.content === 'string' ? r.content : blockText(r.content);
          if (text.length > TOOL_TEXT_MAX) text = `${text.slice(0, TOOL_TEXT_MAX)}\n[cut at ${TOOL_TEXT_MAX} characters]`;
          cur.items.push({ type: 'result', error: Boolean(r.is_error), text });
        }
        return;
      }
      const text = cleanText(kind, blockText(c));
      if (kind === 'output' || kind === 'meta') {
        if (!cur) begin('user', e.timestamp, '');
        if (text) cur.items.push({ type: kind, text: kind === 'meta' && text.length > TOOL_TEXT_MAX ? `${text.slice(0, TOOL_TEXT_MAX)}\n[cut at ${TOOL_TEXT_MAX} characters]` : text });
        return;
      }
      begin(kind, e.timestamp, text);
    } else if (e.type === 'assistant' && !e.isSidechain && e.message && Array.isArray(e.message.content)) {
      for (const b of e.message.content) {
        if (b.type === 'text' && b.text && b.text.trim()) {
          if (!cur) begin('user', e.timestamp, '');
          cur.items.push({ type: 'text', at: e.timestamp || null, text: b.text.trim() });
        } else if (b.type === 'tool_use' && tools) {
          if (!cur) begin('user', e.timestamp, '');
          cur.items.push({ type: 'tool', name: b.name, input: toolInput(b.input) });
        }
      }
    }
  });
  if (cur) onTurn(cur);
  return { turns: count, customTitle, aiTitle };
}

// --- the supervisor's log, and why a session sleeps -------------------------------------------

const LOG_READ_MAX = 4 * 1024 * 1024; // the most of a supervisor log read at once; older lines are skipped
const LOG_HEAD_BYTES = 64; // the log's first bytes, compared to tell a rotated or rewritten log from a grown one
const SHUTDOWN_KILL_WINDOW_MS = 60000; // a supervisor kills its workers moments after it logs its shutdown
const REAPED_KEYS = ['deadEpochReapedAt', 'reapedMidWorkAt', 'reapedUnsettledAt'];

/** The supervisor's log of an account. */
function logFile(root) {
  return path.join(root.dir, 'daemon.log');
}

/**
 * One line of a root's `daemon.log` as a lifecycle event, or null for a line that is not one:
 * `[ts] [supervisor] shutting down (cause=x, ...)`, a supervisor start, and the `[bg]` lines
 * `bg retire <id>: <cause>, idle <N>[, ...]`, `bg settled <id> (<reason>)` and
 * `bg claimed|claimed-spare|spawned <id>`. The format is Claude Code's own and may change.
 */
function parseLogLine(line) {
  const m = /^\[([^\]]+)\] \[(\w+)\] (.*)$/.exec(line);
  if (!m) return null;
  const [, at, who, msg] = m;
  if (who === 'supervisor') {
    const sd = /^shutting down \(cause=([^,)\s]+)/.exec(msg);
    if (sd) return { at, kind: 'shutdown', cause: sd[1] };
    if (/daemon start|^workers=/.test(msg)) return { at, kind: 'supervisor-start' };
    return null;
  }
  if (who !== 'bg') return null;
  let x = /^bg retire ([0-9a-f]{6,}): ([A-Za-z-]+), idle ([^,\s]+)/.exec(msg);
  if (x) return { at, kind: 'retire', id: x[1], cause: x[2], idle: x[3] };
  x = /^bg settled ([0-9a-f]{6,}) \(([^)]*)\)/.exec(msg);
  if (x) return { at, kind: 'settled', id: x[1], reason: x[2] };
  x = /^bg (?:claimed-spare|claimed|spawned) ([0-9a-f]{6,})/.exec(msg);
  if (x) return { at, kind: 'started', id: x[1] };
  return null;
}

/**
 * Fold one event into a root's record, which keeps each session's last lifecycle event:
 * `started`, `retired` (with its cause and idle time), `killed` (`claude stop`),
 * `killed-by-shutdown` (a kill within moments of a supervisor's shutdown line, with its cause)
 * or `ended` (it settled some other way). The settle that follows a retire stays part of the
 * retire. Folding the same lines twice gives the same record.
 */
function applyLogEvent(rec, e) {
  if (e.kind === 'shutdown') {
    rec.shutdown = { cause: e.cause, at: e.at };
    return;
  }
  if (e.kind === 'supervisor-start') {
    rec.shutdown = null;
    return;
  }
  if (e.kind === 'started') {
    // A claim means a supervisor is running again.
    rec.shutdown = null;
    rec.sessions[e.id] = { event: 'started', at: e.at };
    return;
  }
  if (e.kind === 'retire') {
    rec.sessions[e.id] = { event: 'retired', at: e.at, cause: e.cause, idle: e.idle };
    return;
  }
  if (e.reason === 'killed') {
    const sd = rec.shutdown;
    const gap = sd ? Date.parse(e.at) - Date.parse(sd.at) : NaN;
    rec.sessions[e.id] = gap >= 0 && gap <= SHUTDOWN_KILL_WINDOW_MS ? { event: 'killed-by-shutdown', at: e.at, cause: sd.cause } : { event: 'killed', at: e.at };
    return;
  }
  const prev = rec.sessions[e.id];
  if (prev && prev.event === 'retired') {
    prev.settled = e.reason;
    return;
  }
  rec.sessions[e.id] = { event: 'ended', at: e.at, reason: e.reason };
}

/**
 * The whole lines a log gained since `saved` (`{ ino, head, headLen, offset }`), and where the
 * next read starts. A log that was replaced, truncated or rewritten (another inode, a size
 * below the offset, or other first bytes) is read from its start; more than LOG_READ_MAX is
 * cut to its tail. A last line still being written is left for the next read. Null when the
 * log does not exist.
 */
function readLogSince(file, saved) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    const st = fs.fstatSync(fd);
    const headLen = saved && saved.headLen <= st.size ? saved.headLen : Math.min(LOG_HEAD_BYTES, st.size);
    const headBuf = Buffer.alloc(headLen);
    fs.readSync(fd, headBuf, 0, headLen, 0);
    const head = headBuf.toString('base64');
    const same = saved && saved.ino === st.ino && saved.head === head && saved.offset <= st.size;
    let start = same ? saved.offset : 0;
    let cut = false;
    if (st.size - start > LOG_READ_MAX) {
      start = st.size - LOG_READ_MAX;
      cut = true;
    }
    const buf = Buffer.alloc(st.size - start);
    if (buf.length) fs.readSync(fd, buf, 0, buf.length, start);
    const end = buf.lastIndexOf(0x0a) + 1;
    // A cut lands mid-line; that first part is not a line.
    const from = cut ? Math.min(end, buf.indexOf(0x0a) + 1) : 0;
    const fullHeadLen = Math.min(LOG_HEAD_BYTES, st.size);
    const next = { ino: st.ino, headLen, head, offset: start + end };
    // Once the log is long enough, keep the full head for later comparisons.
    if (headLen < fullHeadLen) {
      const b = Buffer.alloc(fullHeadLen);
      fs.readSync(fd, b, 0, fullHeadLen, 0);
      next.headLen = fullHeadLen;
      next.head = b.toString('base64');
    }
    return { text: buf.subarray(from, end).toString('utf8'), log: next, reset: Boolean(saved && saved.offset && !same) };
  } finally {
    fs.closeSync(fd);
  }
}

/** Whether a mark still holds: not woken through `agents`, and the session has not started again since. */
function markHolds(mark, ev) {
  if (!mark || mark.wokenAt || !['parked', 'done'].includes(mark.mark)) return false;
  return !(ev && ev.event === 'started' && Date.parse(ev.at) > Date.parse(mark.at));
}

/**
 * The class of a background session, from its live process, its mark, its last
 * lifecycle event and its job state. First match wins:
 *
 * | class | when |
 * |---|---|
 * | running | a live process |
 * | done, parked | a mark that holds |
 * | interrupted | reaped by Claude Code (a reaped marker newer than the last event), killed by a supervisor shutdown, or started with no settle and no process (its supervisor died) |
 * | asleep-waiting-for-you | state `blocked`, a question in `needs`, or retired with cause `idle-prompt` |
 * | asleep-stuck | retired with cause `abandoned-stale` |
 * | stopped-by-hand | killed with no shutdown (`claude stop`), or no event and state `stopped` |
 * | asleep-says-finished | retired with cause `settled` and state `done` |
 * | asleep-other | anything else: another retire cause, an end from outside, no record |
 *
 * @param {{ kind: string, running: boolean, state?: string }} s
 * @param {{ ev?: object|null, st?: object|null, mark?: object|null }} facts
 * @returns {{ class: string, claim: string, since: string|null, cause: string|null, state: string|null, needs: string|null, mark: object|null }|null}
 */
function classify(s, { ev = null, st = null, mark = null } = {}) {
  if (s.kind !== 'background') return null;
  const state = (st && st.state) || s.state || null;
  const base = { state, needs: (st && st.needs) || null, mark: mark || null };
  if (s.running) return { class: 'running', claim: 'running', since: null, cause: null, ...base };
  const evAt = ev ? toMs(ev.at) : NaN;
  const updated = st ? toMs(st.updatedAt) : NaN;
  const sinceEv = isoOrNull(Number.isFinite(evAt) ? evAt : updated);
  const out = (cls, claim, cause, since = sinceEv) => ({ class: cls, claim, since, cause, ...base });
  if (markHolds(mark, ev)) return out(mark.mark, mark.mark, null, mark.at);
  const reaped = Math.max(...REAPED_KEYS.map((k) => toMs(st && st[k])).filter(Number.isFinite));
  if (Number.isFinite(reaped) && !(evAt > reaped)) return out('interrupted', 'interrupted', 'reaped', isoOrNull(reaped));
  if (ev && ev.event === 'killed-by-shutdown') return out('interrupted', 'interrupted', `supervisor shutdown (${ev.cause})`);
  if (ev && ev.event === 'started') return out('interrupted', 'interrupted', 'its supervisor ended', isoOrNull(Math.max(evAt, Number.isFinite(updated) ? updated : -Infinity)));
  const retired = ev && ev.event === 'retired' ? ev.cause : null;
  if (state === 'blocked' || base.needs || retired === 'idle-prompt') return out('asleep-waiting-for-you', 'waiting for you', retired || (ev && ev.event) || state);
  if (retired === 'abandoned-stale') return out('asleep-stuck', 'stuck', retired);
  if ((ev && ev.event === 'killed') || (!ev && state === 'stopped')) return out('stopped-by-hand', 'stopped by hand', 'killed');
  if (retired === 'settled' && state === 'done') return out('asleep-says-finished', 'says finished', retired);
  if (retired) return out('asleep-other', `retired (${retired}${state ? `, ${state}` : ''})`, retired);
  if (ev && ev.event === 'ended') return out('asleep-other', `ended (${ev.reason})`, ev.reason);
  return out('asleep-other', 'no record', null);
}

// --- messages -------------------------------------------------------------------------------

const SEND_TIMEOUT_MS = 5000; // connecting and writing one line to a local socket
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

/**
 * The line that opens a connection to a session's named pipe on Windows. Claude Code keeps a key
 * for other sessions of the same user next to the registry entry, in `<pid>.<sha256 of the pipe
 * name in lower case>.key`, and drops a connection that does not start with it. That key is not
 * CLAUDE_CODE_MESSAGING_TOKEN, which marks a message as the receiving session's own and must not
 * be used here.
 * @returns {string|null} null when there is no such key
 */
function pipeAuth(root, reg) {
  const name = crypto.createHash('sha256').update(reg.socket.toLowerCase()).digest('hex');
  const key = readJson(path.join(root.dir, 'sessions', `${reg.pid}.${name}.key`));
  return key && typeof key.peerToken === 'string' ? JSON.stringify({ type: 'auth', token: key.peerToken }) : null;
}

/** Write to a Unix socket or a Windows named pipe and close it; resolves once the far side has it, rejects on an error or after a timeout. */
function writeSocket(socketPath, text) {
  const net = require('node:net');
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socketPath);
    const timer = setTimeout(() => {
      c.destroy();
      reject(new Error(`no answer within ${SEND_TIMEOUT_MS / 1000} s`));
    }, SEND_TIMEOUT_MS);
    c.on('connect', () => c.end(text));
    c.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    c.on('close', (hadError) => {
      clearTimeout(timer);
      if (!hadError) resolve();
    });
  });
}

/** Why a running session cannot take a message from here, or null when it can. */
function inboxProblem(h, root, reg, selfSocket) {
  if (!reg || !reg.socket) return 'has no messaging socket in its registry entry';
  if (reg.protocol !== 1) return `speaks peer protocol ${reg.protocol === undefined ? '(none)' : reg.protocol}; agents send writes version 1`;
  if (selfSocket && reg.socket === selfSocket) return 'is the session sending the message';
  if (h.platform === 'win32' && !(/^\\\\[.?]\\pipe\\/i.test(reg.socket) && pipeAuth(root, reg))) return 'left no key for its message pipe that this can read, so it would drop the message';
  return null;
}

/** Write a message (see messageFrame) to a session's inbox; resolves once the session has it. */
async function deliver(h, root, reg, frame) {
  const lines = [...(h.platform === 'win32' ? [pipeAuth(root, reg)] : []), JSON.stringify(frame)];
  await writeSocket(reg.socket, `${lines.join('\n')}\n`);
}

/** Whether a message has reached the conversation: its id is in the end of the transcript. */
function hasMessage(file, msgId) {
  return Boolean(file && msgId && tailHas(file, `"msg_id":"${msgId}"`));
}

const NAME_MAX = 40; // the session-name part of from-name; the receiver's preview cuts long names

/**
 * A value the receiver's wrapper accepts as `from-name`: no `"`, `<`, `>` or line breaks, runs of
 * spaces as one, at most `max` characters. Never empty.
 * @param {string} s
 * @param {number} [max]
 */
function sanitizeName(s, max = NAME_MAX) {
  const clean = String(s || '').replace(/["<>]/g, '').replace(/\s+/g, ' ').trim();
  const cut = clean.length > max ? clean.slice(0, max).trim() : clean;
  return cut || 'unnamed';
}

/**
 * The permission class the receiver weighs a message by: `bypass` for a sender in
 * bypassPermissions mode, `prompting` for any other mode, null when the mode is unknown.
 */
function permissionClass(mode) {
  if (!mode) return null;
  return mode === 'bypassPermissions' ? 'bypass' : 'prompting';
}

/**
 * The `<cross-session-message>` wrapper, attributes in the order the receiver's parser expects
 * (from, from-name, from-mode); an attribute that is not given is left out.
 * @param {{ from?: string|null, fromName: string, fromMode?: string|null, body: string }} m
 */
function wrapper({ from, fromName, fromMode, body }) {
  const attrs = [
    from ? ` from="${from}"` : '',
    ` from-name="${sanitizeName(fromName, 80)}"`,
    fromMode ? ` from-mode="${fromMode}"` : '',
  ].join('');
  return `<cross-session-message${attrs}>\n${body}\n</cross-session-message>`;
}

/**
 * The frame written to the receiver's socket: the keys in the order SendMessage writes them,
 * `from` only when there is a reply address.
 */
function frame({ msgId, content, from }) {
  const f = { msgV: 1, msg_id: msgId, type: 'user', message: { role: 'user', content }, priority: 'next' };
  if (from) f.from = from;
  return f;
}

/** The session this process runs inside and its config folder, from what Claude Code sets in its environment; null outside one. */
function selfOf(env, home) {
  const pid = Number(env.CLAUDE_PID);
  return Number.isInteger(pid) && pid > 0 && env.CLAUDE_CODE_MESSAGING_SOCKET ? { pid, socket: env.CLAUDE_CODE_MESSAGING_SOCKET, configDir: env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(home, '.claude') } : null;
}

/** The conversation this process runs in; null outside one. */
function selfSessionId(env) {
  return env.CLAUDE_CODE_SESSION_ID || null;
}

module.exports = {
  MIN_CLAUDE, ORIGINS, makeLiveCheck, claudeProgram, olderThan, requireClaude, requireLogin,
  defaultDir, makeRoot, rootEnv, rootPrefix, trusted,
  lastLine, listed, registry, rcLink, jobFields, jobState, jobIds, strandedIds,
  isShellCommand, wontOpen, startBackground, stopBackground, respawnArgv, screen, screenText, attachArgs, agentViewArgs,
  transcriptFile, transcriptFacts, transcripts, lastMessage, subagents, entryKind, scanTurns, lastPermissionMode,
  logFile, parseLogLine, applyLogEvent, readLogSince, markHolds, classify,
  inboxProblem, deliver, hasMessage, sanitizeName, permissionClass, wrapper, frame, selfOf, selfSessionId, NAME_MAX,
};
