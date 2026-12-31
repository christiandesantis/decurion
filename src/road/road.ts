/**
 * What the server of the link asks of a road: carry bytes both ways between two machines, hide them from
 * everybody else, and say whose key is at the other end. The road by key is in a package of its own
 * (link/), because it needs code that is not ours. Only types are here, so that package can use them.
 */

import type { Duplex } from 'node:stream';

import type { From } from '../gate/gate.ts';

/** The number of this interface. A package for another one is not used. */
export type RoadVersion = 1;

export interface RoadOptions {
  id: string; // the public key of this machine
  secret: Uint8Array; // the other half, 32 bytes
  relay: string | null; // the relay to use; null for the usual ones
  /** Whether anybody can get an answer now. While not, nobody is even let through the handshake. */
  isAnybody: () => boolean;
  /** Whether a machine whose key is proven may go on. */
  isWelcome: (key: string) => boolean;
  /** Whether it is on the list. Such a one has places that nobody else can take. */
  isPaired: (key: string) => boolean;
  serve: (stream: Duplex, from: From) => void;
}

/** Where a machine is: its key, and its relay when it does not use the usual ones. */
export interface Place {
  key: string;
  relay: string | null;
}

export interface RoadStatus {
  relay: string | null; // the one in use now, null while there is none
  problem: string | null; // why there is none
}

export interface Road {
  /** A new way to a machine. Destroying it ends it at once, with whatever is still on it. */
  connect: (to: Place) => Promise<Duplex>;
  /** The machines that are connected to this one. */
  callers: () => string[];
  /** End every stream that a machine has opened here. */
  drop: (key: string) => void;
  status: () => RoadStatus;
  close: () => Promise<void>;
}

/** What the package gives. */
export interface RoadPackage {
  version: RoadVersion;
  openRoad: (options: RoadOptions) => Promise<Road>;
}
