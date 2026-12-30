'use strict';

/**
 * Its sessions: the list it gives, the file each running one keeps, the job of a background one,
 * and where a session comes from.
 */

const fs = require('node:fs');
const path = require('node:path');

const { Failure } = require('../../util/errors');
const { readJson } = require('../../util/files');
const { lastLine, onRoot } = require('./program');

// Where a session comes from. Claude Code runs a background one itself, whatever it was started from.
const ORIGINS = ['background', 'terminal', 'desktop', 'editor', 'script', 'cloud', 'unknown'];

// By the `entrypoint` of a process, whose values Claude Code documents for its telemetry. What a
// session of an app or an editor runs in its shell inherits the name.
const ORIGIN_OF = {
  cli: 'terminal',
  'claude-desktop': 'desktop',
  'claude-desktop-3p': 'desktop',
  'local-agent': 'desktop',
  'claude-vscode': 'editor',
  'sdk-cli': 'script',
  'sdk-ts': 'script',
  'sdk-py': 'script',
  remote: 'cloud',
  remote_desktop: 'cloud',
  remote_mobile: 'cloud',
};

/** Where a process comes from. `byApp` is a second sign that the desktop app itself drives it, without which its name is only inherited. */
function originOf(entrypoint, byApp) {
  const origin = Object.hasOwn(ORIGIN_OF, String(entrypoint)) ? ORIGIN_OF[entrypoint] : 'unknown';
  return origin === 'desktop' && !byApp ? 'unknown' : origin;
}

/**
 * An account's sessions as `claude agents --json --all` gives them. `--all` always, because
 * without it Claude Code leaves out a sleeping session whose state is `done`, which is the one
 * that claims it finished.
 */
function listed(h, root) {
  const r = onRoot(h, root, ['agents', '--json', '--all'], { timeout: 30000 });
  if (r.code !== 0) throw new Failure(`claude agents --json failed on the ${root.account} account: ${lastLine(r)}`);
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new Failure(`claude agents --json printed something that is not JSON on the ${root.account} account`);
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
  return files
    .map((f) => readJson(path.join(dir, f)))
    .filter((e) => e && e.pid)
    .map((e) => ({
      pid: e.pid,
      background: e.kind === 'bg',
      id: e.jobId || null,
      sessionId: e.sessionId || null,
      name: e.name || null,
      cwd: e.cwd || null,
      status: e.status || null,
      origin: e.kind === 'bg' ? 'background' : originOf(e.entrypoint, Boolean(e.hostSessionId)),
      statusAt: e.statusUpdatedAt || null,
      startedAt: e.startedAt || null,
      link: rcLink(e.bridgeSessionId),
      socket: e.messagingSocketPath || null,
      protocol: e.peerProtocol,
    }));
}

/** The claude.ai address of a Remote Control session id. */
function rcLink(bridgeId) {
  return bridgeId ? `https://claude.ai/code/${String(bridgeId).replace(/^cse_/, 'session_')}` : null;
}

/** The Remote Control address a background session last had, from its job state; null when none. */
function savedLink(st) {
  return rcLink(st && st.bridgeSessionId);
}

/** What a job's saved state says about the work, for `ls` and `summary`; null without one. */
function jobFields(st) {
  if (!st) return null;
  return {
    state: st.state || null,
    tempo: st.tempo || null,
    detail: st.detail || null,
    needs: st.needs || null,
    suggestedReply: st.suggestedReply || null,
    intent: st.intent || null,
    updatedAt: st.updatedAt || null,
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
    return fs
      .readdirSync(path.join(root.dir, 'jobs'))
      .filter((id) => /^[0-9a-f]{6,}$/.test(id))
      .sort();
  } catch {
    return [];
  }
}

/** The background sessions a supervisor that has died still had running. */
function strandedIds(h, root) {
  const roster = readJson(path.join(root.dir, 'daemon', 'roster.json'));
  return roster && roster.workers && !h.isLive(roster.supervisorPid) ? Object.keys(roster.workers) : [];
}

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
  if (!s.running && st && st.linkScanPath && !transcript)
    return 'has no conversation left on this disk, so starting it again would send it its first prompt again';
  return null;
}

module.exports = {
  ORIGINS,
  originOf,
  listed,
  registry,
  savedLink,
  jobFields,
  jobState,
  jobIds,
  strandedIds,
  isShellCommand,
  wontOpen,
};
