'use strict';

/** The message `agents send` writes: who it says it is from, and how it can be answered. */

const crypto = require('node:crypto');
const os = require('node:os');

const harness = require('../harness');
const { roots } = require('../host/folders');
const { samePath } = require('../util/files');
const { shq } = require('../util/text');

function safeUser() {
  try {
    return os.userInfo().username;
  } catch {
    return 'unknown';
  }
}

/**
 * Who is sending: the Claude Code session this runs inside (its registry entry names it, its
 * socket and its permission mode), or a terminal.
 * @param {object} h a context (lib/host/context.js)
 * @param {string} hostName this host's name
 * @returns {{ kind: 'session', host: string, account: string, name: string, ref: string, socket: string, mode: string|null } | { kind: 'terminal', host: string, user: string }}
 */
function senderIdentity(h, hostName) {
  const env = h.env;
  const self = harness.selfOf(env, h.home);
  const terminal = { kind: 'terminal', host: hostName, user: env.USER || env.USERNAME || safeUser() };
  if (!self) return terminal;
  const root = roots(h).find((r) => samePath(r.dir, self.configDir));
  const reg = root && harness.registry(root).find((e) => e.pid === self.pid);
  if (!reg) return terminal;
  const mode = harness.lastPermissionMode(harness.transcriptFile(root, reg, null));
  const ref = reg.name || reg.id || (reg.sessionId || '').slice(0, 8) || String(self.pid);
  return {
    kind: 'session',
    host: hostName,
    account: root.account,
    name: reg.name || ref,
    ref,
    socket: reg.socket || self.socket,
    mode,
  };
}

/**
 * The message for one receiver: the wrapper's attributes and any reply line, from who sends
 * it and where the receiver is. A session on the same host gives its socket as `from`, so a
 * plain SendMessage answers it; on another host that path means nothing, so the body ends with
 * the command that answers instead. A terminal has no address at all.
 * @param {{ sender: ReturnType<typeof senderIdentity>, target: { host: string, account: string }, body: string, msgId?: string }} m
 * @returns {{ frame: object, msgId: string, fromName: string, from: string|null, fromMode: string|null, hint: string|null, native: boolean }}
 */
function build({ sender, target, body, msgId = crypto.randomUUID() }) {
  const text = String(body).replace(/\s+$/, '');
  if (!text.trim()) throw new Error('the message is empty');
  const sameHost = sender.host === target.host;
  let from = null;
  let fromMode = null;
  let fromName;
  let hint = null;
  if (sender.kind === 'session') {
    fromName = `${harness.sanitizeName(sender.name)} (${sender.account} account${sameHost ? '' : `, ${sender.host}`})`;
    fromMode = harness.permissionClass(sender.mode);
    // The receiver's parser takes only these characters in a reply address.
    if (sameHost && /^[A-Za-z0-9%:_/.\\-]+$/.test(sender.socket || '')) from = `uds:${sender.socket}`;
    else
      hint = `Reply with: agents send ${shq(sender.ref)} --account ${sender.account} --host ${sender.host} "<your reply>"`;
  } else {
    fromName = `terminal (${harness.sanitizeName(sender.user, 20)}@${sender.host})`;
    hint = 'Sent with agents send from a terminal, not from a session, so there is no address to reply to.';
  }
  const content = harness.wrapper({
    from,
    fromName: harness.sanitizeName(fromName, 80),
    fromMode,
    body: hint ? `${text}\n\n${hint}` : text,
  });
  const native = sender.kind === 'session' && sameHost && sender.account === target.account;
  return {
    frame: harness.frame({ msgId, content, from }),
    msgId,
    fromName: harness.sanitizeName(fromName, 80),
    from,
    fromMode,
    hint,
    native,
  };
}

module.exports = { senderIdentity, build };
