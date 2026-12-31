/**
 * The number that two machines show while they are paired. This is the Numeric Comparison of Bluetooth's
 * Secure Simple Pairing (Core Specification 5.4, Vol 2, Part H, 7.2.1), with its functions f1 and g for keys
 * of 256 bits (7.7.1 and 7.7.2). The keys are the two machines' own, which each has shown to hold by its
 * signature.
 *
 *   B, which invites     sends a commitment to both keys and its random number
 *   A, which was invited sends its random number
 *   B                    shows its own, and A compares it with the commitment
 *   both                 make six digits of both keys and both numbers
 *
 * So whoever wants another machine to show the same digits has to be bound to its key and its number before it
 * learns the last one, and cannot search for a key that fits.
 */

import crypto from 'node:crypto';

const RANDOM = 16; // bytes

/** The commitment of B to `random`, which is its own number. */
export function commitment(keyB: Buffer, keyA: Buffer, random: Buffer): Buffer {
  return crypto
    .createHmac('sha256', random)
    .update(Buffer.concat([keyB, keyA, Buffer.of(0)]))
    .digest()
    .subarray(0, 16);
}

/** The six digits, as `418 203`. */
export function digits(keyA: Buffer, keyB: Buffer, randomA: Buffer, randomB: Buffer): string {
  const hash = crypto
    .createHash('sha256')
    .update(Buffer.concat([keyA, keyB, randomA, randomB]))
    .digest();
  const six = String(hash.readUInt32BE(28) % 1e6).padStart(6, '0');
  return `${six.slice(0, 3)} ${six.slice(3)}`;
}

export function newRandom(): Buffer {
  return crypto.randomBytes(RANDOM);
}

/** A random number or a commitment as it arrived; null for anything of another length. */
export function sixteen(text: string): Buffer | null {
  const bytes = Buffer.from(text, 'base64url');
  return bytes.length === RANDOM && bytes.toString('base64url') === text ? bytes : null;
}
