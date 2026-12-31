/**
 * The JSON that `--json` and `agents watch` print: a documented interface other programs build
 * on (docs/json.md, and schema.ts for its types). Every key is picked here by name, so nothing the
 * modules hand each other becomes part of it by accident. Within one SCHEMA keys are only ever
 * added; removing one, renaming one or changing what it means takes a new number. test/json.test.ts
 * pins every shape.
 */

import type { JobFields, Mark, Subagent } from '../harness/index.ts';
import type { Answers, Row } from '../host/protocol.ts';
import type { HostReply } from '../reach/index.ts';
import type { Failure } from '../util/errors.ts';
import { SCHEMA } from './schema.ts';
import type * as out from './schema.ts';
import type { Arranged } from './text.ts';

export const PREVIEW_MAX = 1000; // characters of a last message that ls and watch carry

/** An answer about one session with the name of its host, and what to add to a command to reach that. */
export type On<T> = T & { host: string; hostFlag: string };

/** What a host said of itself, and whether sessions can run there. */
export type Checked = HostReply<'check'> & { ready: boolean };

/**
 * What a session is doing, in one word: `asleep` without a process, `waiting` when it needs a
 * person, `working` in a turn or between steps of work it drives itself, else `idle`.
 */
export function activityOf(s: Pick<Row, 'running' | 'status' | 'state'>): out.Activity {
  if (!s.running) return 'asleep';
  if (s.status === 'waiting') return 'waiting';
  if (s.status === 'busy') return 'working';
  if (s.state === 'blocked') return 'waiting';
  return s.state === 'working' ? 'working' : 'idle';
}

function subagentOf(a: Subagent, sessionId: string | null): out.SessionSubagent {
  return {
    id: a.id,
    parent: a.parent ?? sessionId,
    parentKind: a.parent ? 'subagent' : 'session',
    type: a.type,
    description: a.description,
    model: a.model,
    state: a.running ? 'running' : 'finished',
    startedAt: a.startedAt,
    updatedAt: a.updatedAt,
  };
}

function jobOf(job: JobFields | null): JobFields | null {
  if (!job) return null;
  const { state, tempo, detail, needs, suggestedReply, intent, updatedAt, result } = job;
  return { state, tempo, detail, needs, suggestedReply, intent, updatedAt, result };
}

function markOf({ mark, at, handoff, note, wokenAt, auto }: Mark): Mark {
  return { mark, at, handoff, note, wokenAt, auto };
}

function sleepOf(sleep: Row['sleep']): out.Sleep | null {
  if (!sleep) return null;
  const { claim, since, cause, state, needs, mark } = sleep;
  return { claim, since, cause, state, needs, mark: mark && markOf(mark) };
}

function lastMessageOf(said: Row['lastMessage']): out.LastMessage | null {
  if (!said?.text) return null;
  const { at, text } = said;
  return { at, text: text.slice(0, PREVIEW_MAX), truncated: text.length > PREVIEW_MAX };
}

/** A session as every command prints it. `lastMessage` and `subagents` are null where the command did not look for them. */
export function sessionOf(host: string, s: Row): out.Session {
  const { read, message, prompt, answer: answers, attach, stop, done, wake, take, interrupt } = s.can;
  return {
    host,
    account: s.account,
    id: s.id,
    sessionId: s.sessionId,
    name: s.name,
    kind: s.kind,
    activity: activityOf(s),
    running: s.running,
    pid: s.pid,
    status: s.status,
    state: s.state,
    waitingFor: s.waitingFor,
    needs: s.needs,
    cwd: s.cwd,
    startedAt: s.startedAt,
    rc: s.rc,
    link: s.link,
    class: s.class,
    heldElsewhere: s.heldElsewhere,
    job: jobOf(s.job),
    sleep: sleepOf(s.sleep),
    lastMessage: lastMessageOf(s.lastMessage),
    subagents: s.subagents?.map((a) => subagentOf(a, s.sessionId)) ?? null,
    key: s.key && `${host}/${s.key}`,
    origin: s.origin,
    can: { read, message, prompt, answer: answers, attach, stop, done, wake, take, interrupt },
    elsewhere: s.elsewhere.map(({ where, link }) => ({ where, link })),
    found: s.found,
    harness: s.harness,
    rest: s.rest && { state: s.rest.state, why: s.rest.why, since: s.rest.since },
    since: s.since,
    formerKey: s.formerKey && `${host}/${s.formerKey}`,
    direct: [...s.direct],
    ask: s.ask && { id: s.ask.id, kind: s.ask.kind, text: s.ask.text, choices: [...s.ask.choices] },
  };
}

/** A successful answer. */
export function answer<T extends object>(body: T): out.Success & T {
  return { schema: SCHEMA, ok: true, ...body };
}

/** A failed one. */
export function failure({ message, code, exit }: Failure): out.Failed {
  return { schema: SCHEMA, ok: false, error: message, code, exit };
}

/** What every answer about one session starts with. */
function about(r: On<{ session: Row }>): out.About {
  return answer({ host: r.host, hostFlag: r.hostFlag, session: sessionOf(r.host, r.session) });
}

function listedHost(h: HostReply<'list'>): out.ListedHost {
  const { host, away, way } = h;
  if (!h.ok)
    return {
      host,
      reachable: h.code !== 'unreachable',
      error: h.error,
      roots: [],
      errors: [],
      away,
      reportedAt: null,
      way,
    };
  const { roots, errors, reportedAt } = h.result;
  return {
    host,
    reachable: !reportedAt,
    error: null,
    roots: roots.map(({ account, dir }) => ({ account, dir })),
    errors: errors.map(({ account, error }) => ({ account, error })),
    away,
    reportedAt: reportedAt ?? null,
    way,
  };
}

