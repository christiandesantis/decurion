/** Acting on one session: stop, park, done, wake, send. */

import fs from 'node:fs';
import path from 'node:path';

import { harnesses, harnessOf } from '../../harness/index.ts';
import type { Mark } from '../../harness/index.ts';
import { Failure, usage } from '../../util/errors.ts';
import { context } from '../../host/context.ts';
import { refOf } from '../../host/find.ts';
import { hostFlag, pickHost } from '../../reach/index.ts';
import { build, senderIdentity } from '../message.ts';
import type { CommandLine } from '../args.ts';
import type { Deps } from '../deps.ts';
import { emit } from '../output.ts';
import { findTarget, onTarget, type Found } from '../target.ts';
import * as json from '../../output/json.ts';
import * as view from '../../output/text.ts';

export async function stop(parsed: CommandLine, deps: Deps): Promise<number> {
  const t = await findTarget(parsed.positional[0], parsed.opts, deps);
  const r = await onTarget(t, (which) => ({ op: 'stop', ...which }), deps);
  const s = r.session;
  emit(
    parsed.opts,
    r.stopped
      ? `stopped ${s.name || '(unnamed)'} (${refOf(s)}) on ${t.host}; its conversation is kept: agents open ${r.hostFlag ? `${r.hostFlag} ` : ''}${refOf(s)} restarts it`
      : `${s.name || refOf(s)} on ${t.host}: ${r.note}`,
    json.stopJson(r),
  );
  return 0;
}

