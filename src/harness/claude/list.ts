/**
 * Every session of an account as one kind of row, with where it comes from, why it sleeps and what can be
 * done with it.
 */

import { isDir } from '../../util/files.ts';
import { isoOrNull } from '../../util/text.ts';
import { abilities, elsewhere } from '../can.ts';
import type { Machine, Memory } from '../contract.ts';
import type { Found, Lifecycle, Listed, More, Registered, Root } from '../types.ts';
import { inboxProblem, selfSocket } from './inbox.ts';
import { safeLifecycle } from './lifecycle.ts';
import { jobFields, jobState, listed, registry, wontOpen as whyNot } from './sessions.ts';
import { classify, reasonOf, sleepFields, starting } from './supervisor.ts';
import { lastMessage, subagents, transcriptFacts, transcriptFile, transcripts } from './transcripts.ts';

const HARNESS = 'claude' as const;
// Claude Code takes a person's words and answers only in a terminal.
const BY_TERMINAL = { direct: [], ask: null };

/**
 * One account's sessions as Claude Code lists them, with stale pids dropped (an exited
 * interactive session goes; a background session stays, as not running), where each comes from
 * and its Remote Control from the registry, and each background session's class. `lastMessage`
 * adds the end of each conversation, `subagents` the subagents of the running sessions, `ended`
 * the conversations that Claude Code no longer lists (see endedRows).
 */
export function listRoot(h: Machine, root: Root, memory: Memory, extra: More = {}): Found[] {
  const entries = listed(h, root);
  const registered = registry(root);
  const byPid = new Map(registered.map((e) => [e.pid, e]));
  // A conversation a live process holds (open in a terminal, say) is not asleep, whatever its old job says.
  const holders = registered.filter((e) => e.sessionId && h.isLive(e.pid));
  // The log is read once per account, and only when a session there is asleep.
  let lifecycle: Lifecycle | null = null;
  const events = () => (lifecycle ??= safeLifecycle(h, root)).sessions;
  const rows: Found[] = [];
  for (const e of entries) {
    const alive = h.isLive(e.pid);
    if (e.kind !== 'background') {
      if (e.pid === null || alive) rows.push(interactiveRow(h, root, e, byPid.get(e.pid ?? 0) ?? null, extra));
      continue;
    }
    const st = jobState(root, e.id);
    // A shell command never has a process that is listed, so nothing would end its start.
    const live = alive || (!st?.shell && starting(e.id ? events()[e.id] : null, st?.state ?? e.state, h.now()));
    // While it sleeps the list names the conversation it began with, even when it would go on with another.
    const sessionId = live ? e.sessionId : (st?.resumes ?? e.sessionId);
    const reg = (live && byPid.get(e.pid ?? 0)) || null;
    // Its own process can take a moment to end after it is no longer listed, and is no other holder.
    const heldElsewhere = !live && holders.some((x) => x.sessionId === sessionId && !(x.background && x.id === e.id));
    const sleeps =
      live || heldElsewhere
        ? null
        : classify(
            { kind: 'background', running: false, state: e.state },
            { ev: e.id ? events()[e.id] : null, st, mark: e.id ? memory.mark(e.id) : null },
          );
    const transcript = transcriptFile(root, { ...e, sessionId }, st);
    const wontOpen = whyNot({ running: live, heldElsewhere }, st, transcript);
    const waitingFor = live ? e.waitingFor : null;
    const asks = live && (e.state === 'blocked' || e.status === 'waiting');
    rows.push({
      ...common(root, { ...e, sessionId }),
      former: st?.sessionId && st.sessionId !== sessionId ? st.sessionId : null,
      kind: 'background',
      origin: 'background',
      running: live,
      pid: alive ? e.pid : null,
      status: live ? e.status : null,
      waitingFor,
      needs: asks ? (st?.needs ?? st?.detail ?? waitingFor) : (sleeps?.needs ?? null),
      rc: Boolean(reg?.link),
      link: reg ? reg.link : (st?.link ?? null),
      job: jobFields(st),
      class: sleeps?.class ?? 'running',
      heldElsewhere,
      sleep: sleeps && sleepFields(sleeps),
      rest: sleeps && { state: 'asleep', why: reasonOf(sleeps), since: sleeps.since },
      since: sleeps ? sleeps.since : isoOrNull(reg?.statusAt ?? NaN),
      wontOpen,
      elsewhere: elsewhere(reg?.link ?? null),
      ...BY_TERMINAL,
      can: abilities({
        read: transcript !== null,
        message: live && takesMessages(h, root, reg),
        attach: !wontOpen,
        stop: live,
        done: true,
        wake: !live && !wontOpen,
      }),
      ...whenAsked(extra, { sessionId, running: live }, transcript, reg),
    });
  }
  if (extra.ended) rows.push(...endedRows(root, rows, extra));
  return rows;
}

