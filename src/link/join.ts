/** Being let in by another machine: this side of src/gate/pairing.ts. */

import { PAIR, RIGHTS, type Right } from '../gate/calls.ts';
import { commitment, digits, newRandom, sixteen } from '../gate/compare.ts';
import { proofOf, type Invited } from '../gate/invitation.ts';
import type { Reply } from '../host/protocol.ts';
import { errorText, isText, listOf, needed, oneOf, shape, type Fields } from '../util/unknown.ts';
import { lost, refusedIn } from './client.ts';
import { openTalk, type Machine, type Talking } from './talk.ts';

const isCommitment = shape({ commitment: needed(isText), name: isText });
const isRandom = shape({ random: needed(isText) });
const isLetIn = shape({ rights: needed(listOf(oneOf(RIGHTS))) });

export interface LetIn {
  name: string; // what the other machine calls itself
  rights: Right[]; // what this one may ask it for
}

const ANSWER_MS = 6 * 60000; // the person there has five minutes

const NOT_THAT = 'it broke the rules of pairing. Do not go on with this text';

/**
 * Go to a machine with its invitation. `name` is what this one calls itself. `show` gets the number that the
 * person has to find on the other machine as well.
 */
export async function join(
  machine: Machine,
  { code }: Pick<Invited, 'code'>,
  name: string,
  how: Talking,
  show: (who: { name: string; number: string }) => void,
): Promise<Reply<LetIn>> {
  const { own } = how;
  try {
    const talk = await openTalk(machine, how, ANSWER_MS);
    try {
      /** The next answer, or why there is none. */
      const heard = async (): Promise<Reply<Fields>> => {
        const said = await talk.next();
        if (!said) return lost('it hung up before it was over');
        return said.ok === true ? { ok: true, result: said } : refusedIn(said);
      };
      await talk.send(PAIR, (nonce: string) => ({
        proof: proofOf(code, { to: machine.key, from: own.id, nonce }),
        name,
      }));
      const first = await heard();
      if (!first.ok) return first;
      const promised = isCommitment.read(first.result.result);
      const theirs = promised && sixteen(promised.commitment);
      if (!theirs) return lost(NOT_THAT);

      const random = newRandom();
      await talk.send(PAIR, { random: random.toString('base64url') });
      const second = await heard();
      if (!second.ok) return second;
      const revealed = isRandom.read(second.result.result);
      const last = revealed && sixteen(revealed.random);
      const keyA = Buffer.from(own.id, 'base64url');
      const keyB = Buffer.from(machine.key, 'base64url');
      if (!last || !commitment(keyB, keyA, last).equals(theirs)) return lost(NOT_THAT);
      show({ name: promised.name, number: digits(keyA, keyB, random, last) });

      const third = await heard();
      if (!third.ok) return third;
      const letIn = isLetIn.read(third.result.result);
      return letIn ? { ok: true, result: { name: promised.name, rights: letIn.rights } } : lost(NOT_THAT);
    } finally {
      talk.close();
    }
  } catch (e) {
    return lost(errorText(e));
  }
}
