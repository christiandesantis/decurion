/**
 * The key of a machine: Ed25519, made once and kept in one file. Its public half names the machine to
 * every other one, whatever road leads there.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { errorCode, fields, parseJson, textLike } from '../util/unknown.ts';

/** A public key as it is written everywhere: 32 bytes in base64url. */
export const isKey = textLike(/^[A-Za-z0-9_-]{43}$/);

export interface OwnKey {
  readonly id: string; // the public half
  readonly sign: (message: Uint8Array) => string;
  readonly secret: () => Uint8Array; // the other half, for a road that proves the same key
}

/** The two halves of a key as one that can sign; null when they do not belong together. */
function ownKey(id: string, secret: string): OwnKey | null {
  try {
    const key = crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', x: id, d: secret }, format: 'jwk' });
    const sign = (message: Uint8Array) => crypto.sign(null, message, key).toString('base64url');
    const probe = Buffer.from('both halves belong together'); // not every version of Node looks
    return hasSigned(id, probe, sign(probe)) ? { id, sign, secret: () => Buffer.from(secret, 'base64url') } : null;
  } catch {
    return null;
  }
}

/** Whether the machine that a public key names has signed exactly this. */
export function hasSigned(id: string, message: Uint8Array, signature: string): boolean {
  try {
    const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: id }, format: 'jwk' });
    return crypto.verify(null, message, key, Buffer.from(signature, 'base64url'));
  } catch {
    return false; // no key at all, whoever wrote it
  }
}

/**
 * The key in a folder, made when there is none.
 * @throws when others may read the file, or when it holds something else
 */
export function loadKey(folder: string): OwnKey {
  const file = path.join(folder, 'key.json');
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(file)) makeKey(file);
  if (process.platform !== 'win32' && fs.statSync(file).mode & 0o077)
    throw new Error(`${file} can be read by others. It is the key of this machine: make a new one by deleting it`);
  const { id, secret } = fields(parseJson(fs.readFileSync(file, 'utf8')));
  const own = isKey(id) && typeof secret === 'string' ? ownKey(id, secret) : null;
  if (!own) throw new Error(`${file} holds no key`);
  return own;
}

/** Two that start at once end up with the same key: the file appears whole, and only if there is none. */
function makeKey(file: string): void {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pair = { id: publicKey.export({ format: 'jwk' }).x, secret: privateKey.export({ format: 'jwk' }).d };
  const mine = `${file}.${process.pid}`;
  fs.writeFileSync(mine, `${JSON.stringify(pair)}\n`, { flag: 'wx', mode: 0o600 });
  try {
    fs.linkSync(mine, file);
  } catch (e) {
    if (errorCode(e) !== 'EEXIST') throw e;
  } finally {
    fs.unlinkSync(mine);
  }
}
