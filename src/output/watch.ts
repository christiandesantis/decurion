/**
 * `agents watch`: one JSON line for every change to a session, so a program can follow all of
 * them over one pipe. Each host is listed on its own clock and compared with the time before.
 */

import type { HostReply } from '../reach/index.ts';
import { sessionOf } from './json.ts';
import { SCHEMA, type Session, type WatchEvent, type WatchLine } from './schema.ts';

const LOCAL_SECONDS = 2; // one list here takes about a tenth of a second
const REMOTE_SECONDS = 10; // each one is an ssh connection

/** What tells sessions apart from one list to the next. A background one keeps its short id while its conversation, and so its key, is not known yet. */
function keyOf(s: Session): string {
  return s.id ? `${s.account} ${s.id}` : (s.key ?? `${s.account} ${s.sessionId}`);
}

/** A session without the time its job was last written, which moves with nothing else changing. */
function content(s: Session): string {
  return JSON.stringify(s, (key, value: unknown) => (key === 'updatedAt' ? undefined : value));
}

type Change = Extract<WatchEvent, { session: Session }>;

/** The events between two lists of one host. `before` is by key, and changed to hold `sessions`. */
export function diff(before: Map<string, Session>, sessions: readonly Session[]): Change[] {
  const events: Change[] = [];
  const now = new Map(sessions.map((s) => [keyOf(s), s]));
  for (const [key, s] of now) {
    const old = before.get(key);
    if (!old) events.push({ event: 'added', session: s });
    else if (content(old) !== content(s)) events.push({ event: 'changed', session: s });
  }
  for (const [key, s] of before) if (!now.has(key)) events.push({ event: 'removed', session: s });
  before.clear();
  for (const [key, s] of now) before.set(key, s);
  return events;
}

/**
 * Follow the hosts until `wait` answers false. Every session starts as an `added` event; a
 * `ready` event follows once each host has answered or failed for the first time. A host that
 * stops answering keeps its sessions and gives one `host` event, and another when it is back.
 * An account that fails to list is left out of the comparison, so its sessions do not vanish.
 */
export async function watch({
  here,
  names,
  list,
  print,
  wait,
  seconds,
  now = Date.now,
}: {
  here: string;
  names: readonly string[];
  list: (name: string) => Promise<HostReply<'list'>>;
  print: (line: string) => void;
  wait: (ms: number) => Promise<boolean>;
  seconds?: number | undefined;
  now?: (() => number) | undefined;
}): Promise<void> {
  const emit = (e: WatchEvent) => {
    const line: WatchLine = { schema: SCHEMA, at: new Date(now()).toISOString(), ...e };
    print(`${JSON.stringify(line)}\n`);
  };
  let pending = names.length;
  const follow = async (name: string) => {
    const known = new Map<string, Session>();
    let trouble: string | null = null;
    let first = true;
    const every = 1000 * (seconds ?? (name === here ? LOCAL_SECONDS : REMOTE_SECONDS));
    do {
      const r = await list(name);
      const failing = r.ok ? r.result.errors : [];
      const error = r.ok ? failing.map((e) => `${e.account} account: ${e.error}`).join('; ') || null : r.error;
      if (error !== trouble) emit({ event: 'host', host: name, reachable: r.ok || r.code !== 'unreachable', error });
      trouble = error;
      if (r.ok) {
        const kept = [...known.values()].filter((s) => failing.some((e) => e.account === s.account));
        for (const e of diff(known, [...r.result.sessions.map((s) => sessionOf(name, s)), ...kept])) emit(e);
      }
      if (first && --pending === 0) emit({ event: 'ready' });
      first = false;
    } while (await wait(every));
  };
  await Promise.all(names.map(follow));
}