export function listJson(
  here: string,
  hosts: readonly HostReply<'list'>[],
  arranged: Arranged,
  now: number,
): out.ListAnswer {
  return answer({
    at: new Date(now).toISOString(),
    here,
    hosts: hosts.map(listedHost),
    sessions: arranged.rows.map((s) => sessionOf(s.host, s)),
    unfinished: arranged.unfinished,
    hiddenDone: arranged.hiddenDone,
  });
}

function checkedHost(h: Checked): out.CheckedHost {
  const none = { harness: null, accounts: [], config: null, state: null, harnesses: [], link: null, way: h.way };
  if (!h.ok) return { host: h.host, ok: h.ready, error: h.error, ...none };
  if ('reportedAt' in h.result) return { host: h.host, ok: h.ready, error: null, ...none };
  const { harnesses, accounts, config, state, link } = h.result;
  const usual = harnesses.find((x) => x.id === 'claude'); // from when there was no other
  return {
    host: h.host,
    ok: h.ready,
    error: null,
    harness: usual
      ? { name: usual.name, program: usual.program, version: usual.version, minimum: usual.minimum }
      : null,
    accounts: accounts.map(({ account, dir, signedIn, harness }) => ({ account, dir, signedIn, harness })),
    config,
    state,
    harnesses: harnesses.map(({ id, name, program, version, minimum, preview, problem }) => ({
      id,
      name,
      program,
      version,
      minimum,
      preview,
      problem,
    })),
    link,
    way: h.way,
  };
}

/** `check`: what each host said of itself; `error` when it did not. */
export function checkJson(hosts: readonly Checked[]): out.CheckAnswer {
  return answer({ hosts: hosts.map(checkedHost) });
}

/** What `prompt` and `answer` give. */
export function spokenJson(r: On<{ session: Row }>): out.PromptAnswer {
  return about(r);
}

export function interruptJson(r: On<Answers['interrupt']>): out.InterruptAnswer {
  return { ...about(r), interrupted: r.interrupted };
}

export function waitJson(r: On<{ session: Row }>): out.WaitAnswer {
  return about(r);
}

function saidOf({ turn, at, text }: out.SaidInTurn): out.SaidInTurn {
  return { turn, at, text };
}

export function summaryJson(r: On<Answers['summary']>): out.SummaryAnswer {
  return {
    ...about(r),
    name: r.name,
    title: r.title,
    job: jobOf(r.job),
    intent: r.intent,
    intentFrom: r.intentFrom,
    turns: r.turns,
    prompts: r.prompts.map(saidOf),
    lastMessage: r.lastMessage && saidOf(r.lastMessage),
    subagents: r.subagents.map((a) => subagentOf(a, r.session.sessionId)),
    transcript: r.transcript,
    cutOff: r.cutOff && { tool: r.cutOff.tool, input: r.cutOff.input },
  };
}

export function searchJson(r: On<Answers['search']>): out.SearchAnswer {
  const { words, total, offset, limit, next, turns } = r;
  const matches = r.matches.map(({ turn, from, at, part, snippet }) => ({ turn, from, at, part, snippet }));
  return { ...about(r), words, total, offset, limit, next, turns, matches };
}

/** Each item keeps the keys of its type: text and `at` for a reply, name and input for a tool call, error and text for its result. */
export function readJson(r: On<Answers['read']>): out.ReadAnswer {
  const turns = r.turns.map(({ turn, from, at, prompt, items }) => ({ turn, from, at, prompt, items }));
  return { ...about(r), from: r.from, to: r.to, total: r.total, turns };
}

export function peekJson(r: On<Answers['peek']>): out.PeekAnswer {
  const { detail, result, lastMessage, screen, where } = r;
  return { ...about(r), detail, result, lastMessage: lastMessage?.text ?? null, screen, where };
}

/** A new session, and the one that it carries on from. */
export type Begun = On<Answers['start']> & { from: out.NewAnswer['from'] };

export function newJson(r: Begun): out.NewAnswer {
  const { id, name, sessionId, dir, account, link, from, notes } = r;
  return {
    ...about(r),
    id,
    name,
    sessionId,
    dir,
    account,
    link,
    from: from && { id: from.id, name: from.name, handoff: from.handoff },
    notes,
  };
}

/** A message that was delivered, and what it said of its sender. */
export type Sent = On<Answers['send']> &
  Pick<out.SendAnswer, 'msgId' | 'fromName' | 'from' | 'fromMode' | 'replyHint' | 'notes'>;

export function sendJson(r: Sent): out.SendAnswer {
  const { msgId, fromName, from, fromMode, replyHint, seen, notes } = r;
  return { ...about(r), account: r.session.account, msgId, fromName, from, fromMode, replyHint, seen, notes };
}

export function stopJson(r: On<Answers['stop']>): out.StopAnswer {
  return { ...about(r), stopped: r.stopped, note: r.note ?? null };
}

/** A session that was marked; `self` is one that did it to itself. */
export type Marked = On<Answers['mark']> & { self: boolean };

export function markJson(r: Marked): out.MarkAnswer {
  const { self, stopped, stopsLater, note = null } = r;
  return { ...about(r), self, mark: markOf(r.mark), stopped, stopsLater, note };
}

/** A conversation that was taken on, and what kind of session it was before. */
export type TakenOn = On<Answers['take']> & { was: out.TakeAnswer['was'] };

export function takeJson(r: TakenOn): out.TakeAnswer {
  return { ...about(r), was: r.was, notes: r.notes };
}

export function wakeJson(r: On<Answers['wake']>): out.WakeAnswer {
  const { woken, note = null, link, oldLink, sameLink, sessionId, sameSession, notes } = r;
  return { ...about(r), woken, note, link, oldLink, sameLink, sessionId, sameSession, notes };
}
