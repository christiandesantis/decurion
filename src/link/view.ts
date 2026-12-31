/** What a machine sees of a session when it may list but not read: that it is there, and nothing that was said in it. */

import type { Answers, Row } from '../host/protocol.ts';

/**
 * A row without anything that comes from its conversation. The status line of a job, what it was asked
 * and what it needs are the session's words or the person's, and a mark's note is the person's too.
 */
function unread(s: Row): Row {
  const { lastMessage, subagents, ...row } = s;
  const job = s.job && { ...s.job, detail: null, needs: null, suggestedReply: null, intent: null, result: null };
  const mark = s.sleep?.mark && { ...s.sleep.mark, note: null, handoff: null };
  return { ...row, needs: null, job, sleep: s.sleep && { ...s.sleep, needs: null, mark: mark ?? null } };
}

type Seen = { sessions: Row[] } | { matches: { session: Row }[] } | { session: Row };

/** The same answer, with every session in it cut to that. */
export function withoutTalk<T extends Answers['check'] | Seen>(answer: T): T {
  if ('sessions' in answer) return { ...answer, sessions: answer.sessions.map(unread) };
  if ('matches' in answer)
    return { ...answer, matches: answer.matches.map((m) => ({ ...m, session: unread(m.session) })) };
  return 'session' in answer ? { ...answer, session: unread(answer.session) } : answer;
}
