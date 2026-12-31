/** Who comes to this machine: its handshake, and then the one stream that it may open. */

import type { Duplex } from 'node:stream';

import type { RoadOptions } from '../../src/road/road.ts';
import { createPlaces, networkOf, type Place } from './places.ts';
import { within } from './within.ts';

const WAIT_MS = 10000; // for the handshake, and as long again for the stream
const MANY_STRANGERS = 16; // from here on an address first has to show that it is its own
const MANY_KNOWN = 4; // the same for the network of a paired machine

/** Somebody who comes, before the handshake. */
export interface Coming {
  /** The address, and the key where a relay says it. */
  from: () => Promise<{ address: string; key: string | null }>;
  /** Whether it was shown that the address is its own. */
  isShown: () => Promise<boolean>;
  /** Have it show that. It comes again then. */
  show: () => Promise<void>;
  refuse: () => Promise<void>;
  /** Say nothing. */
  ignore: () => Promise<void>;
  handshake: () => Promise<Caller>;
}

/** One whose key is proven. */
export interface Caller {
  key: string;
  stream: () => Promise<Duplex>;
  hangUp: () => void;
  closed: () => Promise<unknown>;
}

export interface Door {
  come: (coming: Coming) => Promise<void>;
  callers: () => string[];
  drop: (key: string) => void;
}

export function createDoor({
  isAnybody,
  isWelcome,
  isPaired,
  serve,
  wait = WAIT_MS,
}: Pick<RoadOptions, 'isAnybody' | 'isWelcome' | 'isPaired' | 'serve'> & { wait?: number }): Door {
  const callers = new Set<Caller>();
  const places = createPlaces();
  const lastAt = new Map<string, string>(); // by the key of a paired machine, the network it last came from

  const isKnownNetwork = (network: string) => [...lastAt].some(([key, at]) => at === network && isPaired(key));

  function noteNetwork(key: string, network: string): void {
    for (const other of lastAt.keys()) if (!isPaired(other)) lastAt.delete(other);
    lastAt.set(key, network);
  }

  async function letIn(coming: Coming, who: string, isKey: boolean, take: (giveWay: () => void) => Place | null) {
    let caller: Caller | null = null;
    const giveWay = () => caller?.hangUp();
    let place = take(giveWay);
    if (!place) {
      // Without an answer it tries again, and perhaps on a way that shows its key.
      await coming.ignore();
      return;
    }
    try {
      const handshake = coming.handshake();
      try {
        caller = await within(wait, handshake, 'too slow', (late) => {
          late.hangUp();
        });
      } catch {
        // It cannot be broken off, so it counts until it ends by itself.
        place.rest();
        await handshake.catch(() => {});
        return;
      }
      const { key } = caller;
      if (place.isLost() || !isWelcome(key)) {
        caller.hangUp();
        return;
      }
      if (isPaired(key)) {
        if (!isKey) noteNetwork(key, who);
        place.leave();
        place = places.take(key, true, giveWay);
        if (!place) {
          caller.hangUp();
          return;
        }
      }
      await openStream(caller, isKey ? key : who, place);
    } finally {
      place?.leave();
    }
  }

  async function openStream(caller: Caller, address: string, place: Place): Promise<void> {
    callers.add(caller);
    const forget = () => callers.delete(caller);
    caller.closed().then(forget, forget);
    try {
      const stream = await within(wait, caller.stream(), 'too slow');
      if (place.isLost()) caller.hangUp();
      else serve(stream, { address, key: caller.key });
    } catch {
      caller.hangUp();
    }
  }

  return {
    come: async (coming) => {
      const { address, key } = await coming.from();
      const isShown = key !== null || (await coming.isShown());
      // A relay says whose key it is, so whoever is not welcome needs no handshake to be refused.
      if (!isAnybody() || (key !== null && !isWelcome(key))) {
        await coming.refuse();
        return;
      }
      const who = key ?? networkOf(address);
      const isKnown = key === null ? isKnownNetwork(who) : isPaired(key);
      if (!isShown && (places.strangers() >= MANY_STRANGERS || places.known(who) >= MANY_KNOWN)) {
        await coming.show();
        return;
      }
      // Somebody else in the network of a paired machine may hold its places. The rest is open to it as to anybody.
      await letIn(
        coming,
        who,
        key !== null,
        (giveWay) => (isKnown ? places.take(who, true, giveWay) : null) ?? places.take(who, false, giveWay),
      );
    },
    callers: () => [...new Set([...callers].map((c) => c.key))],
    drop: (key) => {
      for (const caller of callers) if (caller.key === key) caller.hangUp();
    },
  };
}
