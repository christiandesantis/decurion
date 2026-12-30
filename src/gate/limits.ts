/**
 * What stands in front of the gate: whoever has not shown a signed line yet costs a place, and whoever shows
 * a wrong one costs a signature to look at. Neither may keep a machine out that is paired.
 */

import type { Duplex } from 'node:stream';

const MAX_WAITING = 64; // streams that have not shown a line yet
const MAX_WAITING_EACH = 8; // of one address
const MAX_WRONG_EACH = 30; // lines that led to nothing, of one address in a minute
const MINUTE_MS = 60000;
const MAX_ADDRESSES = 4096; // that are remembered

export interface Limits {
  /** A place for a stream from an address; null when that address has shown too much that was wrong. */
  enter: (stream: Duplex, from: string) => { leave: () => void } | null;
  /** A line from there was no request, or one of a machine that is not paired. */
  wrong: (from: string) => void;
}

/**
 * When all places are taken, the stream that has waited longest makes room: a machine that calls sends its
 * line at once, and only somebody who wants to hold a place waits.
 */
export function createLimits(now: () => number): Limits {
  const waiting = new Map<object, { stream: Duplex; from: string }>(); // the oldest first
  const wrongs = new Map<string, { since: number; count: number }>(); // the oldest first

  const wrongOf = (from: string) => {
    const seen = wrongs.get(from);
    return seen && now() - seen.since < MINUTE_MS ? seen : { since: now(), count: 0 };
  };

  return {
    enter: (stream, from) => {
      if (wrongOf(from).count >= MAX_WRONG_EACH) return null;
      const same = [...waiting].filter(([, w]) => w.from === from);
      const [longest] = same.length >= MAX_WAITING_EACH ? same : waiting.size >= MAX_WAITING ? waiting : [];
      if (longest) {
        waiting.delete(longest[0]);
        longest[1].stream.destroy();
      }
      const place = {};
      waiting.set(place, { stream, from });
      return { leave: () => void waiting.delete(place) };
    },
    wrong: (from) => {
      const { since, count } = wrongOf(from);
      wrongs.delete(from);
      wrongs.set(from, { since, count: count + 1 });
      const [oldest] = wrongs.keys();
      if (wrongs.size > MAX_ADDRESSES && oldest !== undefined) wrongs.delete(oldest);
    },
  };
}
