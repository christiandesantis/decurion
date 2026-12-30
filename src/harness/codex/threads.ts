/** Its conversations, which Codex calls threads, as sessions. */

import fs from 'node:fs';
import path from 'node:path';

import { namesIn } from '../../util/files.ts';
import { toMs } from '../../util/text.ts';
import { fields, isNumber, items, text, type Fields } from '../../util/unknown.ts';
import { abilities } from '../can.ts';
import type { Ask, Found, Mark, Origin, Reason, Root, Sleep } from '../types.ts';
import { timeOf } from './turns.ts';

/** Where a thread is right now: in the shared server, open in another program, or nowhere. */
export type Place = 'server' | 'elsewhere' | 'nowhere';

const REASONS: Readonly<Record<string, Reason>> = {
  completed: 'idle',
  interrupted: 'interrupted',
  failed: 'failed',
};
const CLAIMS: Partial<Record<Reason, string>> = {
  idle: 'after its last turn',
  interrupted: 'in the middle of a turn, or that was stopped',
  failed: 'its last turn failed',
};

/** What is looked up of a thread besides what the server says in its list. */
export interface Seen {
  place: Place;
  listed: boolean; // whether it belongs into a list without the ended ones
  lastTurn: string | null; // how its last turn ended, for one that sleeps
  ask: Ask | null;
  answers: boolean; // whether that takes an answer from here
  mark: Mark | null;
}

/**
 * Where a session comes from. The shared server keeps what a terminal, an app or this tool started and does
 * not say which, so all of these are background sessions: the harness runs them itself. Only `codex exec`
 * has a program of its own.
 */
function originOf(source: unknown, place: Place): Origin {
  if (source === 'exec') return 'script';
  if (place !== 'elsewhere') return 'background';
  return source === 'cli' ? 'terminal' : 'unknown';
}

/** A mark holds until something is said after it. */
function holds(mark: Mark | null, updatedAt: string | null): mark is Mark {
  // Codex counts in whole seconds, and the mark is set in the same one as what it ends.
  return mark !== null && !mark.wokenAt && !(toMs(updatedAt) > toMs(mark.at) + 1000);
}

/** The session that a thread is. */
export function foundOf(root: Root, thread: Fields, seen: Seen): Found {
  const { place, ask } = seen;
  const { type, activeFlags } = fields(thread.status);
  const sessionId = text(thread.id);
  const updatedAt = isNumber(thread.updatedAt) ? timeOf(thread.updatedAt * 1000) : null;
  const on = place !== 'nowhere';
  const works = place === 'server' && type === 'active';
  const asks = works && items(activeFlags).length > 0;
  const mark = holds(seen.mark, updatedAt) ? seen.mark : null;
  const why = REASONS[seen.lastTurn ?? ''] ?? 'unknown';
  const origin = originOf(thread.source, place);
  const sleep: Sleep = {
    claim: mark?.mark ?? CLAIMS[why] ?? 'no record',
    since: mark?.at ?? updatedAt,
    cause: null,
    state: null,
    needs: null,
    mark,
  };
  const server = place === 'server';
  return {
    account: root.account,
    harness: 'codex',
    sessionId,
    name: text(thread.name),
    cwd: text(thread.cwd),
    kind: origin === 'background' ? 'background' : 'interactive',
    origin,
    running: on,
    // `codex exec` lives for one turn, so it works for as long as it is there.
    status: asks ? 'waiting' : works || (place === 'elsewhere' && origin === 'script') ? 'busy' : on ? 'idle' : null,
    since: on ? updatedAt : sleep.since,
    needs: ask?.text ?? (asks ? 'an answer' : null),
    rest: on
      ? null
      : { state: 'asleep', why: mark ? (mark.mark === 'done' ? 'finished' : 'stopped') : why, since: sleep.since },
    startedAt: isNumber(thread.createdAt) ? thread.createdAt * 1000 : null,
    found: !seen.listed,
    can: abilities({
      read: true,
      message: server,
      attach: place !== 'elsewhere',
      stop: server,
      done: seen.listed && origin === 'background',
      wake: place === 'nowhere',
      interrupt: works,
    }),
    direct: place === 'elsewhere' ? [] : ask === null || seen.answers ? ['prompt', 'answer'] : ['prompt'],
    ask,
    elsewhere: [],
    id: null,
    pid: null,
    state: type === 'systemError' ? 'failed' : null,
    waitingFor: asks ? (ask?.kind === 'question' ? 'input needed' : 'permission prompt') : null,
    rc: false,
    link: null,
    job: null,
    // It stays open for a minute after it was marked, which is no reason to go on showing it.
    class: works ? null : (mark?.mark ?? null),
    heldElsewhere: false,
    sleep: on ? null : sleep,
    wontOpen: place === 'elsewhere' ? 'is open in another program, and Codex opens it only once' : null,
  };
}

const LOCKS = 'thread-writer-locks';

/**
 * The threads that some program has open, the shared server's among them. Codex locks a file for each while
 * it does and removes it afterwards; one that was left behind by a crash is told by the lock where the
 * system says who holds one.
 */
export function openThreads(root: Root, platform: NodeJS.Platform): Set<string> {
  const dir = path.join(root.dir, LOCKS);
  const files = namesIn(dir).filter((f) => /^[0-9a-f-]{36}\.lock$/.test(f));
  if (!files.length) return new Set();
  const locked = platform === 'linux' ? lockedFiles() : null;
  const isOpen = (file: string) => {
    if (!locked) return true;
    const stat = fs.statSync(path.join(dir, file), { throwIfNoEntry: false });
    return stat !== undefined && locked.has(stat.ino);
  };
  return new Set(files.filter(isOpen).map((f) => f.slice(0, -'.lock'.length)));
}

/** The files that are locked on this machine, by inode; null when the system does not say. */
function lockedFiles(): Set<number> | null {
  try {
    const lines = fs.readFileSync('/proc/locks', 'utf8').split('\n');
    return new Set(
      lines.flatMap((l) => Number(/ FLOCK .* [0-9a-f]+:[0-9a-f]+:(\d+) /.exec(l)?.[1] ?? NaN)).filter(Number.isFinite),
    );
  } catch {
    return null;
  }
}
