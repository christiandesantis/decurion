/**
 * Every session of this host as one kind of row, with its key, where it comes from and what can be
 * done with it.
 */

import * as harness from '../harness/index.ts';
import type { Abilities, Elsewhere, Lifecycle, Listed, Registered, Root } from '../harness/index.ts';
import { errorText } from '../util/unknown.ts';
import type { Host } from './context.ts';
import { rootRef, roots } from './folders.ts';
import type { AccountError, Answers, Asked, LocalKey, Row } from './protocol.ts';
import { readMark, readRestarts, safeLifecycle, sleepFields } from './state.ts';
import type { Restart } from './state.ts';
import { isoOrNull, toMs } from '../util/text.ts';

/**
 * What can be done with a session from here. This is what the commands go by too, so a program
 * that shows only what is true here never offers something that is then refused.
 *
 * | ability | the command |
 * |---|---|
 * | read | `summary`, `search`, `read` |
 * | message | `send`, as another session's words |
 * | attach | `open`, in a terminal |
 * | prompt, answer | typing the person's own words, or the answer to a question, in that terminal |
 * | stop | `stop`, `park` and `done` ending its process |
 * | wake | `wake` |
 */
export function abilities({
  read = false,
  message = false,
  attach = false,
  stop = false,
  wake = false,
}: Partial<Abilities> = {}): Abilities {
  return { read, message, prompt: attach, answer: attach, attach, stop, wake };
}

const HARNESS = 'claude' as const;

/** Where else a session can be reached than through `agents`. */
export function elsewhere(link: string | null): Elsewhere[] {
  return link ? [{ where: 'remote-control', link }] : [];
}

/**
 * Give each row of an account its `key`: account and conversation, to which the caller puts its
 * name for the host. A conversation that is open twice has two rows. The background session, or
 * else the process that came first, has the plain key, and any other adds its pid.
 */
function setKeys(rows: Row[]): Row[] {
  const taken = new Set<string>();
  const first = [...rows].sort(
    (a, b) =>
      Number(b.kind === 'background') - Number(a.kind === 'background') || (a.startedAt ?? 0) - (b.startedAt ?? 0),
  );
  for (const s of first) {
    if (!s.sessionId) continue;
    const plain: LocalKey = `${s.account}/${s.sessionId}`;
    s.key = taken.has(plain) ? `${plain}+${s.pid ?? s.id}` : plain;
    taken.add(plain);
  }
  return rows;
}

/**
 * One account's sessions as Claude Code lists them, with stale pids dropped (an exited
 * interactive session goes; a background session stays, as not running), where each comes from
 * and its Remote Control from the registry, and each background session's class. `lastMessage`
 * adds the end of each conversation, `subagents` the subagents of the running sessions, `ended`
 * the conversations that Claude Code no longer lists (see endedRows).
 */
function listRoot(h: Host, root: Root, extra: Asked['list'] = {}): Row[] {
  const entries = harness.listed(h, root);
  const registered = harness.registry(root);
  const byPid = new Map(registered.map((e) => [e.pid, e]));
  // A conversation a live process holds (open in a terminal, say) is not asleep, whatever its old job says.
  const holders = registered.filter((e) => e.sessionId && h.isLive(e.pid));
  // The log is read once per account, and only when a session there is asleep.
  let lifecycle: Lifecycle | null = null;
  const events = () => (lifecycle ??= safeLifecycle(h, root)).sessions;
  const rows: Row[] = [];
  for (const e of entries) {
    const live = h.isLive(e.pid);
    if (e.kind !== 'background') {
      if (e.pid === null || live) rows.push(interactiveRow(h, root, e, byPid.get(e.pid ?? 0) ?? null, extra));
      continue;
    }
    const st = harness.jobState(root, e.id);
    const reg = (live && byPid.get(e.pid ?? 0)) || null;
    // Its own process can take a moment to end after it is no longer listed, and is no other holder.
    const heldElsewhere = !live && holders.some((x) => x.sessionId === e.sessionId && !(x.background && x.id === e.id));
    const sleeps =
      live || heldElsewhere
        ? null
        : harness.classify(
            { kind: 'background', running: false, state: e.state },
            { ev: e.id ? events()[e.id] : null, st, mark: readMark(h, root.account, e.id) },
          );
    const transcript = harness.transcriptFile(root, e, st);
    const wontOpen = harness.wontOpen({ running: live, heldElsewhere }, st, transcript);
    const waitingFor = live ? e.waitingFor : null;
    const asks = live && (e.state === 'blocked' || e.status === 'waiting');
    rows.push({
      ...common(root, e),
      kind: 'background',
      origin: 'background',
      running: live,
      pid: live ? e.pid : null,
      status: live ? e.status : null,
      waitingFor,
      needs: asks ? (st?.needs ?? st?.detail ?? waitingFor) : (sleeps?.needs ?? null),
      rc: Boolean(reg?.link),
      link: reg ? reg.link : (st?.link ?? null),
      job: harness.jobFields(st),
      class: sleeps?.class ?? 'running',
      heldElsewhere,
      sleep: sleeps && sleepFields(sleeps),
      rest: sleeps && { state: 'asleep', why: harness.reasonOf(sleeps), since: sleeps.since },
      since: sleeps ? sleeps.since : isoOrNull(reg?.statusAt ?? NaN),
      wontOpen,
      elsewhere: elsewhere(reg?.link ?? null),
      can: abilities({
        read: transcript !== null,
        message: live && takesMessages(h, root, reg),
        attach: !wontOpen,
        stop: live,
        wake: !live && !wontOpen,
      }),
      ...asked(extra, { sessionId: e.sessionId, running: live }, transcript, reg),
    });
  }
  if (extra.ended) rows.push(...endedRows(h, root, rows, extra));
  return setKeys(rows);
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
function interactiveRow(h: Host, root: Root, e: Listed, reg: Registered | null, extra: Asked['list']): Row {
  const transcript = harness.transcriptFile(root, e, null);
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
    can: abilities({ read: transcript !== null, message: e.pid !== null && takesMessages(h, root, reg) }),
    ...asked(extra, { sessionId: e.sessionId, running: true }, transcript, reg),
  };
}

