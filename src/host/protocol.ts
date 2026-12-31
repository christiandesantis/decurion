/**
 * What a machine can be asked, and what it answers. Here that is a function call; between two
 * machines both travel as JSON, so each form is written as a guard that looks at what arrived, and
 * its type comes from the guard.
 */

import { CLASSES, DIRECT, HARNESSES, MARKS, ORIGINS, REASONS } from '../harness/index.ts';
import type {
  Abilities,
  Argv,
  Ask,
  BootStep,
  Elsewhere,
  JobFields,
  Mark,
  Message,
  Rest,
  RootRef,
  Said,
  Sleep,
  Subagent,
  ToolCall,
  Turn,
} from '../harness/index.ts';
import type { Code } from '../util/errors.ts';
import {
  either,
  isFlag,
  isNumber,
  isText,
  listOf,
  oneOf,
  orNull,
  shape,
  type Guard,
  type Guarded,
} from '../util/unknown.ts';

const maybeText = orNull(isText);
const maybeNumber = orNull(isNumber);

/** What names a session on its host: account and conversation, and a pid when that is open twice. */
export type LocalKey = `${string}/${string}`;

const isLocalKey: Guard<LocalKey> = (v): v is LocalKey => isText(v) && v.includes('/');

const isRoot: Guard<RootRef> = shape({ account: isText, dir: isText });
const isJob: Guard<JobFields> = shape({
  state: maybeText,
  tempo: maybeText,
  detail: maybeText,
  needs: maybeText,
  suggestedReply: maybeText,
  intent: maybeText,
  updatedAt: maybeText,
  result: maybeText,
});
const isMark: Guard<Mark> = shape({
  mark: oneOf(MARKS),
  at: isText,
  handoff: maybeText,
  note: maybeText,
  wokenAt: maybeText,
  auto: isFlag,
});
const isSaid: Guard<Said> = shape({ at: maybeText, text: isText });
const isSubagent: Guard<Subagent> = shape({
  id: isText,
  parent: maybeText,
  type: maybeText,
  description: maybeText,
  model: maybeText,
  running: isFlag,
  startedAt: maybeText,
  updatedAt: maybeText,
});

const isAbilities: Guard<Abilities> = shape({
  read: isFlag,
  message: isFlag,
  prompt: isFlag,
  answer: isFlag,
  attach: isFlag,
  stop: isFlag,
  done: isFlag,
  wake: isFlag,
  take: isFlag,
  interrupt: isFlag,
});
const isAsk: Guard<Ask> = shape({
  id: isText,
  kind: oneOf(['permission', 'question']),
  text: isText,
  choices: listOf(isText),
});
const isElsewhere: Guard<Elsewhere> = shape({ where: oneOf(['remote-control']), link: isText });
const isSleep: Guard<Sleep> = shape({
  claim: isText,
  since: maybeText,
  cause: maybeText,
  state: maybeText,
  needs: maybeText,
  mark: orNull(isMark),
});

const isRest: Guard<Rest> = shape({ state: oneOf(['asleep', 'ended']), why: oneOf(REASONS), since: maybeText });

const ROW = {
  account: isText,
  harness: oneOf(HARNESSES),
  id: maybeText, // null for any but a background session
  sessionId: maybeText,
  name: maybeText,
  key: orNull(isLocalKey), // without its host, whose name only the one who asks knows
  formerKey: orNull(isLocalKey), // of the conversation it began with, when that is another
  kind: oneOf(['background', 'interactive']),
  origin: oneOf(ORIGINS),
  running: isFlag,
  pid: maybeNumber,
  status: maybeText,
  state: maybeText,
  waitingFor: maybeText,
  needs: maybeText,
  cwd: maybeText,
  startedAt: maybeNumber,
  rc: isFlag,
  link: maybeText,
  job: orNull(isJob),
  class: orNull(oneOf(CLASSES)), // null for any but a background session
  heldElsewhere: isFlag,
  sleep: orNull(isSleep),
  rest: orNull(isRest), // null while something runs
  since: maybeText, // since when it does what its status says
  found: isFlag, // a conversation that ended, of which only the transcript tells
  wontOpen: maybeText, // why it cannot be opened, in words that follow its name
  elsewhere: listOf(isElsewhere),
  can: isAbilities,
  direct: listOf(oneOf(DIRECT)), // what of it needs no terminal
  ask: orNull(isAsk), // what it asks and takes an answer to from here
};

/** What a row has only when it was asked for, or when another machine reported it. */
const ROW_EXTRA = { lastMessage: orNull(isSaid), subagents: orNull(listOf(isSubagent)), reported: isFlag };

