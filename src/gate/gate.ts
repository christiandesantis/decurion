/**
 * The gate: everything that another machine asks of this one goes through `serve`, whatever road it came
 * by. It proves who asks, looks up what that machine may do, and hands the call to the worker, which
 * can run as another user. It knows nothing of sessions and changes nothing here but its own folder.
 *
 * While there is no peer, nobody gets as much as an answer. Else in this order, and each step only after the
 * one before:
 *   1. one line, short and in time, signed by the key it names, and meant for this machine;
 *   2. that key is on the list of peers;
 *   3. it was made now, for this run of the gate, and is seen for the first time;
 *   4. both sides speak a common version;
 *   5. the peer has the right that the call needs. A call that is not known here has none.
 * A machine that wants to be let in goes another way after the third: see pairing.ts.
 * Whoever fails the first gets no answer at all. Every other answer is signed.
 */

import crypto from 'node:crypto';
import type { Duplex } from 'node:stream';

import { errorText, text } from '../util/unknown.ts';
import { callIn, LEAVE, MAY, outdated, PAIR, refusal, rightFor, timeFor, type Call } from './calls.ts';
import { openRequest, signAnswer, type SignedRequest } from './envelope.ts';
import { loadKey } from './keys.ts';
import { createLimits } from './limits.ts';
import { firstLine, MAX_REQUEST, writeLine } from './lines.ts';
import { openLog } from './log.ts';
import { createPairing, type Pairing } from './pairing.ts';
import { noteSeen, peerWith, readPeers, removePeer, savePeer, type Peer } from './peers.ts';
import { piecesOf } from './pieces.ts';
import { askWorker } from './worker.ts';

const REQUEST_MS = 10000; // to send it
const STUCK_MS = 30000; // to take an answer
const WINDOW_MS = 60000; // how far the time of a request may be from the time here
const ALIVE_MS = 5000; // between two signs of life while a call takes time
const SPARE_MS = 5000; // that a call has left for the way, once the worker had its time
const MAX_OPEN_EACH = 8; // of one peer
const MAX_RECENT_EACH = 1200; // calls of one peer within two windows

/** What a road knows of where a stream comes from. */
export interface From {
  address: string; // what limits go by
  key: string | null; // the key that the other end has proven to the road, where a road does that
}

export interface Gate {
  id: string; // the public key of this machine
  serve: (stream: Duplex, from: From) => Promise<void>;
  invite: Pairing['invite'];
  /** Whether anybody can get an answer here: a machine is paired, or an invitation is open. */
  isAnybody: () => boolean;
  isInviting: () => boolean;
}

const isOwn = (op: string) => op === LEAVE || op === MAY;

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

