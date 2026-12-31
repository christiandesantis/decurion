/** Acting on a session: stop, park, finish, wake and message it. */

import fs from 'node:fs';
import path from 'node:path';

import { abilities, harnessOf } from '../harness/index.ts';
import type { Direct, Mark, Reason, SessionClass } from '../harness/index.ts';
import { Failure } from '../util/errors.ts';
import { isInstalled, partOf } from '../util/parts.ts';
import { oneLine } from '../util/text.ts';
import type { Host } from './context.ts';
import { backgroundOnly, resolve } from './find.ts';
import { accountOf, expandHome, roots } from './folders.ts';
import { rowsOf, withSessions } from './list.ts';
import type { Answers, Asked, Request, Row } from './protocol.ts';
import { markWoken, saveMark, type StoredMark } from './state.ts';

const STOP_WAIT_MIN_MS = 3000; // a session stopping itself waits at least this long
const STOP_WAIT_MAX_MS = 180000; // and at most this long for its reply to finish

const STOPPED: Record<Mark['mark'] | 'stopped-by-hand', { claim: string; why: Reason }> = {
  parked: { claim: 'parked', why: 'stopped' },
  done: { claim: 'done', why: 'finished' },
  'stopped-by-hand': { claim: 'stopped by hand', why: 'stopped' },
};

/** A session's row as it is once it has been stopped, or marked and stopped. */
function stoppedRow(h: Host, s: Row, cls: keyof typeof STOPPED & SessionClass, mark: Mark | null = null): Row {
  const since = new Date(h.now()).toISOString();
  const { claim, why } = STOPPED[cls];
  return {
    ...s,
    running: false,
    pid: null,
    status: null,
    waitingFor: null,
    rc: false,
    class: s.class && cls,
    elsewhere: [],
    can: abilities({ ...s.can, message: false, stop: false, wake: s.can.attach }),
    sleep: { claim, since, cause: 'killed', state: s.state, needs: s.needs, mark: mark && markFields(mark) },
    rest: { state: 'asleep', why, since },
    since,
  };
}

function markFields({ mark, at, handoff, note, wokenAt, auto }: Mark): Mark {
  return { mark, at, handoff, note, wokenAt, auto };
}

/** What a mark is kept under: the short id, or the conversation where there is none. */
function markId(s: Row): string {
  const id = s.id ?? s.sessionId;
  if (id === null) throw new Failure(`${s.name ?? 'the session'} has no id yet`, 'refused');
  return id;
}

/** Whether a session can be stopped; refuses one of a kind that never can. */
function stops(s: Row, does: string): boolean {
  if (!s.can.stop) backgroundOnly(s, does);
  return s.can.stop;
}

/** Stop a background session (its conversation is kept). */
export async function stop(h: Host, req: Asked['stop']): Promise<Answers['stop']> {
  const t = await resolve(h, req.query, req);
  if (!stops(t.session, 'agents stops')) return { ...t, stopped: false, note: 'it was not running' };
  const failed = await end(h, t);
  if (failed) throw new Failure(failed);
  return { ...t, session: stoppedRow(h, t.session, 'stopped-by-hand'), stopped: true };
}

/** End what runs for a session; gives why that failed, or null. */
function end(h: Host, { session, root }: Pick<Answers['resolve'], 'session' | 'root'>): Promise<string | null> {
  return withSessions(h, accountOf(h, { root }), (all) =>
    all.stop ? all.stop(session) : 'its harness cannot stop a session',
  );
}

/**
 * Put a mark on a background session, then stop it: `parked` (with an optional
 * handoff file, which must exist on this host, and note) or `done`. Only `agents` reads the
 * mark; nothing is written into Claude Code's files. A session stopping itself (`self`) is
 * stopped by a detached process once its reply has finished (see stopWhenIdle), so the
 * command returns at once and the reply is not cut off.
 */