export const isRow = shape(ROW, ROW_EXTRA);

/** A session, of any kind. */
export type Row = Guarded<typeof isRow>;

const isMatch = shape({ session: isRow, root: isRoot });

export type Match = Guarded<typeof isMatch>;

export const isAccountError = shape({ account: isText, error: isText });

export type AccountError = Guarded<typeof isAccountError>;

export const isMessage: Guard<Message> = shape({
  id: isText,
  text: isText,
  note: maybeText,
  from: shape({ name: isText, address: maybeText, mode: orNull(oneOf(['bypass', 'prompting'])) }),
});

const QUERY = { query: isText };
const ACCOUNT = { account: isText };
const PLACE = { ...ACCOUNT, project: isText, path: isText, cwd: isText };

/** What each operation takes. */
const ASKS = {
  check: shape({}),
  list: shape({}, { lastMessage: isFlag, subagents: isFlag, ended: isFlag }),
  start: shape(
    {},
    {
      ...PLACE,
      name: isText,
      worktree: isText,
      model: isText,
      effort: isText,
      prompt: isText,
      remoteControl: isFlag,
      waitMs: isNumber,
      agreed: isFlag,
    },
  ),
  find: shape(QUERY, { ...ACCOUNT, ended: isFlag }),
  resolve: shape(QUERY, ACCOUNT),
  stop: shape(QUERY, ACCOUNT),
  take: shape(QUERY, { ...ACCOUNT, remoteControl: isFlag }),
  open: shape(QUERY, ACCOUNT),
  prompt: shape({ ...QUERY, text: isText }, ACCOUNT),
  answer: shape({ ...QUERY, ask: isText, given: listOf(isText) }, ACCOUNT),
  interrupt: shape(QUERY, ACCOUNT),
  peek: shape(QUERY, { ...ACCOUNT, lines: isNumber }),
  viewPlan: shape({}, { ...ACCOUNT, cwd: isText }),
  trustPlan: shape({}, PLACE),
  summary: shape(QUERY, { ...ACCOUNT, prompts: isNumber }),
  search: shape({ ...QUERY, words: listOf(isText) }, { ...ACCOUNT, limit: isNumber, offset: isNumber, tools: isFlag }),
  read: shape({ ...QUERY, turns: isText }, { ...ACCOUNT, tools: isFlag }),
  snapshot: shape({}),
  boot: shape({}, { dryRun: isFlag }),
  mark: shape({ ...QUERY, mark: oneOf(MARKS) }, { ...ACCOUNT, note: isText, handoff: isText, self: isFlag }),
  stopWhenIdle: shape({ ...QUERY, ...ACCOUNT }, { since: isNumber, minMs: isNumber, maxMs: isNumber }),
  wake: shape(QUERY, { ...ACCOUNT, waitMs: isNumber }),
  markWoken: shape({ ...ACCOUNT, id: isText }),
  send: shape({ ...QUERY, message: isMessage }, { ...ACCOUNT, verify: isFlag, waitMs: isNumber }),
};

const TARGET = { session: isRow, root: isRoot, home: isText };
const NOTES = listOf(isText);
const isArgv: Guard<Argv> = (v): v is Argv => listOf(isText)(v) && v.length > 0;
const isCall: Guard<ToolCall> = shape({ tool: isText, input: isText });
const TURN = { turn: isNumber, at: maybeText };
const isTurnFrom = oneOf(['user', 'peer', 'notification', 'command']);
const isPrompt = shape({ ...TURN, text: isText });
const isTurn: Guard<Turn> = shape({
  ...TURN,
  from: isTurnFrom,
  prompt: isText,
  items: listOf(
    either(
      either(
        shape({ type: oneOf(['text']), at: maybeText, text: isText }),
        shape({ type: oneOf(['output', 'meta']), text: isText }),
      ),
      either(
        shape({ type: oneOf(['tool']), name: isText, input: isText }),
        shape({ type: oneOf(['result']), error: isFlag, text: isText }),
      ),
    ),
  ),
});
const isReady = shape({
  harnesses: listOf(
    shape({
      id: oneOf(HARNESSES),
      name: isText,
      program: isText,
      version: maybeText,
      minimum: isText,
      preview: maybeText,
      problem: maybeText,
    }),
  ),
  accounts: listOf(
    shape({ account: isText, harness: oneOf(HARNESSES), dir: isText, signedIn: orNull(isFlag), login: isText }),
  ),
  config: maybeText,
  state: isText,
});
const isReport = shape({ reportedAt: isText });

