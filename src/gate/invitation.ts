/**
 * The text that one machine makes and a person pastes on the other. It holds all that is needed to come here
 * once: the key of this machine, the relay when it is not the usual one, and a code.
 *
 *   agents-pair-1.<key>.<code>[.<relay>].<check sum>
 *
 * The key says who has to answer, so nobody in between can. The check sum only finds a text that was not copied
 * whole.
 */

import crypto from 'node:crypto';

import { isKey } from './keys.ts';

const KIND = 'agents-pair-';
const VERSION = '1';
const SIGNS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32, without those that look like another
const CODE = /^[A-HJ-NP-Z2-9]{12}$/;

export interface Invited {
  key: string;
  code: string;
  relay: string | null; // null for the usual one
}

/** 12 signs, 60 bits. */
export function newCode(): string {
  return Array.from(crypto.randomBytes(12), (byte) => SIGNS[byte % SIGNS.length]).join('');
}

function sumOf(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 8);
}

export function invitationText({ key, code, relay }: Invited): string {
  const parts = [`${KIND}${VERSION}`, key, code, ...(relay === null ? [] : [Buffer.from(relay).toString('base64url')])];
  const text = parts.join('.');
  return `${text}.${sumOf(text)}`;
}

/**
 * What a pasted text says. A terminal may have broken it over several lines.
 * @throws when it is something else, not whole, or of another version
 */
export function readInvitation(pasted: string): Invited {
  const text = pasted.replace(/\s+/g, '');
  const [, version, rest] = /^agents-pair-(\d+)(\..*)?$/.exec(text) ?? [];
  if (version === undefined) throw new Error(`that is no text of agents pair; it starts with ${KIND}${VERSION}`);
  if (version !== VERSION)
    throw new Error(
      `the other machine has ${Number(version) > Number(VERSION) ? 'a later' : 'an earlier'} version; update agents on ${Number(version) > Number(VERSION) ? 'this one' : 'that one'}`,
    );
  const end = text.lastIndexOf('.');
  const [key, code, relay, ...more] = (rest ?? '').slice(1, end - text.length).split('.');
  if (end < 0 || sumOf(text.slice(0, end)) !== text.slice(end + 1))
    throw new Error('that is only a part of the text, or it was changed on the way; copy all of it again');
  if (!isKey(key) || code === undefined || !CODE.test(code) || more.length)
    throw new Error('that text holds no key and code; make a new one');
  return { key, code, relay: relay === undefined ? null : Buffer.from(relay, 'base64url').toString('utf8') };
}

/** That somebody holds the code, for this one request. The code itself does not travel. */
export function proofOf(code: string, { to, from, nonce }: { to: string; from: string; nonce: string }): string {
  return crypto.createHmac('sha256', code).update(`agents-pair-1 ${to} ${from} ${nonce}`).digest('base64url');
}

export function isProof(proof: string, code: string, of: { to: string; from: string; nonce: string }): boolean {
  const [a, b] = [Buffer.from(proof), Buffer.from(proofOf(code, of))];
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
