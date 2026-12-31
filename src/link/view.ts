/**
 * What a machine sees of a session when it may list but not read: that it is there, whose it is, and how it
 * does. Everything that is shown is named here. What is not named, such as a key that a newer version of
 * a row has, reaches nobody who may not read.
 */

import type { Answers, Row } from '../host/protocol.ts';

/** A word of a fixed set, as a harness uses it for a state. Anything longer could be somebody's words. */
function word(v: string | null): string | null {
  return v !== null && /^[a-z][a-z-]{0,23}$/i.test(v) ? v : null;
}

/**
 * A row without anything that comes from its conversation. Status lines, what it was asked and what it needs
 * are the session's words or the person's, and a mark's note is the person's too. A new key of a row does
 * not compile until it is named here, shown or not.
 */
function unread(s: Row): Required<Omit<Row, 'lastMessage' | 'subagents' | 'reported'>> {
  const { rest, sleep, job, can } = s;
  const mark = sleep?.mark;
  return {
    account: s.account,
    harness: s.harness,
    id: s.id,
    sessionId: s.sessionId,
    name: s.name,
    key: s.key,
    kind: s.kind,
    origin: s.origin,
    running: s.running,
    pid: s.pid,
    status: word(s.status),
    state: word(s.state),
    since: s.since,
    waitingFor: null,
    needs: null,
    cwd: s.cwd,
    startedAt: s.startedAt,
    rc: s.rc,
    link: s.link,
    class: s.class,
    heldElsewhere: s.heldElsewhere,
    found: s.found,
    wontOpen: null,
    elsewhere: s.elsewhere.map(({ where, link }) => ({ where, link })),
    can: {
      read: can.read,
      message: can.message,
      prompt: can.prompt,
      answer: can.answer,
      attach: can.attach,
      stop: can.stop,
      done: can.done,
      wake: can.wake,
      take: can.take,
      interrupt: can.interrupt,
    },
    direct: [...s.direct],
    ask: null,
    formerKey: s.formerKey,
    rest: rest && { state: rest.state, why: rest.why, since: rest.since },
    job: job && {
      state: word(job.state),
      tempo: word(job.tempo),
      updatedAt: job.updatedAt,
      detail: null,
      needs: null,
      suggestedReply: null,
      intent: null,
      result: null,
    },
    sleep: sleep && {
      claim: sleep.claim,
      since: sleep.since,
      cause: word(sleep.cause),
      state: word(sleep.state),
      needs: null,
      mark: mark
        ? { mark: mark.mark, at: mark.at, wokenAt: mark.wokenAt, auto: mark.auto, note: null, handoff: null }
        : null,
    },
  };
}

function rootOf({ account, dir }: One['root']): One['root'] {
  return { account, dir };
}

type Check = Answers['check'];
type List = Answers['list'];
type Find = Answers['find'];
type One = Answers['resolve'];

/** The list as somebody sees it who may not read. An error of an account is told without its words. */
export function listUnread({ home, roots, sessions, errors, platform, reportedAt }: List): List {
  return {
    home,
    roots: roots.map(rootOf),
    sessions: sessions.map(unread),
    errors: errors.map(({ account }) => ({ account, error: 'its sessions cannot be listed' })),
    ...(platform === undefined ? {} : { platform }),
    ...(reportedAt === undefined ? {} : { reportedAt }),
  };
}

/** What each operation that needs no more than `list` answers to such a one. There is no other way through. */
export const UNREAD: {
  check: (a: Check) => Check;
  list: (a: List) => List;
  find: (a: Find) => Find;
  resolve: (a: One) => One;
} = {
  check: (a) => a, // of the machine and its accounts, and of no session
  list: listUnread,
  find: ({ by, matches, home }) => ({
    by,
    matches: matches.map(({ session, root }) => ({ session: unread(session), root: rootOf(root) })),
    ...(home === undefined ? {} : { home }),
  }),
  resolve: ({ session, root, home }) => ({ session: unread(session), root: rootOf(root), home }),
};
