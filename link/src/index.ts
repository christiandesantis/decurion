/**
 * The road by key. A machine is found by its public key, through a relay at first and directly as soon as
 * that works. iroh encrypts from end to end and proves the key of each side.
 */

import {
  Endpoint,
  EndpointAddr,
  EndpointId,
  presetMinimal,
  presetN0,
  RelayMode,
  type Connection,
  type Incoming,
} from '@number0/iroh';

import type { Road, RoadOptions, RoadPackage } from '../../src/road/road.ts';
import { IrohStream } from './stream.ts';

const ALPN = Buffer.from('agents-link-1');
const CONNECT_MS = 15000; // to reach a machine
const HANDSHAKE_MS = 10000; // for one that comes, and as long again to open its stream
const MAX_COMING = 64; // that have not opened a stream yet
const MAX_COMING_EACH = 4; // from one address
const MANY_COMING = 16; // from here on an address first has to show that it is its own

const keyOf = (id: EndpointId) => Buffer.from(id.toBytes()).toString('base64url');

/** Give up after a while. What comes later is thrown away by `late`. */
async function within<T>(ms: number, what: Promise<T>, why: string, late: (value: T) => void = () => {}): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let isLate = false;
  what.then(
    (value) => {
      if (isLate) late(value);
    },
    () => {},
  );
  try {
    return await Promise.race([
      what,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          isLate = true;
          reject(new Error(why));
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const hangUp = (connection: Connection) => {
  connection.close(0n, Buffer.alloc(0));
};

export const version: RoadPackage['version'] = 1;

export async function openRoad({ secret, relay, isAnybody, isWelcome, serve }: RoadOptions): Promise<Road> {
  const builder = Endpoint.builder();
  // With a relay of its own a machine is found by that alone, so nothing is published and nobody is asked.
  if (relay === null) presetN0(builder);
  else {
    presetMinimal(builder);
    builder.relayMode(RelayMode.customFromUrls([relay]));
  }
  builder.secretKey(secret);
  builder.alpns([ALPN]);
  const endpoint = await builder.bind();

  const callers = new Map<Connection, string>(); // by connection, the key at its other end
  const coming = new Map<Incoming, string>(); // that have not opened a stream yet, and from where

  /** The handshake of somebody who comes, and then the one stream that it may open. */
  async function letIn(incoming: Incoming, address: string): Promise<void> {
    const handshake = incoming.accept().then((accepting) => accepting.connect());
    const connection = await within(HANDSHAKE_MS, handshake, 'too slow', hangUp);
    const key = keyOf(connection.remoteId());
    connection.setMaxConcurrentBiStreams(1n);
    connection.setMaxConcurrentUniStreams(0n);
    if (!isWelcome(key)) {
      hangUp(connection);
      return;
    }
    callers.set(connection, key);
    const forget = () => callers.delete(connection);
    connection.closed().then(forget, forget);
    try {
      const bi = await within(HANDSHAKE_MS, connection.acceptBi(), 'too slow');
      serve(new IrohStream(connection, bi), { address, key });
    } catch {
      hangUp(connection);
    }
  }

  async function letThrough(incoming: Incoming): Promise<void> {
    const { addr, endpointId } = await incoming.remoteAddr();
    // A relay says whose key it is, so whoever is not welcome needs no handshake to be refused.
    const said = endpointId === undefined ? null : keyOf(EndpointId.fromString(endpointId));
    const address = said ?? (addr ?? '').replace(/:\d+$/, '');
    const same = [...coming.values()].filter((a) => a === address).length;
    const isFull = same >= MAX_COMING_EACH || coming.size >= MAX_COMING;
    if (!isAnybody() || isFull || (said !== null && !isWelcome(said))) {
      await incoming.refuse();
      return;
    }
    if (said === null && coming.size >= MANY_COMING && !(await incoming.remoteAddrValidated())) {
      await incoming.retry();
      return;
    }
    coming.set(incoming, address);
    try {
      await letIn(incoming, address);
    } finally {
      coming.delete(incoming);
    }
  }

  void (async () => {
    while (!endpoint.isClosed()) {
      const incoming = await endpoint.acceptNext().catch(() => null);
      if (!incoming) return;
      letThrough(incoming).catch(() => {}); // a handshake that fails is somebody else's trouble
    }
  })();

  return {
    connect: async (to) => {
      const id = EndpointId.fromBytes(Buffer.from(to.key, 'base64url'));
      const reaching = endpoint.connect(new EndpointAddr(id, to.relay), ALPN);
      const connection = await within(CONNECT_MS, reaching, `it cannot be reached; it may be asleep or off`, hangUp);
      try {
        return new IrohStream(connection, await connection.openBi());
      } catch (e) {
        hangUp(connection);
        throw e;
      }
    },
    callers: () => [...new Set(callers.values())],
    drop: (key) => {
      for (const [connection, its] of callers) if (its === key) hangUp(connection);
    },
    status: () => {
      const relays = endpoint.homeRelayStatus();
      const on = relays.find((r) => r.isConnected);
      const why = relays.map((r) => r.authDeniedReason ?? r.lastError).find((x) => x);
      return { relay: on?.url ?? null, problem: on ? null : (why ?? 'not connected yet') };
    },
    close: () => endpoint.close(),
  };
}
