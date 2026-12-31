/**
 * Letting a machine in. A person here opens an invitation, which holds for five minutes and for one machine.
 * Whoever brings its code is shown to them with a number to compare, and only their yes puts it on the list.
 * When two machines bring the same code, somebody else has seen the text, and it lets nobody in.
 */

import { isText, shape } from '../util/unknown.ts';
import { refusal, type Call } from './calls.ts';
import { commitment, digits, newRandom, sixteen } from './compare.ts';
import type { SignedRequest } from './envelope.ts';
import { isProof, newCode } from './invitation.ts';
import { CODE_TWICE } from './log.ts';
import type { Peer } from './peers.ts';

const OPEN_MS = 5 * 60000; // for the code to be used, and then again for the answer of the person

/** A machine that brought the code. */
export interface Asking {
  key: string;
  name: string; // what it calls itself
  number: string; // what it shows too, if it is the one that the text was for
}

/** What the person allows it, and what they call it. */
export type Grant = Pick<Peer, 'name' | 'rights' | 'accounts'>;

/** Why an invitation let nobody in: nobody came, it was taken back, the machine went away, the person said no, or two machines had the code. */
export type Nobody = 'late' | 'withdrawn' | 'gone' | 'no' | 'twice';

export type Ended = { paired: Peer } | { nobody: Nobody };

export interface Invitation {
  code: string;
  until: number;
  ended: Promise<Ended>;
  withdraw: () => void;
}

type Decide = (who: Asking, signal: AbortSignal) => Promise<Grant | null>;

/** The stream of the machine that asks, as the gate gives it: each line signed, and from the same machine. */
export interface Talk {
  say: (body: string) => Promise<void>;
  next: () => Promise<Call | null>;
  closed: AbortSignal;
}

export interface Pairing {
  /** Whether an invitation is open, or was so lately that its code may be tried again. */
  isOpen: () => boolean;
  /** Open one. `name` is what this machine calls itself. @throws while another is open */
  invite: (name: string, decide: Decide) => Invitation;
  /** Somebody wants to be let in. Gives how it ended, for the log; null for somebody without the code. */
  serve: (request: SignedRequest, call: Call, talk: Talk) => Promise<string | null>;
}

interface Open {
  code: string;
  name: string;
  until: number;
  decide: Decide;
  by: string | null; // the machine that brought the code
  over: AbortController;
  how: Ended | null; // it ended
}

/** The first way in which an invitation ends is the one that counts. */
function end(open: Open, how: Ended): void {
  if (open.how) return;
  open.how = how;
  open.over.abort();
}

const isAsk = shape({ proof: isText, name: isText });
const isRandom = shape({ random: isText });

const NO_CODE = 'that text was used, is older than five minutes, or was taken back; make a new one there';
const TWICE =
  'two machines came with the same text, so somebody else has seen it, and it lets nobody in. Make a new one there and bring it here in another way';

export function createPairing({
  own,
  save,
  now,
  alive,
}: {
  own: string; // the key of this machine
  save: (peer: Peer) => void;
  now: () => number;
  alive: number; // milliseconds between two signs of life
}): Pairing {
  let last: Open | null = null;

  // Also while the person thinks about a machine that came just before the end.
  const isOpen = () => last !== null && (now() < last.until || (last.by !== null && !last.how));

  function invite(name: string, decide: Decide): Invitation {
    if (last && !last.how) throw new Error('an invitation is open already; answer it, or end it there first');
    const over = new AbortController();
    const open: Open = { code: newCode(), name, until: now() + OPEN_MS, decide, by: null, over, how: null };
    const late = setTimeout(() => {
      if (open.by === null) end(open, { nobody: 'late' });
    }, OPEN_MS);
    const ended = new Promise<Ended>((resolve) => {
      over.signal.addEventListener('abort', () => {
        clearTimeout(late);
        resolve(open.how ?? { nobody: 'gone' });
      });
    });
    last = open;
    const withdraw = () => {
      end(open, { nobody: 'withdrawn' });
    };
    return { code: open.code, until: open.until, ended, withdraw };
  }

  async function serve(request: SignedRequest, { ask }: Call, talk: Talk): Promise<string | null> {
    const open = last;
    if (!open || !isOpen() || !isAsk(ask) || !isProof(ask.proof, open.code, request)) {
      await talk.say(refusal(NO_CODE));
      return null;
    }
    if (open.by !== null && open.by !== request.from) {
      end(open, { nobody: 'twice' });
      await talk.say(refusal(TWICE));
      return CODE_TWICE;
    }
    if (open.by !== null || open.how) {
      await talk.say(refusal(NO_CODE));
      return null;
    }
    open.by = request.from; // before anything is waited for, so that no second one gets this far
    return letIn(open, request.from, ask.name, talk);
  }

  async function letIn(open: Open, from: string, name: string, talk: Talk): Promise<string> {
    const { signal } = open.over;
    const late = setTimeout(() => {
      end(open, { nobody: 'no' });
    }, OPEN_MS);
    const gone = () => {
      end(open, { nobody: 'gone' });
    };
    talk.closed.addEventListener('abort', gone);
    const signs = setInterval(() => {
      talk.say('{"alive":true}').catch(gone);
    }, alive);
    try {
      const keyA = Buffer.from(from, 'base64url');
      const keyB = Buffer.from(own, 'base64url');
      const random = newRandom();
      const result = (r: object) => talk.say(JSON.stringify({ ok: true, result: r }));
      await result({ commitment: commitment(keyB, keyA, random).toString('base64url'), name: open.name });
      const answer = await talk.next();
      const theirs = answer && isRandom(answer.ask) ? sixteen(answer.ask.random) : null;
      if (!theirs) {
        gone();
        return 'broke off';
      }
      await result({ random: random.toString('base64url') });
      const who = { key: from, name, number: digits(keyA, keyB, theirs, random) };
      const over = new Promise<null>((resolve) => {
        signal.addEventListener('abort', () => {
          resolve(null);
        });
      });
      const grant = signal.aborted ? null : await Promise.race([open.decide(who, signal), over]);
      if (open.how) {
        const twice = 'nobody' in open.how && open.how.nobody === 'twice';
        await talk.say(refusal(twice ? TWICE : 'nobody said yes there'));
        return twice ? CODE_TWICE : 'no answer';
      }
      if (!grant?.rights.length) {
        end(open, { nobody: 'no' });
        await talk.say(refusal('the person there said no'));
        return 'the person said no';
      }
      const peer: Peer = { key: from, ...grant, added: now() };
      save(peer);
      end(open, { paired: peer });
      await result({ rights: grant.rights });
      return 'paired';
    } catch (e) {
      gone();
      throw e;
    } finally {
      clearTimeout(late);
      clearInterval(signs);
      talk.closed.removeEventListener('abort', gone);
    }
  }

  return { isOpen, invite, serve };
}
