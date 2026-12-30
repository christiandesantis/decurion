/**
 * Long answers in short lines. A relay may carry no more than some ten thousand bytes a second, so what is
 * long is made smaller and cut up. Each piece is a line of its own: signed, and sent only if the peer may
 * still have it, and each shows the other side that something comes.
 */

import zlib from 'node:zlib';

import { isNumber, isText, shape } from '../util/unknown.ts';

const SHORT = 4096; // bytes that are sent as they are
const PIECE = 12 * 1024; // bytes, before they are written as text
const COMPRESSED_MAX = 1.01; // of what it was, at worst

export const MAX_PIECE_LINE = 64 * 1024; // of a line of the link, with its signature

const isPiece = shape({ piece: isText, left: isNumber });

/** The bodies to send for one: itself when it is short, else its pieces, each with how many follow. */
export function piecesOf(body: string): string[] {
  if (Buffer.byteLength(body) <= SHORT) return [body];
  const all = zlib.deflateRawSync(body);
  const count = Math.ceil(all.length / PIECE);
  return Array.from({ length: count }, (_, i) =>
    JSON.stringify({ piece: all.toString('base64', i * PIECE, (i + 1) * PIECE), left: count - 1 - i }),
  );
}

/**
 * Puts the pieces of an answer together again. Give it each body in turn: it gives the whole one, or null
 * while pieces are missing.
 * @throws when they do not belong together, or hold more than `max` bytes
 */
export function createJoiner(max: number): (said: unknown, body: string) => string | null {
  let parts: Buffer[] = [];
  let size = 0;
  let left: number | null = null;
  return (said, body) => {
    if (!isPiece(said)) {
      if (left !== null) throw new Error('an answer broke off');
      return body;
    }
    if (left !== null ? said.left !== left - 1 : said.left < 0) throw new Error('a piece of an answer is missing');
    const part = Buffer.from(said.piece, 'base64');
    size += part.length;
    if (size > max * COMPRESSED_MAX) throw new Error(`an answer of more than ${max} bytes`);
    parts.push(part);
    left = said.left;
    if (left > 0) return null;
    const whole = zlib.inflateRawSync(Buffer.concat(parts), { maxOutputLength: max }).toString('utf8');
    parts = [];
    size = 0;
    left = null;
    return whole;
  };
}
