'use strict';

/** Acting on one session: stop, park, done, wake, send. */

const fs = require('node:fs');
const path = require('node:path');

const harness = require('../../harness');
const { Failure, usage } = require('../../util/errors');
const { context } = require('../../host/context');
const { pickHost } = require('../../reach');
const { build, senderIdentity } = require('../message');
const { emit } = require('../output');
const { findTarget, onTarget } = require('../target');
const json = require('../../output/json');
const view = require('../../output/text');

async function stop(parsed, deps) {
  const t = await findTarget(parsed.positional[0], parsed.opts, deps);
  const r = await onTarget(t, { op: 'stop' }, deps);
  const s = r.session;
  emit(
    parsed.opts,
    r.stopped
      ? `stopped ${s.name || '(unnamed)'} (${s.id}) on ${t.host}; its conversation is kept: agents open ${r.hostFlag ? `${r.hostFlag} ` : ''}${s.id} restarts it`
      : `${s.name || s.id} on ${t.host}: ${r.note}`,
    json.stopJson(r),
  );
  return 0;
}

/** A session name as part of a file name: lower case, words joined by dashes, at most 40 characters. */
function kebab(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

/**
 * `park` and `done`: put a mark on a background session, then stop it. `--self` is the session
 * running the command, found by the CLAUDE_CODE_SESSION_ID Claude Code sets in it; a session
 * stopping itself is stopped a few seconds later, once its reply has finished. Naming a session
 * that turns out to be the caller does the same. `--dry-run` shows the session and a place for
 * a handoff, and does nothing.
 */
async function mark(parsed, deps, mark) {
  const { opts } = parsed;
  const verb = mark === 'parked' ? 'park' : 'done';
  const env = deps.env || process.env;
  const selfId = harness.selfSessionId(env);
  if (mark === 'done' && opts.handoff !== undefined) throw usage('--handoff belongs to agents park');
  let t;
  if (opts.self) {
    if (!selfId)
      throw new Failure('--self works only inside a Claude Code session, which sets CLAUDE_CODE_SESSION_ID', 'refused');
    if (parsed.positional.length) throw usage(`agents ${verb} <name|id>, or --self; not both`);
    if (pickHost(opts, deps)) throw usage('--self is this session, on this host; it takes no host');
    t = await findTarget(selfId, { account: opts.account }, { ...deps, hosts: [] });
  } else {
    if (!parsed.positional[0])
      throw usage(
        `agents ${verb} <name|id> [--note ...]${mark === 'parked' ? ' [--handoff <path>]' : ''}, or --self inside a session`,
      );
    t = await findTarget(parsed.positional[0], opts, deps);
  }
  const self = Boolean(selfId) && t.host === deps.here && t.session.sessionId === selfId;
  if (opts.dryRun) {
    const h = context(deps.hostDeps);
    const day = new Date(h.now()).toISOString().slice(0, 10);
    const handoffPath =
      mark === 'parked' && t.host === deps.here
        ? path.join(h.stateDir, 'handoffs', `${day}-${kebab(t.session.name) || t.session.id}.md`)
        : null;
    emit(
      opts,
      view.markPlanView({ host: t.host, account: t.root.account, session: t.session, self, mark, handoffPath }),
      json.answer({ dryRun: true, host: t.host, session: json.sessionOf(t.host, t.session), self, mark, handoffPath }),
    );
    return 0;
  }
  let handoff = opts.handoff;
  // A relative handoff path is the caller's, which is only meaningful on this host.
  if (
    handoff !== undefined &&
    t.host === deps.here &&
    !path.isAbsolute(String(handoff)) &&
    !String(handoff).startsWith('~')
  )
    handoff = path.resolve(deps.cwd, String(handoff));
  const r = { ...(await onTarget(t, { op: 'mark', mark, note: opts.note, handoff, self }, deps)), self };
  emit(opts, view.markView(r), json.markJson(r));
  return 0;
}

async function wake(parsed, deps) {
  const t = await findTarget(parsed.positional[0], parsed.opts, deps);
  const r = await onTarget(t, { op: 'wake' }, deps);
  emit(parsed.opts, view.wakeView(r), json.wakeJson(r));
  return 0;
}

/** The message to send: the words after the session, or stdin when that is a lone `-`. */
function messageText(parsed, deps) {
  const words = [...parsed.positional.slice(1), ...parsed.after];
  if (words.length === 1 && words[0] === '-')
    return typeof deps.stdin === 'string' ? deps.stdin : fs.readFileSync(0, 'utf8');
  return words.join(' ');
}

/**
 * `send`: a message to any running session, on any account and host, that its receiver takes as
 * a message from another session (see lib/cli/message.js). Inside a session it comes from that
 * session, with its socket as the reply address when the receiver is on the same host; from
 * anywhere else it says it cannot be answered. `--verify` waits a few seconds for it to show up
 * in the receiver's transcript.
 */
async function send(parsed, deps) {
  const { opts } = parsed;
  if (!parsed.positional[0]) throw usage('agents send <name|id> <message...> (or - to read it from stdin)');
  const body = messageText(parsed, deps);
  if (!body.trim()) throw usage('the message is empty; give it after the session, or - to read it from stdin');
  let t = await findTarget(parsed.positional[0], opts, deps);
  if (opts.wake && !t.session.running && !t.session.found)
    t = { ...t, session: (await onTarget(t, { op: 'wake' }, deps)).session };
  const s = t.session;
  if (s.found)
    throw new Failure(`refused: ${s.name || s.sessionId} on ${t.host} has ended, so nothing is listening`, 'refused');
  if (!s.running) {
    throw new Failure(
      `refused: ${s.name || s.id} (${t.root.account} account) on ${t.host} is asleep, so nothing is listening; add --wake to wake it first`,
      'refused',
    );
  }
  const sender = senderIdentity(context(deps.hostDeps), deps.here);
  const msg = build({ sender, target: { host: t.host, account: t.root.account }, body });
  const req = { op: 'send', frame: msg.frame, verify: Boolean(opts.verify) };
  if (sender.kind === 'session' && sender.host === t.host) req.selfSocket = sender.socket;
  const res = await onTarget(t, req, deps);
  const notes = [];
  if (msg.native)
    notes.push(`Claude's own SendMessage tool reaches it too (to: "${s.name || s.sessionId}"): same account and host`);
  if (res.receiverMode === 'bypassPermissions' && msg.fromMode !== 'bypass')
    notes.push('it runs in bypass mode, so Claude Code holds this message until someone approves it there');
  const r = {
    ...res,
    msgId: msg.msgId,
    fromName: msg.fromName,
    from: msg.from,
    fromMode: msg.fromMode,
    replyHint: msg.hint,
    notes,
  };
  emit(opts, view.sendView(r), json.sendJson(r));
  return 0;
}

module.exports = { stop, mark, wake, send };
