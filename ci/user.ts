/** A program that builds on the JSON, as CI compiles it against the installed package. */

import { SCHEMA, type Answer, type Session, type WatchLine } from 'decurion';

function messageable(printed: string): Session[] {
  const answer: Answer<'ls'> = JSON.parse(printed);
  if (!answer.ok) throw new Error(`${answer.code}, exit ${answer.exit}: ${answer.error}`);
  return answer.sessions.filter((s) => s.can.message);
}

const ready: WatchLine = { schema: SCHEMA, at: '2026-11-30T20:00:00.000Z', event: 'ready' };

export { messageable, ready };
