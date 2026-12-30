/**
 * The gate: everything that another machine asks of this one goes through `serve`, whatever road it came
 * by. It proves who asks, looks up what that machine may do, and hands the call to the worker, which
 * can run as another user. It knows nothing of sessions and changes nothing here but its own folder.
 *
 * In this order, and each step only after the one before:
 *   1. one line, short and in time, signed by the key it names, and meant for this machine;
 *   2. that key is on the list of peers;
 *   3. it was made now, for this run of the gate, and is seen for the first time;
 *   4. both sides speak a common version;
 *   5. the peer has the right that the call needs. A call that is not known here has none.
 * Whoever fails the first gets no answer at all. Every other answer is signed.
 */

import crypto from 'node:crypto';
import type { Duplex } from 'node:stream';

import { errorText, text } from '../util/unknown.ts';
import { callIn, outdated, rightFor, type Call } from './calls.ts';
import { openRequest, signAnswer, type SignedRequest } from './envelope.ts';
import { loadKey } from './keys.ts';
import { firstLine, writeLine } from './lines.ts';
import { openLog } from './log.ts';
import { noteSeen, peerWith, type Peer } from './peers.ts';
import { askWorker } from './worker.ts';

const MAX_REQUEST = 256 * 1024; // bytes
const REQUEST_MS = 10000; // to send it
const STUCK_MS = 30000; // to take an answer
const WINDOW_MS = 60000; // how far the time of a request may be from the time here
const ALIVE_MS = 5000; // between two signs of life while a call takes time
const MAX_WAITING = 64; // streams that have not shown a signed line yet
const MAX_OPEN_EACH = 8; // of one peer
const MAX_RECENT_EACH = 1200; // calls of one peer within two windows

export interface Gate {
  id: string; // the public key of this machine
  serve: (stream: Duplex) => Promise<void>;
}

type Say = (body: string) => Promise<void>;

/** A call that may be made. */
interface Admitted {
  peer: Peer;
  call: Call;
}

/** One that may not: why, in a word for the log, and what the other side is told. */
interface Refused {
  peer: Peer | null;
  op: string;
  no: string;
  body: string;
}

function refusal(error: string, code = 'refused'): string {
  return JSON.stringify({ ok: false, error, code });
}