function takesMessages(h: Host, root: Root, reg: Registered | null): boolean {
  return harness.inboxProblem(h, root, reg, harness.selfSocket(h.env)) === null;
}

/** What a list holds of a session only when it was asked for. */
function asked(
  extra: Asked['list'],
  s: { sessionId: string | null; running: boolean },
  transcript: string | null,
  reg: Registered | null,
): Pick<Row, 'lastMessage' | 'subagents'> {
  return {
    ...(extra.lastMessage ? { lastMessage: s.sessionId ? harness.lastMessage(transcript) : null } : {}),
    ...(extra.subagents
      ? { subagents: s.running ? harness.subagents(transcript, s, reg?.startedAt ?? null) : [] }
      : {}),
  };
}

export function safeRows(h: Host, root: Root): Row[] {
  try {
    return listRoot(h, root);
  } catch {
    return [];
  }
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
export function newRow(root: Root, id: string, dir: string): Row {
  return {
    ...UNKNOWN,
    account: root.account,
    id,
    sessionId: null,
    name: null,
    key: null,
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
    can: abilities({ attach: true, stop: true }),
  };
}

/** The start of this machine that ended a conversation: it ran shortly before, and nothing was said in it since. */
function restartOf(restarts: readonly Restart[], root: Root, sessionId: string, endedAt: string | null): string | null {
  const said = toMs(endedAt);
  const ended = restarts.findLast((r) => r.at > said && r.roots[root.dir]?.includes(sessionId));
  return ended ? isoOrNull(ended.at) : null;
}

/** The row of a conversation that only its transcript tells of; null for a transcript nothing was said in. */
export function endedRow(
  root: Root,
  sessionId: string,
  file: string,
  restarts: readonly Restart[],
  extra: Asked['list'] = {},
): Row | null {
  const facts = harness.transcriptFacts(file);
  if (!facts) return null;
  const { origin, name, cwd, startedAt, endedAt } = facts;
  const restart = restartOf(restarts, root, sessionId, endedAt);
  const since = restart ?? endedAt;
  return {
    ...UNKNOWN,
    account: root.account,
    id: null,
    sessionId,
    name,
    key: `${root.account}/${sessionId}`,
    kind: origin === 'background' ? 'background' : 'interactive',
    origin,
    running: false,
    cwd,
    startedAt,
    class: null,
    sleep: { claim: 'ended', since: endedAt, cause: null, state: null, needs: null, mark: null },
    rest: { state: 'ended', why: restart ? 'restart' : facts.why, since },
    since,
    found: true,
    elsewhere: [],
    can: abilities({ read: true }),
    ...asked(extra, { sessionId, running: false }, file, null),
  };
}

/** The conversations of an account that ended and that no row is about, the latest first. */
function endedRows(h: Host, root: Root, rows: readonly Row[], extra: Asked['list']): Row[] {
  const restarts = readRestarts(h);
  const known = new Set(rows.map((s) => s.sessionId));
  return [...harness.transcripts(root)]
    .filter(([id]) => !known.has(id))
    .flatMap(([id, file]) => endedRow(root, id, file, restarts, extra) ?? [])
    .sort((a, b) => String(b.sleep?.since).localeCompare(String(a.sleep?.since)));
}

/** What tells the sessions of a host apart from one list to the next. A background one keeps its short id while its conversation, and so its key, is not known yet. */
export function rowId(s: Pick<Row, 'account' | 'id' | 'sessionId'> & { key: string | null }): string {
  return s.id ? `${s.account} ${s.id}` : (s.key ?? `${s.account} ${s.sessionId}`);
}

/** Every session on every account of this host; an account that fails is reported, not fatal. */
export function list(h: Host, extra: Asked['list'] = {}): Answers['list'] {
  harness.requireProgram(h);
  const rs = roots(h);
  const sessions: Row[] = [];
  const errors: AccountError[] = [];
  for (const root of rs) {
    try {
      sessions.push(...listRoot(h, root, extra));
    } catch (e) {
      errors.push({ account: root.account, error: errorText(e) });
    }
  }
  return { home: h.home, platform: h.platform, program: h.program, roots: rs.map(rootRef), sessions, errors };
}