/** What each operation answers. Those that only ever run on the machine they are about are not here. */
const ANSWERS = {
  check: either(isReport, isReady),
  list: shape(
    { home: maybeText, roots: listOf(isRoot), sessions: listOf(isRow), errors: listOf(isAccountError) },
    { platform: isText, reportedAt: isText },
  ),
  start: shape({
    id: maybeText,
    name: maybeText,
    sessionId: maybeText,
    dir: isText,
    account: isText,
    link: maybeText,
    session: isRow,
    remoteControl: isFlag,
    notes: NOTES,
  }),
  find: shape({ by: orNull(oneOf(['id', 'name', 'part'])), matches: listOf(isMatch) }, { home: isText }),
  resolve: shape(TARGET),
  stop: shape({ ...TARGET, stopped: isFlag }, { note: isText }),
  take: shape({ ...TARGET, notes: NOTES }),
  open: shape({ ...TARGET, argv: isArgv }),
  prompt: shape(TARGET),
  answer: shape(TARGET),
  interrupt: shape({ ...TARGET, interrupted: isFlag }),
  peek: shape({
    ...TARGET,
    detail: maybeText,
    result: maybeText,
    lastMessage: orNull(isSaid),
    screen: maybeText,
    where: maybeText,
  }),
  viewPlan: shape({ dir: isText, argv: isArgv }),
  trustPlan: shape({ dir: isText, account: isText, harness: isText, trusted: isFlag, argv: isArgv }),
  summary: shape({
    ...TARGET,
    name: maybeText,
    title: maybeText,
    job: orNull(isJob),
    intent: maybeText,
    intentFrom: orNull(oneOf(['job', 'transcript'])),
    turns: isNumber,
    cutOff: orNull(isCall),
    prompts: listOf(isPrompt),
    lastMessage: orNull(isPrompt),
    subagents: listOf(isSubagent),
    transcript: maybeText,
  }),
  search: shape({
    ...TARGET,
    words: NOTES,
    total: isNumber,
    offset: isNumber,
    limit: isNumber,
    next: maybeNumber,
    turns: isNumber,
    matches: listOf(
      shape({
        ...TURN,
        from: isTurnFrom,
        part: oneOf(['prompt', 'reply', 'output', 'meta', 'tool', 'result']),
        snippet: isText,
      }),
    ),
  }),
  read: shape({ ...TARGET, from: isNumber, to: isNumber, total: isNumber, turns: listOf(isTurn) }),
  mark: shape({ ...TARGET, mark: isMark, stopped: isFlag, stopsLater: isFlag }, { note: isText }),
  wake: shape(
    {
      ...TARGET,
      woken: isFlag,
      link: maybeText,
      oldLink: maybeText,
      sameLink: isFlag,
      sessionId: maybeText,
      sameSession: isFlag,
      notes: NOTES,
    },
    { note: isText },
  ),
  markWoken: shape({ mark: orNull(isMark) }),
  send: shape({ session: isRow, root: isRoot, msgId: isText, seen: orNull(isFlag), notes: NOTES }),
};

export interface AutoDone {
  afterDays: number | null;
  marked: { account: string; id: string; name: string | null; class: string; since: string | null }[];
  errors: AccountError[];
}

interface OnlyHere {
  snapshot: (
    { saved: false; file: string; reason: string } | { saved: true; file: string; count: number; reason?: never }
  ) & {
    lifecycle: { account?: string; sessions?: number; error?: string }[];
    autoDone: AutoDone;
  };
  boot: { dryRun: boolean; plan: BootStep[] };
  stopWhenIdle: { stopped: boolean; why: string; error?: string | null };
}

export type Op = keyof typeof ASKS;

/** The operations that another machine can be asked for. */
export type FarOp = keyof typeof ANSWERS;

export type Asked = { [O in Op]: Guarded<(typeof ASKS)[O]> };
export type Answers = { [O in FarOp]: Guarded<(typeof ANSWERS)[O]> } & OnlyHere;

/** A request, by its operation. */
export type Request<O extends Op> = { op: O } & Asked[O];

/** Why something was not done. */
export interface Refused {
  ok: false;
  error: string;
  code: Code;
}

/** What a machine answered, or why it did not. */
export type Reply<T> = { ok: true; result: T } | Refused;

/** Which session a request means, as everything about one session answers it. */
export type Target = Answers['resolve'];

/** Whether something that arrived is a request, or an answer, of that operation. */
export const isAsked: { [O in Op]: Guard<Asked[O]> } = ASKS;
export const isAnswer: { [O in FarOp]: Guard<Answers[O]> } = ANSWERS;
