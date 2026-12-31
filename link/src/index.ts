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
import { createDoor, type Coming } from './door.ts';
import { IrohStream } from './stream.ts';
import { within } from './within.ts';

const ALPN = Buffer.from('agents-link-1');
const CONNECT_MS = 15000; // to reach a machine

const keyOf = (id: EndpointId) => Buffer.from(id.toBytes()).toString('base64url');

const hangUp = (connection: Connection) => {
  connection.close(0n, Buffer.alloc(0));
};

function comingOf(incoming: Incoming): Coming {
  return {
    from: async () => {
      const { addr, endpointId } = await incoming.remoteAddr();
      return { address: addr ?? '', key: endpointId === undefined ? null : keyOf(EndpointId.fromString(endpointId)) };
    },
    isShown: () => incoming.remoteAddrValidated(),
    show: () => incoming.retry(),
    refuse: () => incoming.refuse(),
    ignore: () => incoming.ignore(),
    handshake: async () => {
      const connection = await (await incoming.accept()).connect();
      connection.setMaxConcurrentBiStreams(1n);
      connection.setMaxConcurrentUniStreams(0n);
      return {
        key: keyOf(connection.remoteId()),
        stream: async () => new IrohStream(connection, await connection.acceptBi()),
        hangUp: () => {
          hangUp(connection);
        },
        closed: () => connection.closed(),
      };
    },
  };
}

export const version: RoadPackage['version'] = 1;

export async function openRoad({ secret, relay, isAnybody, isWelcome, isPaired, serve }: RoadOptions): Promise<Road> {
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

  const door = createDoor({ isAnybody, isWelcome, isPaired, serve });

  void (async () => {
    while (!endpoint.isClosed()) {
      const incoming = await endpoint.acceptNext().catch(() => null);
      if (!incoming) return;
      door.come(comingOf(incoming)).catch(() => {}); // a handshake that fails is somebody else's trouble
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
    callers: door.callers,
    drop: door.drop,
    status: () => {
      const relays = endpoint.homeRelayStatus();
      const on = relays.find((r) => r.isConnected);
      const why = relays.map((r) => r.authDeniedReason ?? r.lastError).find((x) => x);
      return { relay: on?.url ?? null, problem: on ? null : (why ?? 'not connected yet') };
    },
    close: () => endpoint.close(),
  };
}
