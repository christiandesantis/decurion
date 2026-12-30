'use strict';

/** The inbox of a session: the form of a message from another session, and delivering one. */

const crypto = require('node:crypto');
const net = require('node:net');
const path = require('node:path');

const { readJson } = require('../../util/files');

const SEND_TIMEOUT_MS = 5000; // connecting and writing one line to a local socket
const NAME_MAX = 40; // the session-name part of from-name; the receiver's preview cuts long names

/**
 * A value the receiver's wrapper accepts as `from-name`: no `"`, `<`, `>` or line breaks, runs of
 * spaces as one, at most `max` characters. Never empty.
 * @param {string} s
 * @param {number} [max]
 */
function sanitizeName(s, max = NAME_MAX) {
  const clean = String(s || '')
    .replace(/["<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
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
  if (reg.protocol !== 1)
    return `speaks peer protocol ${reg.protocol === undefined ? '(none)' : reg.protocol}; agents send writes version 1`;
  if (selfSocket && reg.socket === selfSocket) return 'is the session sending the message';
  if (h.platform === 'win32' && !(/^\\\\[.?]\\pipe\\/i.test(reg.socket) && pipeAuth(root, reg)))
    return 'left no key for its message pipe that this can read, so it would drop the message';
  return null;
}

/** Write a message (see messageFrame) to a session's inbox; resolves once the session has it. */
async function deliver(h, root, reg, frame) {
  const lines = [...(h.platform === 'win32' ? [pipeAuth(root, reg)] : []), JSON.stringify(frame)];
  await writeSocket(reg.socket, `${lines.join('\n')}\n`);
}

/** The session this process runs inside and its config folder, from what Claude Code sets in its environment; null outside one. */
function selfOf(env, home) {
  const pid = Number(env.CLAUDE_PID);
  return Number.isInteger(pid) && pid > 0 && env.CLAUDE_CODE_MESSAGING_SOCKET
    ? {
        pid,
        socket: env.CLAUDE_CODE_MESSAGING_SOCKET,
        configDir: env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(home, '.claude'),
      }
    : null;
}

/** The inbox of the session this process runs inside; undefined outside one. */
function selfSocket(env) {
  return env.CLAUDE_CODE_MESSAGING_SOCKET;
}

/** The conversation this process runs in; null outside one. */
function selfSessionId(env) {
  return env.CLAUDE_CODE_SESSION_ID || null;
}

module.exports = {
  NAME_MAX,
  sanitizeName,
  permissionClass,
  wrapper,
  frame,
  pipeAuth,
  inboxProblem,
  deliver,
  selfOf,
  selfSocket,
  selfSessionId,
};