export function createGate({
  folder,
  worker,
  now = Date.now,
}: {
  folder: string; // the gate's own: key, peers, log
  worker: string; // the worker's
  now?: () => number;
}): Gate {
  const own = loadKey(folder);
  const log = openLog(folder, now);
  const epoch = crypto.randomBytes(12).toString('base64url'); // a request made for an earlier run is worth nothing
  const recent = new Map<string, Map<string, number>>(); // by peer, the requests seen and when
  const open = new Map<string, number>(); // by peer, the calls under way
  let waiting = 0;

  /** Whether a request is new, and noted from now on. */
  function isFirst({ from, nonce }: SignedRequest): boolean {
    const seen = new Map([...(recent.get(from) ?? [])].filter(([, at]) => now() - at < 2 * WINDOW_MS));
    const first = !seen.has(nonce) && seen.size < MAX_RECENT_EACH;
    if (first) seen.set(nonce, now());
    recent.set(from, seen);
    return first;
  }

  function judge(request: SignedRequest): Admitted | Refused {
    const peer = peerWith(folder, request.from, now());
    const no = (outcome: string, body: string, op = ''): Refused => ({ peer, op, no: outcome, body });
    if (!peer)
      return no('not paired', refusal('that machine does not know this one, or not any more; pair them again'));
    if (request.epoch !== epoch || Math.abs(now() - request.at) > WINDOW_MS)
      return no('again', JSON.stringify({ ok: false, again: { epoch, now: now() } }));
    if (!isFirst(request)) return no('seen before', refusal('that call was made before, or there were too many'));
    const call = callIn(request.body);
    if (!call) return no('unreadable', refusal('that machine cannot read the call'));
    const old = outdated(call);
    if (old)
      return no('version', refusal(`update Decurion on ${old === 'there' ? 'this machine' : 'that machine'}`), call.op);
    const right = rightFor(call.op, call.ask);
    if (!right) return no('unknown', refusal('that machine does not know this call; update Decurion there'), call.op);
    if (!peer.rights.includes(right))
      return no('no right', refusal(`that machine does not allow this one to ${right}`), call.op);
    if ((open.get(peer.key) ?? 0) >= MAX_OPEN_EACH) return no('busy', refusal('too many calls at once'), call.op);
    return { peer, call };
  }

  /** Pass on what the worker says for as long as the peer may do what it might when it asked. Gives how it ended. */
  async function relay({ peer, call }: Admitted, stream: Duplex, say: Say): Promise<string> {
    const over = new AbortController();
    stream.once('close', () => {
      over.abort();
    });
    // Any change ends it, since the worker goes by what it was told at the start.
    const may = (p: Peer | null) => JSON.stringify(p && [p.rights, p.accounts]);
    const allowed = () => may(peerWith(folder, peer.key, now())) === may(peer);
    let outcome = 'done';
    let told = false; // whoever has an answer may hang up
    const end = (why: string) => {
      outcome = why;
      over.abort();
    };
    const alive = setInterval(() => {
      if (allowed())
        say('{"alive":true}').catch(() => {
          end('gone');
        });
      else end('changed');
    }, ALIVE_MS);
    try {
      const { name, rights, accounts } = peer;
      for await (const line of askWorker(worker, { ...call, peer: { name, rights, accounts } }, over.signal)) {
        if (!allowed()) end('changed');
        if (over.signal.aborted) break;
        await say(line);
        told = true;
      }
    } catch (e) {
      if (!over.signal.aborted) {
        outcome = `failed: ${errorText(e)}`;
        await say(refusal('Decurion does not answer behind the gate of that machine', 'unreachable'));
      }
    } finally {
      clearInterval(alive);
    }
    if (outcome === 'changed') await say(refusal('that machine has changed what this one may ask for'));
    return outcome === 'done' && !told ? 'gone' : outcome;
  }

  async function answer(request: SignedRequest, stream: Duplex): Promise<void> {
    const began = now();
    let n = 0;
    const say: Say = (body) => writeLine(stream, JSON.stringify(signAnswer(own, request.nonce, n++, body)), STUCK_MS);
    const verdict = judge(request);
    const { peer } = verdict;
    if (!peer) log.stranger(request.from);
    if ('no' in verdict) {
      if (peer && verdict.no !== 'again')
        log.call({ peer: peer.name, key: peer.key, op: verdict.op, about: null, outcome: verdict.no, ms: 0 });
      await say(verdict.body);
      return;
    }
    noteSeen(folder, verdict.peer.key, now());
    open.set(request.from, (open.get(request.from) ?? 0) + 1);
    let outcome = 'gone';
    try {
      outcome = await relay(verdict, stream, say);
    } finally {
      open.set(request.from, (open.get(request.from) ?? 1) - 1);
      const { name, key } = verdict.peer;
      const { op, ask } = verdict.call;
      log.call({ peer: name, key, op, about: text(ask.query), outcome, ms: now() - began });
    }
  }

  async function serve(stream: Duplex): Promise<void> {
    stream.on('error', () => {}); // it closes too, which is what counts
    if (waiting >= MAX_WAITING) {
      stream.destroy();
      return;
    }
    waiting += 1;
    const line = await firstLine(stream, MAX_REQUEST, REQUEST_MS);
    waiting -= 1;
    const request = line === null ? null : openRequest(line);
    if (request?.to !== own.id) {
      stream.destroy();
      return;
    }
    try {
      await answer(request, stream);
      stream.end();
    } catch {
      stream.destroy();
    }
  }

  return { id: own.id, serve };
}
