/**
 * `agents watch`: one JSON line for every change to a session, so a program can follow all of
 * them over one pipe. Each host is listed on its own clock, or tells of its changes over the link, and
 * is compared with the time before.
 */

import { rowId } from '../host/list.ts';
import type { HostReply } from '../reach/index.ts';
import { sessionOf } from './json.ts';
import { SCHEMA, type Session, type WatchEvent, type WatchLine } from './schema.ts';

const MAX_KEPT = 8 * 1024 * 1024; // characters of sessions whose account fails, or a machine could add more for ever
const LOCAL_SECONDS = 2; // one list here takes about a tenth of a second
const REMOTE_SECONDS = 10; // each one is an ssh connection

// Times that move with nothing else changing.
const RESTLESS = new Set(['updatedAt', 'since']);

/** A session without them. */
function content(s: Session): string {
  return JSON.stringify(s, (key, value: unknown) => (RESTLESS.has(key) ? undefined : value));
}

type Change = Extract<WatchEvent, { session: Session }>;

/** The events between two lists of one host. `before` is by key, and changed to hold `sessions`. */
export function diff(before: Map<string, Session>, sessions: readonly Session[]): Change[] {
  const events: Change[] = [];
  const now = new Map(sessions.map((s) => [rowId(s), s]));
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
  follow,
  print,
  wait,
  seconds,
  now = Date.now,
}: {
  here: string;
  names: readonly string[];
  list: (name: string) => Promise<HostReply<'list'>>;
  follow?: ((name: string) => AsyncIterable<HostReply<'list'>> | null) | undefined; // for a host that tells by itself
  print: (line: string) => void;
  wait: (ms: number) => Promise<boolean>;
  seconds?: number | undefined;
  now?: (() => number) | undefined;
}): Promise<void> {
  const emit = (e: WatchEvent) => {
    const line: WatchLine = { schema: SCHEMA, at: new Date(now()).toISOString(), ...e };
    print(`${JSON.stringify(line)}\n`);
  };
  /** A host that is asked again and again. */
  async function* asked(name: string): AsyncGenerator<HostReply<'list'>, void> {
    const every = 1000 * (seconds ?? (name === here ? LOCAL_SECONDS : REMOTE_SECONDS));
    do yield await list(name);
    while (await wait(every));
  }
  let pending = names.length;
  const compare = async (name: string) => {
    const known = new Map<string, Session>();
    let trouble: string | null = null;
    let first = true;
    for await (const r of follow?.(name) ?? asked(name)) {
      const failing = r.ok ? r.result.errors : [];
      const error = r.ok ? failing.map((e) => `${e.account} account: ${e.error}`).join('; ') || null : r.error;
      if (error !== trouble) emit({ event: 'host', host: name, reachable: r.ok || r.code !== 'unreachable', error });
      trouble = error;
      if (r.ok) {
        let room = MAX_KEPT;
        const kept = [...known.values()].filter(
          (s) => failing.some((e) => e.account === s.account) && (room -= JSON.stringify(s).length) >= 0,
        );
        for (const e of diff(known, [...r.result.sessions.map((s) => sessionOf(name, s)), ...kept])) emit(e);
      }
      if (first && --pending === 0) emit({ event: 'ready' });
      first = false;
    }
  };
  await Promise.all(names.map(compare));
}
