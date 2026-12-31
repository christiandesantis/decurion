/**
 * The places of those who come and have not opened a stream yet. A paired machine has places of its own, so
 * nobody else can take them. All others share a number of places.
 */

import net from 'node:net';

const MAX_STRANGERS = 64; // that are waited for at the same time
const MAX_EACH = 4; // of one stranger, also of those that are not waited for any more
const MAX_KEPT = 256; // of all strangers, with those that are not waited for any more
const MAX_KNOWN_EACH = 8; // of one paired machine

export interface Place {
  /** Whether it was given to somebody else, or its time was up. */
  isLost: () => boolean;
  /** Nobody waits for it any more, but the road still holds something of it. */
  rest: () => void;
  /** Nothing is left of it. */
  leave: () => void;
}

interface Held {
  who: string;
  isKnown: boolean;
  isLost: boolean;
  giveWay: () => void;
}

export interface Places {
  /**
   * A place for `who`, which is a key or a network. When strangers have taken all of theirs, one of them loses
   * its place, and `giveWay` tells it: the oldest of those who hold the most. Null when `who` has too many.
   */
  take: (who: string, isKnown: boolean, giveWay: () => void) => Place | null;
  /** How many strangers are waited for. */
  strangers: () => number;
  /** How many places a paired machine, or the network of one, holds. */
  known: (who: string) => number;
}

export function createPlaces(): Places {
  const held = new Set<Held>(); // the oldest first
  const waiting = () => [...held].filter((h) => !h.isKnown && !h.isLost);
  const known = (who: string) => [...held].filter((h) => h.isKnown && h.who === who).length;

  function oldestOfMost(all: readonly Held[]): Held | undefined {
    const counts = new Map<string, number>();
    for (const { who } of all) counts.set(who, (counts.get(who) ?? 0) + 1);
    const most = Math.max(...counts.values());
    return all.find((h) => counts.get(h.who) === most);
  }

  function isRoomForStranger(who: string): boolean {
    const strangers = [...held].filter((h) => !h.isKnown);
    return strangers.length < MAX_KEPT && strangers.filter((h) => h.who === who).length < MAX_EACH;
  }

  return {
    strangers: () => waiting().length,
    known,
    take: (who, isKnown, giveWay) => {
      if (isKnown ? known(who) >= MAX_KNOWN_EACH : !isRoomForStranger(who)) return null;
      const all = waiting();
      const loser = !isKnown && all.length >= MAX_STRANGERS ? oldestOfMost(all) : undefined;
      if (loser) {
        loser.isLost = true;
        loser.giveWay();
      }
      const mine: Held = { who, isKnown, isLost: false, giveWay };
      held.add(mine);
      return {
        isLost: () => mine.isLost,
        rest: () => {
          mine.isLost = true;
        },
        leave: () => void held.delete(mine),
      };
    },
  };
}

/**
 * The network that an address with its port belongs to, as one side of a limit: an IPv4 address, or the first
 * half of an IPv6 address, because whoever has one of those has all that begin with it.
 */
export function networkOf(address: string): string {
  const host = address
    .replace(/:\d+$/, '')
    .replace(/^\[|\]$/g, '')
    .replace(/%.*$/, '');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(host)?.[1];
  if (mapped !== undefined) return mapped;
  if (!net.isIPv6(host)) return host;
  const [head = '', tail] = host.replace(/\d+\.\d+\.\d+\.\d+$/, '0:0').split('::');
  const groups = (part: string | undefined) => (part ? part.split(':') : []);
  const missing = tail === undefined ? 0 : 8 - groups(head).length - groups(tail).length;
  const all = [...groups(head), ...Array.from({ length: missing }, () => '0'), ...groups(tail)];
  const half = all.slice(0, 4).map((g) => parseInt(g, 16).toString(16));
  return `${half.join(':')}::/64`;
}