/** A session name as part of a file name: lower case, words joined by dashes, at most 40 characters. */
function kebab(name: string | null): string {
  return (name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

/** The conversation this command runs in, whichever harness keeps it; null outside of one. */
function selfId(deps: Deps): string | null {
  for (const harness of harnesses) {
    const id = harness.selfId(deps.env ?? process.env);
    if (id !== null) return id;
  }
  return null;
}

/** The session that runs this command. */
async function findSelf(verb: string, { opts, positional }: CommandLine, deps: Deps): Promise<Found> {
  const id = selfId(deps);
  if (!id)
    throw new Failure('--self works only inside a Claude Code session, which sets CLAUDE_CODE_SESSION_ID', 'refused');
  if (positional.length) throw usage(`agents ${verb} <name|id>, or --self; not both`);
  if (pickHost(opts, deps)) throw usage('--self is this session, on this host; it takes no host');
  return findTarget(id, { account: opts.account }, { ...deps, hosts: [] });
}

/**
 * `park` and `done`: put a mark on a background session, then stop it. `--self` is the session
 * running the command; a session
 * stopping itself is stopped a few seconds later, once its reply has finished. Naming a session
 * that turns out to be the caller does the same. `--dry-run` shows the session and a place for
 * a handoff, and does nothing.
 */
export async function mark(parsed: CommandLine, deps: Deps, mark: Mark['mark']): Promise<number> {
  const { opts, positional } = parsed;
  const verb = mark === 'parked' ? 'park' : 'done';
  if (mark === 'done' && opts.handoff !== undefined) throw usage('--handoff belongs to agents park');
  if (!opts.self && !positional[0])
    throw usage(
      `agents ${verb} <name|id> [--note ...]${mark === 'parked' ? ' [--handoff <path>]' : ''}, or --self inside a session`,
    );
  const t = opts.self ? await findSelf(verb, parsed, deps) : await findTarget(positional[0], opts, deps);
  const { host, session } = t;
  const here = host === deps.here;
  const own = selfId(deps);
  const self = own !== null && here && session.sessionId === own;
  if (opts.dryRun) {
    const h = context(deps.hostDeps);
    const day = new Date(h.now()).toISOString().slice(0, 10);
    const file = `${day}-${kebab(session.name) || session.id}.md`;
    const handoffPath = mark === 'parked' && here ? path.join(h.stateDir, 'handoffs', file) : null;
    emit(
      opts,
      view.markPlanView({ host, account: t.root.account, session, self, mark, handoffPath }),
      json.answer({ dryRun: true, host, session: json.sessionOf(host, session), self, mark, handoffPath }),
    );
    return 0;
  }
  // A relative handoff path is the caller's, which is only meaningful on this host.
  const relative =
    opts.handoff !== undefined && here && !path.isAbsolute(opts.handoff) && !opts.handoff.startsWith('~');
  const handoff = relative ? path.resolve(deps.cwd, opts.handoff ?? '') : opts.handoff;
  const { note } = opts;
  const done = await onTarget(t, (which) => ({ op: 'mark', ...which, mark, note, handoff, self }), deps);
  const r = { ...done, self };
  emit(opts, view.markView(r), json.markJson(r));
  return 0;
}

export async function wake(parsed: CommandLine, deps: Deps): Promise<number> {
  const t = await findTarget(parsed.positional[0], parsed.opts, deps);
  const r = await onTarget(t, (which) => ({ op: 'wake', ...which }), deps);
  emit(parsed.opts, view.wakeView(r), json.wakeJson(r));
  return 0;
}

/** `take`: go on with a conversation of the app, a terminal, an editor or a script that has ended, in the background. */
export async function take(parsed: CommandLine, deps: Deps): Promise<number> {
  const { opts } = parsed;
  if (opts.remoteControl && opts.noRemoteControl) throw usage('give --remote-control or --no-remote-control, not both');
  const remoteControl = opts.remoteControl ?? (opts.noRemoteControl ? false : undefined);
  const t = await findTarget(parsed.positional[0], opts, deps, { ended: true });
  const r = {
    ...(await onTarget(t, (which) => ({ op: 'take', ...which, remoteControl }), deps)),
    was: t.session.origin,
  };
  emit(opts, view.takeView(r), json.takeJson(r));
  return 0;
}

/**
 * What counts as the person's own word is for the person to say, so a session that runs this is refused. That
 * is a rule and no wall: any program of the same user could speak to the harness by itself.
 */
function onlyThePerson(verb: string, deps: Deps): void {
  if (selfId(deps) !== null)
    throw new Failure(
      `refused: agents ${verb} speaks as the person, so a session cannot use it. agents send gives another session a message`,
      'refused',
    );
}

/** `prompt`: say something in a session as the person, where its harness takes that from a program. */
export async function prompt(parsed: CommandLine, deps: Deps): Promise<number> {
  if (!parsed.positional[0]) throw usage('agents prompt <name|id> <words...> (or - to read them from stdin)');
  onlyThePerson('prompt', deps);
  const text = messageText(parsed, deps);
  if (!text.trim()) throw usage('there is nothing to say; give it after the session, or - to read it from stdin');
  const t = await findTarget(parsed.positional[0], parsed.opts, deps);
  const r = await onTarget(t, (which) => ({ op: 'prompt', ...which, text }), deps);
  emit(parsed.opts, view.spokenView(r, 'said to'), json.spokenJson(r));
  return 0;
}

/** `answer`: answer what a session asks, as the person. Without an answer it shows the question. */
export async function answer(parsed: CommandLine, deps: Deps): Promise<number> {
  const [name, ...words] = parsed.positional;
  if (!name) throw usage('agents answer <name|id> [answer...]');
  const given = [...words, ...parsed.after];
  if (given.length) onlyThePerson('answer', deps);
  const t = await findTarget(name, parsed.opts, deps);
  const { ask } = t.session;
  const seen = { host: t.host, hostFlag: hostFlag(t.host, deps), session: t.session };
  if (!given.length) {
    emit(parsed.opts, view.askView(seen), json.spokenJson(seen));
    return 0;
  }
  if (!ask && t.session.direct.includes('answer'))
    throw new Failure(`refused: ${t.session.name || refOf(t.session)} on ${t.host} asks nothing`, 'refused');
  const r = await onTarget(t, (which) => ({ op: 'answer', ...which, ask: ask?.id ?? '', given }), deps);
  emit(parsed.opts, view.spokenView(r, 'answered'), json.spokenJson(r));
  return 0;
}

/** `interrupt`: end the turn of a session, which stays open. */
export async function interrupt(parsed: CommandLine, deps: Deps): Promise<number> {
  const t = await findTarget(parsed.positional[0], parsed.opts, deps);
  const r = await onTarget(t, (which) => ({ op: 'interrupt', ...which }), deps);
  emit(
    parsed.opts,
    view.spokenView(r, r.interrupted ? 'interrupted' : 'no turn to interrupt in'),
    json.interruptJson(r),
  );
  return 0;
}

/** The message to send: the words after the session, or stdin when that is a lone `-`. */
function messageText(parsed: CommandLine, deps: Deps): string {
  const words = [...parsed.positional.slice(1), ...parsed.after];
  if (words.length === 1 && words[0] === '-') return deps.stdin ?? fs.readFileSync(0, 'utf8');
  return words.join(' ');
}

/**
 * `send`: a message to any running session, on any account and host, that its receiver takes as
 * a message from another session (see src/cli/message.ts). Inside a session it comes from that
 * session, with its socket as the reply address when the receiver is on the same host; from
 * anywhere else it says it cannot be answered. `--verify` waits a few seconds for it to show up
 * in the receiver's transcript.
 */
export async function send(parsed: CommandLine, deps: Deps): Promise<number> {
  const { opts } = parsed;
  if (!parsed.positional[0]) throw usage('agents send <name|id> <message...> (or - to read it from stdin)');
  const body = messageText(parsed, deps);
  if (!body.trim()) throw usage('the message is empty; give it after the session, or - to read it from stdin');
  let t = await findTarget(parsed.positional[0], opts, deps);
  if (opts.wake && t.session.can.wake)
    t = { ...t, session: (await onTarget(t, (which) => ({ op: 'wake', ...which }), deps)).session };
  const s = t.session;
  if (s.found && !s.can.wake)
    throw new Failure(`refused: ${s.name || s.sessionId} on ${t.host} has ended, so nothing is listening`, 'refused');
  if (!s.running) {
    throw new Failure(
      `refused: ${s.name || refOf(s)} (${t.root.account} account) on ${t.host} is asleep, so nothing is listening; add --wake to wake it first`,
      'refused',
    );
  }
  const sender = senderIdentity(context(deps.hostDeps), deps.here);
  const target = { host: t.host, account: t.root.account, harness: s.harness };
  const { message, native } = build({ sender, target, body });
  const verify = opts.verify ?? false;
  const res = await onTarget(t, (which) => ({ op: 'send', ...which, message, verify }), deps);
  const way = native && sender.kind === 'session' ? harnessOf(sender).ownWay?.(s.name || s.sessionId || '') : undefined;
  const notes = [...(way ? [`${way}: same account and host`] : []), ...res.notes];
  const { from, note: replyHint } = message;
  const r = { ...res, fromName: from.name, from: from.address, fromMode: from.mode, replyHint, notes };
  emit(opts, view.sendView(r), json.sendJson(r));
  return 0;
}