export async function markAndStop(h: Host, req: Asked['mark']): Promise<Answers['mark']> {
  const t = await resolve(h, req.query, req);
  const s = t.session;
  const running = stops(s, `agents ${req.mark === 'parked' ? 'park' : 'done'} marks and stops`);
  const id = markId(s);
  const handoff = req.handoff ? path.resolve(expandHome(h, req.handoff)) : null;
  if (handoff && !fs.existsSync(handoff)) throw new Failure(`no handoff file ${handoff} on this host`, 'not-found');
  const root = accountOf(h, t);
  const mark: StoredMark = {
    mark: req.mark,
    at: new Date(h.now()).toISOString(),
    id,
    sessionId: s.sessionId,
    name: s.name,
    account: root.account,
    cwd: s.cwd,
    handoff,
    note: req.note || null,
    auto: false,
    wokenAt: null,
  };
  saveMark(h, mark);
  // One without a short id is let go of by its harness, once its reply has finished.
  if (running && req.self && s.id === null)
    return { ...t, mark, stopped: false, stopsLater: false, note: `${harnessOf(root).name} lets go of it by itself` };
  if (running && req.self) {
    // Only a session here can stop itself. A host this was sent to has no file to run again (src/reach/bundle.ts).
    if (!isInstalled()) throw new Failure('a session can stop itself only on its own host', 'refused');
    const job: Request<'stopWhenIdle'> = { op: 'stopWhenIdle', query: id, account: root.account, since: h.now() };
    const packed = Buffer.from(JSON.stringify(job)).toString('base64');
    h.spawnDetached(process.execPath, [partOf('remote.cjs'), packed], {
      env: h.env,
      cwd: h.home,
    });
    return { ...t, mark, stopped: false, stopsLater: true };
  }
  const failed = running ? await end(h, t) : null;
  if (failed) throw new Failure(`marked ${req.mark}, but ${failed}`);
  return {
    ...t,
    session: stoppedRow(h, s, req.mark, mark),
    mark,
    stopped: running,
    stopsLater: false,
    ...(running ? {} : { note: 'it was already asleep' }),
  };
}

/**
 * Stop a session once its reply has finished: wait at least STOP_WAIT_MIN_MS, then until its
 * registry entry says idle with a status newer than the request, at most STOP_WAIT_MAX_MS,
 * then `claude stop`. Run by the detached process markAndStop starts; logs to park.log.
 */
export async function stopWhenIdle(h: Host, req: Asked['stopWhenIdle']): Promise<Answers['stopWhenIdle']> {
  const root = roots(h).find((r) => r.account === req.account);
  if (!root) throw new Failure(`no account ${req.account} on this host`, 'refused');
  const { since = h.now(), minMs = STOP_WAIT_MIN_MS, maxMs = STOP_WAIT_MAX_MS } = req;
  const result = await withSessions(h, root, (all) => all.stopLater?.(req.query, { since, minMs, maxMs }));
  if (!result) throw new Failure('its harness cannot stop a session', 'refused');
  try {
    fs.mkdirSync(h.stateDir, { recursive: true });
    fs.appendFileSync(
      path.join(h.stateDir, 'park.log'),
      `${oneLine(`${new Date(h.now()).toISOString()} ${root.account} ${req.query}: ${result.stopped ? 'stopped' : 'not stopped'}, ${result.why}${result.error ? ` (${result.error})` : ''}`)}\n`,
    );
  } catch {}
  return result;
}

/** Wake a sleeping session without attaching. A mark on it is noted as woken. A running session is left alone. */
export async function wake(h: Host, req: Asked['wake']): Promise<Answers['wake']> {
  const t = await resolve(h, req.query, req);
  const s = t.session;
  const { link, sessionId } = s;
  if (!s.can.wake) {
    backgroundOnly(s, 'agents wake respawns');
    if (!s.running) throw new Failure(`refused: ${s.name ?? s.id} ${s.wontOpen ?? 'cannot be woken'}`, 'refused');
    const as = { link, oldLink: link, sameLink: true, sessionId, sameSession: true, notes: [] };
    return { ...t, woken: false, note: 'it is already running', ...as };
  }
  const root = accountOf(h, t);
  const woken = await withSessions(h, root, (all) => all.wake?.(s, { waitMs: req.waitMs }));
  if (!woken) throw new Failure('its harness cannot wake a session', 'refused');
  markWoken(h, root.account, markId(s));
  const now = woken.session.sessionId;
  const sameSession = now === sessionId;
  const [row] = rowsOf(h, root, [woken.session]);
  const key = sameSession ? s.key : (row?.key ?? null);
  return {
    ...t,
    session: { ...woken.session, key, formerKey: s.formerKey },
    woken: true,
    link: woken.link,
    oldLink: woken.oldLink,
    sameLink: woken.link === woken.oldLink,
    sessionId: now,
    sameSession,
    notes: woken.notes,
  };
}

