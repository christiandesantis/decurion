/** Lines over any road that carries bytes both ways. */

import { once } from 'node:events';
import type { Duplex, Readable } from 'node:stream';

const NEWLINE = 0x0a;

export const MAX_REQUEST = 256 * 1024; // bytes of the line that asks for something

/**
 * The lines that arrive, each without its end. A last one that is cut off is none.
 * @throws when one is longer than `max` bytes, so that nobody can fill the memory here
 */
export async function* linesOf(stream: Readable, max: number): AsyncGenerator<string, void> {
  let parts: Buffer[] = [];
  let size = 0;
  const add = (part: Buffer) => {
    size += part.length;
    if (size > max) throw new Error(`a line of more than ${max} bytes`);
    parts.push(part);
  };
  const chunks: AsyncIterable<Buffer> = stream.iterator({ destroyOnReturn: false });
  for await (const chunk of chunks) {
    let from = 0;
    for (let end = chunk.indexOf(NEWLINE); end >= 0; end = chunk.indexOf(NEWLINE, from)) {
      add(chunk.subarray(from, end));
      yield Buffer.concat(parts).toString('utf8');
      parts = [];
      size = 0;
      from = end + 1;
    }
    add(chunk.subarray(from));
  }
}

/** The first line, or null when none arrives in time. What comes after it stays unread. */
export async function firstLine(stream: Duplex, max: number, ms: number): Promise<string | null> {
  const late = setTimeout(() => stream.destroy(), ms);
  const lines = linesOf(stream, max);
  try {
    const { value } = await lines.next();
    return value ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(late);
    await lines.return(); // lets go of the stream, for whoever reads on
  }
}

/** Write one line; resolves once there is room for the next, and gives up on a reader that takes nothing for so long. */
export async function writeLine(stream: Duplex, line: string, ms: number): Promise<void> {
  if (stream.destroyed || stream.writableEnded) throw new Error('the other side is gone');
  if (stream.write(`${line}\n`)) return;
  const stuck = setTimeout(() => stream.destroy(new Error('the other side takes nothing')), ms);
  const over = new AbortController(); // takes both listeners off again
  try {
    await Promise.race([once(stream, 'drain', over), once(stream, 'close', over)]);
  } finally {
    over.abort();
    clearTimeout(stuck);
  }
}
