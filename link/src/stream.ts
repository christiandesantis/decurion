/** A connection of iroh as a stream of Node. Each connection carries one stream and ends with it. */

import { Duplex } from 'node:stream';

import type { BiStream, Connection } from '@number0/iroh';

const CHUNK = 64 * 1024; // bytes
const HANG_UP_MS = 5000; // for the other side to close, once it has everything

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref();
  });

/**
 * The binding cannot break off a read or a write that is under way. Closing the connection does, and it also
 * drops what has not arrived yet. So that is how a stream is destroyed.
 */
export class IrohStream extends Duplex {
  readonly #connection: Connection;
  readonly #bi: BiStream;

  constructor(connection: Connection, bi: BiStream) {
    super();
    this.#connection = connection;
    this.#bi = bi;
    connection.closed().then(
      () => this.destroy(),
      () => this.destroy(),
    );
  }

  override _read(): void {
    this.#bi.recv.read(CHUNK).then(
      (chunk) => this.push(chunk.length ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length) : null),
      () => this.destroy(),
    );
  }

  override _write(chunk: Buffer, _: BufferEncoding, done: (error?: Error | null) => void): void {
    this.#bi.send.writeAll(chunk).then(
      () => {
        done();
      },
      () => {
        done(new Error('the other side is gone'));
      },
    );
  }

  /** Whoever gets the last bytes hangs up. If this side did, it could take away what is still on its way. */
  override _final(done: (error?: Error | null) => void): void {
    const over = async () => {
      await this.#bi.send.finish();
      await this.#bi.send.stopped();
      await Promise.race([this.#connection.closed(), wait(HANG_UP_MS)]);
    };
    over().then(
      () => {
        done();
      },
      () => {
        done();
      },
    );
  }

  override _destroy(error: Error | null, done: (error?: Error | null) => void): void {
    this.#connection.close(0n, Buffer.alloc(0));
    done(error);
  }
}