/** Hand a message to a live session on this host, as another session's words. */
export async function send(h: Host, req: Asked['send']): Promise<Answers['send']> {
  const t = await resolve(h, req.query, req);
  const s = t.session;
  const who = `${s.name ?? s.id ?? s.sessionId} (${t.root.account} account)`;
  if (s.found && !s.can.wake) throw new Failure(`refused: ${who} has ended, so nothing is listening`, 'refused');
  if (!s.running) {
    const ref = s.id ?? s.sessionId;
    if (s.wontOpen) throw new Failure(`refused: ${who} is asleep and ${s.wontOpen}`, 'refused');
    throw new Failure(
      `refused: ${who} is asleep, so nothing is listening; wake it with agents wake ${ref} (or agents open ${ref}), then send again`,
      'refused',
    );
  }
  const asked = { verify: req.verify ?? false, waitMs: req.waitMs };
  const sent = await withSessions(h, accountOf(h, t), (all) => all.message?.(s, req.message, asked));
  if (!sent) throw new Failure(`refused: ${who} takes no messages`, 'refused');
  return { session: s, root: t.root, msgId: req.message.id, ...sent };
}

/** What opens a session in a terminal of this host. Opening a parked or done one wakes it, so its mark stops counting. */
export async function open(h: Host, req: Asked['open']): Promise<Answers['open']> {
  const t = await resolve(h, req.query, req);
  const s = t.session;
  if (!s.can.attach) {
    backgroundOnly(s, 'agents open attaches to');
    throw new Failure(`refused: ${s.name ?? s.id} ${s.wontOpen ?? 'cannot be opened'}`, 'refused');
  }
  const root = accountOf(h, t);
  harnessOf(root).require(h);
  const argv = await withSessions(h, root, (all) => all.attach?.(s));
  if (!argv) throw new Failure('its harness cannot open a session', 'refused');
  return { ...t, argv };
}

/** Refuse a session that takes a person's words or answers only in its terminal. */
function requireDirect(s: Row, what: Direct): void {
  if (s.direct.includes(what)) return;
  const where = s.can.attach
    ? `; it takes them only in its terminal: agents open ${s.id ?? s.sessionId}`
    : `, because it ${s.wontOpen ?? 'takes them only where it is open'}`;
  throw new Failure(
    `refused: ${s.name ?? s.id ?? s.sessionId} cannot be given a person's words from here${where}`,
    'refused',
  );
}

/** Speak in a session as the person. A sleeping one wakes for it. */
export async function prompt(h: Host, req: Asked['prompt']): Promise<Answers['prompt']> {
  const t = await resolve(h, req.query, req);
  requireDirect(t.session, 'prompt');
  if (!req.text.trim()) throw new Failure('there is nothing to say', 'usage');
  await withSessions(h, accountOf(h, t), (all) => all.prompt?.(t.session, req.text));
  return resolve(h, t.session.key ?? req.query, req);
}

/** Answer what a session asks, as the person. `ask` names the question that they saw, so that no later one is answered by it. */
export async function answer(h: Host, req: Asked['answer']): Promise<Answers['answer']> {
  const t = await resolve(h, req.query, req);
  requireDirect(t.session, 'answer');
  await withSessions(h, accountOf(h, t), (all) => all.answer?.(t.session, req.ask, req.given));
  return resolve(h, t.session.key ?? req.query, req);
}

/** End the turn of a session and keep it open. */
export async function interrupt(h: Host, req: Asked['interrupt']): Promise<Answers['interrupt']> {
  const t = await resolve(h, req.query, req);
  const { session: s } = t;
  const root = accountOf(h, t);
  await withSessions(h, root, async (all) => {
    if (!all.interrupt)
      throw new Failure(
        `refused: ${harnessOf(root).name} ends a turn only in its terminal; agents stop ends the session`,
        'refused',
      );
    if (s.can.interrupt) await all.interrupt(s);
  });
  return { ...(await resolve(h, s.key ?? req.query, req)), interrupted: s.can.interrupt };
}
