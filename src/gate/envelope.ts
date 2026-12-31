/**
 * What travels between two machines: one line of JSON, signed by the one that sends it. The signature
 * covers everything beside it, so it does not matter which road a line takes or who carries it. The
 * road has to hide the content; this only proves it.
 */

import crypto from 'node:crypto';

import { isNumber, isText, oneOf, shape, tryJson, textLike, type Guarded } from '../util/unknown.ts';
import { hasSigned, isKey, type OwnKey } from './keys.ts';

// The name of what the two speak. It is no name of the tool and stays when that gets another.
export const PROTOCOL = 'agents-link-1';

const isNonce = textLike(/^[A-Za-z0-9_-]{22}$/);

const isRequest = shape({
  v: oneOf([PROTOCOL]),
  to: isKey,
  from: isKey,
  epoch: isText, // of the gate that is asked; empty when it is not known yet
  at: isNumber, // the time there, in milliseconds
  nonce: isNonce,
  body: isText,
  sig: isText,
});

const isAnswer = shape({
  v: oneOf([PROTOCOL]),
  from: isKey,
  re: isNonce, // the request that it answers
  n: isNumber, // its place among the answers to that, from 0
  body: isText,
  sig: isText,
});

export type SignedRequest = Guarded<typeof isRequest>;
export type SignedAnswer = Guarded<typeof isAnswer>;

/** What is signed: every part with its length in front, so that no two messages look the same. */
function sealed(kind: 'request' | 'answer', parts: readonly (string | number)[]): Buffer {
  const all = [PROTOCOL, kind, ...parts].map(String);
  return Buffer.from(all.map((part) => `${Buffer.byteLength(part)}:${part}`).join(','));
}

const ofRequest = (r: Omit<SignedRequest, 'sig'>) => sealed('request', [r.to, r.from, r.epoch, r.at, r.nonce, r.body]);
const ofAnswer = (a: Omit<SignedAnswer, 'sig'>) => sealed('answer', [a.from, a.re, a.n, a.body]);

/** `body` can be made from the number of the request, for what has to belong to this one alone. */
export function signRequest(
  own: OwnKey,
  to: string,
  epoch: string,
  at: number,
  what: string | ((nonce: string) => string),
): SignedRequest {
  const nonce = crypto.randomBytes(16).toString('base64url');
  const body = typeof what === 'string' ? what : what(nonce);
  const request = { v: PROTOCOL, to, from: own.id, epoch, at, nonce, body };
  return { ...request, sig: own.sign(ofRequest(request)) };
}

export function signAnswer(own: OwnKey, re: string, n: number, body: string): SignedAnswer {
  const answer = { v: PROTOCOL, from: own.id, re, n, body };
  return { ...answer, sig: own.sign(ofAnswer(answer)) };
}

/** A line as a request that its sender has signed; null for anything else. */
export function openRequest(line: string): SignedRequest | null {
  const r = tryJson(line);
  return isRequest(r) && hasSigned(r.from, ofRequest(r), r.sig) ? r : null;
}

/** The body of a line that is the answer number `n` to a request, from that machine; null for anything else. */
export function openAnswer(line: string, from: string, re: string, n: number): string | null {
  const a = tryJson(line);
  if (!isAnswer(a) || a.from !== from || a.re !== re || a.n !== n) return null;
  return hasSigned(a.from, ofAnswer(a), a.sig) ? a.body : null;
}