/** What a row says of any session that Claude Code lists. */
function common(root: Root, e: Listed) {
  const { id, sessionId, name, state, cwd, startedAt } = e;
  return {
    account: root.account,
    harness: HARNESS,
    id,
    sessionId,
    name,
    key: null,
    state,
    cwd,
    startedAt,
    found: false,
  };
}

/** The row of a session that something else than Claude Code's own supervisor runs. */
function interactiveRow(h: Machine, root: Root, e: Listed, reg: Registered | null, extra: More): Found {
  const transcript = transcriptFile(root, e, null);
  const asks = e.pid !== null && (e.state === 'blocked' || e.status === 'waiting');
  return {
    ...common(root, e),
    kind: 'interactive',
    origin: reg?.origin ?? 'unknown',
    running: true,
    pid: e.pid,
    status: e.pid === null ? null : e.status,
    waitingFor: e.pid === null ? null : e.waitingFor,
    needs: asks ? e.waitingFor : null,
    rc: Boolean(reg?.link),
    link: reg?.link ?? null,
    job: null,
    class: null,
    heldElsewhere: false,
    sleep: null,
    rest: null,
    since: isoOrNull(reg?.statusAt ?? NaN),
    wontOpen: null,
    elsewhere: elsewhere(reg?.link ?? null),
    ...BY_TERMINAL,
    can: abilities({ read: transcript !== null, message: e.pid !== null && takesMessages(h, root, reg) }),
    ...whenAsked(extra, { sessionId: e.sessionId, running: true }, transcript, reg),
  };
}

export function takesMessages(h: Machine, root: Root, reg: Registered | null): boolean {
  return inboxProblem(h, root, reg, selfSocket(h.env)) === null;
}

/** What a list holds of a session only when it was asked for. */
function whenAsked(
  extra: More,
  s: { sessionId: string | null; running: boolean },
  transcript: string | null,
  reg: Registered | null,
): Pick<Found, 'lastMessage' | 'subagents'> {
  return {
    ...(extra.lastMessage ? { lastMessage: s.sessionId ? lastMessage(transcript) : null } : {}),
    ...(extra.subagents ? { subagents: s.running ? subagents(transcript, s, reg?.startedAt ?? null) : [] } : {}),
  };
}

/** What a row says of a session of which nothing more is known yet. */
const UNKNOWN = {
  harness: HARNESS,
  pid: null,
  status: null,
  state: null,
  waitingFor: null,
  needs: null,
  rc: false,
  link: null,
  job: null,
  heldElsewhere: false,
  wontOpen: null,
} as const;

/** The row of a session that started a moment ago and that Claude Code does not list yet. */
export function newRow(root: Root, id: string, dir: string): Found {
  return {
    ...UNKNOWN,
    account: root.account,
    id,
    sessionId: null,
    name: null,
    kind: 'background',
    origin: 'background',
    running: true,
    cwd: dir,
    startedAt: null,
    class: 'running',
    sleep: null,
    rest: null,
    since: null,
    found: false,
    elsewhere: [],
    ...BY_TERMINAL,
    can: abilities({ attach: true, stop: true, done: true }),
  };
}

/** The row of a conversation that only its transcript tells of; null for a transcript nothing was said in. */
export function endedRow(root: Root, sessionId: string, file: string, extra: More = {}): Found | null {
  const facts = transcriptFacts(file);
  if (!facts) return null;
  const { origin, name, cwd, startedAt, endedAt } = facts;
  return {
    ...UNKNOWN,
    account: root.account,
    id: null,
    sessionId,
    name,
    kind: origin === 'background' ? 'background' : 'interactive',
    origin,
    running: false,
    cwd,
    startedAt,
    class: null,
    sleep: { claim: 'ended', since: endedAt, cause: null, state: null, needs: null, mark: null },
    rest: { state: 'ended', why: facts.why, since: endedAt },
    since: endedAt,
    found: true,
    elsewhere: [],
    ...BY_TERMINAL,
    can: abilities({ read: true, take: cwd !== null && isDir(cwd) }),
    ...whenAsked(extra, { sessionId, running: false }, file, null),
  };
}

/** The conversations of an account that ended and that no row is about, the latest first. */
function endedRows(root: Root, rows: readonly Found[], extra: More): Found[] {
  const known = new Set(rows.map((s) => s.sessionId));
  return [...transcripts(root)]
    .filter(([id]) => !known.has(id))
    .flatMap(([id, file]) => endedRow(root, id, file, extra) ?? [])
    .sort((a, b) => String(b.sleep?.since).localeCompare(String(a.sleep?.since)));
}