export function createGate({
  folder,
  worker,
  now = Date.now,
  alive = ALIVE_MS,
  workerTime = (op) => timeFor(op) - SPARE_MS,
}: {
  folder: string; // the gate's own: key, peers, log
  worker: string; // the worker's
  now?: () => number;
  alive?: number; // milliseconds
  workerTime?: (op: string) => number; // milliseconds that the worker has for an answer
}): Gate {
  const own = loadKey(folder);
  const log = openLog(folder, now);
  const epoch = crypto.randomBytes(12).toString('base64url'); // a request made for an earlier run is worth nothing
  const recent = new Map<string, Map<string, number>>(); // by peer, the requests seen and when
  const open = new Map<string, number>(); // by peer, the calls under way
  const strangers = createLimits(now); // whoever is not known to be paired
  const paired = createLimits(now);
  const pairing = createPairing({
    own: own.id,
    save: (peer) => {
      savePeer(folder, peer);
    },
    now,
    alive,
  });

  /** Whether a request is new, and noted from now on. */
  function isFirst({ from, nonce }: SignedRequest): boolean {
    const seen = new Map([...(recent.get(from) ?? [])].filter(([, at]) => now() - at < 2 * WINDOW_MS));
    const first = !seen.has(nonce) && seen.size < MAX_RECENT_EACH;
    if (first) seen.set(nonce, now());
    recent.set(from, seen);
    return first;
  }

  const isAnybody = () => readPeers(folder).length > 0 || pairing.isOpen();

  /** Whether a request was made now, and for this run of the gate. */
  const isNow = (request: SignedRequest) => request.epoch === epoch && Math.abs(now() - request.at) <= WINDOW_MS;

  const olderSide = (call: Call): string | null => {
    const old = outdated(call);
    return old && refusal(`update agents on ${old === 'there' ? 'this machine' : 'that machine'}`);
  };

  function judge(request: SignedRequest): Admitted | Refused {
    const peer = peerWith(folder, request.from, now());
    const no = (outcome: string, body: string, op = ''): Refused => ({ peer, op, no: outcome, body });
    if (!peer)
      return no('not paired', refusal('that machine does not know this one, or not any more; pair them again'));
    if (!isFirst(request)) return no('seen before', refusal('that call was made before, or there were too many'));
    const call = callIn(request.body);
    if (!call) return no('unreadable', refusal('that machine cannot read the call'));
    const old = olderSide(call);
    if (old) return no('version', old, call.op);
    if (isOwn(call.op)) return { peer, call };
    const right = rightFor(call.op, call.ask);
    if (!right) return no('unknown', refusal('that machine does not know this call; update agents there'), call.op);
    if (!peer.rights.includes(right))
      return no(
        'no right',
        refusal(`that machine does not allow this one to ${right}`, 'refused', { rights: peer.rights }),
        call.op,
      );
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
    // A worker that hangs must not look like one that works. What a watch says after its first list may take any time.
    const ms = workerTime(call.op);
    const startClock = () =>
      setTimeout(() => {
        end('no answer in time');
      }, ms);
    let clock = startClock();
    let saying = false; // a piece that is on its way is a sign of life itself
    const signs = setInterval(() => {
      if (!allowed()) end('changed');
      else if (!saying)
        say('{"alive":true}').catch(() => {
          end('gone');
        });
    }, alive);
    try {
      const { name, rights, accounts } = peer;
      for await (const line of askWorker(worker, { ...call, peer: { name, rights, accounts } }, over.signal)) {
        clearTimeout(clock); // sending it may take longer
        for (const piece of piecesOf(line)) {
          if (!allowed()) end('changed');
          if (over.signal.aborted) break;
          saying = true;
          await say(piece);
          saying = false;
        }
        if (over.signal.aborted) break;
        told = true;
        if (call.op !== 'watch') clock = startClock();
      }
    } catch (e) {
      if (!over.signal.aborted) {
        outcome = `failed: ${errorText(e)}`;
        await say(refusal('nothing answers behind the gate of that machine', 'unreachable'));
      }
    } finally {
      clearInterval(signs);
      clearTimeout(clock);
    }
    if (outcome === 'no answer in time')
      await say(
        refusal(
          `what reads the sessions there gave no answer within ${Math.ceil(ms / 1000)} seconds; agents link on there starts it again`,
          'unreachable',
        ),
      );
    if (outcome === 'changed') await say(refusal('that machine has changed what this one may ask for'));
    return outcome === 'done' && !told ? 'gone' : outcome;
  }

  /** What the gate does by itself: say what a machine may do, and take it off the list, by which it only loses. */
  async function itself({ peer, call }: Admitted, say: Say): Promise<string> {
    if (call.op === LEAVE) removePeer(folder, peer.key);
    await say(JSON.stringify({ ok: true, result: { rights: call.op === LEAVE ? [] : peer.rights } }));
    return 'done';
  }

  async function answer(request: SignedRequest, stream: Duplex, say: Say): Promise<void> {
    const began = now();
    const verdict = judge(request);
    const { peer } = verdict;
    if (!peer) log.stranger(request.from);
    if ('no' in verdict) {
      if (peer) log.call({ peer: peer.name, key: peer.key, op: verdict.op, about: null, outcome: verdict.no, ms: 0 });
      await say(verdict.body);
      return;
    }
    noteSeen(folder, verdict.peer.key, now());
    open.set(request.from, (open.get(request.from) ?? 0) + 1);
    let outcome = 'gone';
    try {
      outcome = await (isOwn(verdict.call.op) ? itself(verdict, say) : relay(verdict, stream, say));
    } finally {
      open.set(request.from, (open.get(request.from) ?? 1) - 1);
      const { name, key } = verdict.peer;
      const { op, ask } = verdict.call;
      log.call({ peer: name, key, op, about: text(ask.query), outcome, ms: now() - began });
    }
  }

  /** A machine that wants to be let in, on a stream of its own until that is over. */
  async function pair(request: SignedRequest, call: Call, stream: Duplex, say: Say): Promise<void> {
    const old = olderSide(call);
    if (old) {
      await say(old);
      return;
    }
    const closed = new AbortController();
    stream.once('close', () => {
      closed.abort();
    });
    const next = async () => {
      const line = await firstLine(stream, MAX_REQUEST, REQUEST_MS);
      const more = line === null ? null : openRequest(line);
      const same = more?.to === own.id && more.from === request.from && isNow(more) && more.nonce !== request.nonce;
      return same ? callIn(more.body) : null;
    };
    const began = now();
    const outcome = await pairing.serve(request, call, { say, next, closed: closed.signal });
    if (outcome === null) log.stranger(request.from);
    else log.call({ peer: '', key: request.from, op: PAIR, about: null, outcome, ms: now() - began });
  }

  /** The request on a stream; null when it is none that is meant for this machine, or from another one than the road says. */
  async function requestOn(stream: Duplex, from: From): Promise<SignedRequest | null> {
    const line = await firstLine(stream, MAX_REQUEST, REQUEST_MS);
    const request = line === null ? null : openRequest(line);
    return request?.to === own.id && (from.key === null || request.from === from.key) ? request : null;
  }

  async function serve(stream: Duplex, from: From): Promise<void> {
    stream.on('error', () => {}); // it closes too, which is what counts
    // A machine that the road has recognised as paired has a place that no stranger can take.
    const known = from.key !== null && peerWith(folder, from.key, now()) !== null;
    const place = isAnybody() ? (known ? paired : strangers).enter(stream, from.address) : null;
    if (!place) {
      stream.destroy();
      return;
    }
    try {
      for (let tries = 0; tries < 2; tries++) {
        const request = await requestOn(stream, from);
        const call = request && callIn(request.body);
        const wants = call?.op === PAIR;
        if (!request || !(wants || peerWith(folder, request.from, now()))) strangers.wrong(from.address);
        if (!request) break;
        let n = 0;
        const say: Say = (body) =>
          writeLine(stream, JSON.stringify(signAnswer(own, request.nonce, n++, body)), STUCK_MS);
        // Only for one who may go on from here; to anybody else it says no, whatever the time.
        if ((wants || peerWith(folder, request.from, now())) && !isNow(request)) {
          await say(JSON.stringify({ ok: false, again: { epoch, now: now() } }));
          continue;
        }
        place.leave();
        if (call && wants) await pair(request, call, stream, say);
        else await answer(request, stream, say);
        stream.end();
        return;
      }
      stream.destroy();
    } catch {
      stream.destroy();
    } finally {
      place.leave();
    }
  }

  return { id: own.id, serve, invite: pairing.invite, isAnybody, isInviting: pairing.isOpen };
}
