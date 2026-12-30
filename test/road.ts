/** A pretended road between two machines, as bad as a test wants it: slow, far, silent, or cut off. */

import { Duplex } from 'node:stream';

export interface Road {
  open: () => Promise<Duplex>;
  bytes: () => number; // that have arrived at the one who asked
  /** From now on nothing arrives any more, and nobody is told. */
  freeze: () => void;
  /** Every stream breaks off. */
  cut: () => void;
}

/** One end: what is written to it arrives at `other` late, in order, and no faster than the road carries. */
class End extends Duplex {
  other: End | null = null;
  arrived = 0;
  readonly #road: { delay: number; perSecond: number; frozen: boolean };

  constructor(road: { delay: number; perSecond: number; frozen: boolean }) {
    super();
    this.#road = road;
  }

  override _read(): void {}

  override _write(chunk: Buffer, _: BufferEncoding, done: (error?: Error | null) => void): void {
    const { delay, perSecond } = this.#road;
    setTimeout(
      () => {
        this.#later(delay, (other) => {
          other.arrived += chunk.length;
          other.push(chunk);
        });
        done();
      },
      (chunk.length / perSecond) * 1000,
    );
  }

  override _final(done: (error?: Error | null) => void): void {
    this.#later(this.#road.delay, (other) => other.push(null));
    done();
  }

  override _destroy(error: Error | null, done: (error?: Error | null) => void): void {
    this.#later(this.#road.delay, (other) => other.destroy());
    done(error);
  }

  #later(ms: number, act: (other: End) => void): void {
    setTimeout(() => {
      if (this.other && !this.other.destroyed && !this.#road.frozen) act(this.other);
    }, ms);
  }
}

export function pretendRoad(
  serve: (stream: Duplex) => unknown,
  { delay = 5, perSecond = 1e9 }: { delay?: number; perSecond?: number } = {},
): Road {
  const road = { delay, perSecond, frozen: false };
  const ends: End[] = [];
  return {
    open: async () => {
      const [near, far] = [new End(road), new End(road)];
      [near.other, far.other] = [far, near];
      ends.push(near, far);
      serve(far);
      return near;
    },
    bytes: () => ends.filter((_, i) => i % 2 === 0).reduce((n, e) => n + e.arrived, 0),
    freeze: () => {
      road.frozen = true;
    },
    cut: () => {
      for (const e of ends) e.destroy(new Error('the road is gone'));
    },
  };
}
