/**
 * The JSON that `--json` and `agents watch` print, as types: the interface other programs build on.
 * docs/json.md says what each key means, and test/schema.test.ts holds the two together. Within one
 * `schema` keys are only ever added, so ignore those you do not know.
 */

import type {
  Abilities,
  Ask,
  Direct,
  Elsewhere,
  HarnessId,
  HarnessName,
  JobFields,
  Kind,
  Mark,
  Origin,
  Reason,
  Rest,
  SessionClass,
  Sleep,
  Subagent,
  ToolCall,
  Turn,
  TurnFrom,
  TurnItem,
} from '../harness/types.ts';
import type { Code, Exit } from '../util/errors.ts';

export type {
  Abilities,
  Ask,
  Code,
  Direct,
  Elsewhere,
  Exit,
  HarnessId,
  HarnessName,
  JobFields,
  Kind,
  Mark,
  Origin,
  Reason,
  Rest,
  SessionClass,
  Sleep,
  ToolCall,
  Turn,
  TurnFrom,
  TurnItem,
};

/** The number that `schema` has in what these types describe. */
export const SCHEMA = 1;

/** What a session is doing: `asleep` without a process, `waiting` when it needs a person. */
export type Activity = 'working' | 'waiting' | 'idle' | 'asleep';

/** What names a session and no other: host, account and conversation. */
export type SessionKey = `${string}/${string}/${string}`;

/** The last thing a session's assistant said; `text` is its start when it is `truncated`. */
export interface LastMessage {
  at: string | null;
  text: string;
  truncated: boolean;
}

export interface SessionSubagent extends Omit<Subagent, 'running' | 'parent'> {
  parent: string | null;
  parentKind: 'session' | 'subagent';
  state: 'running' | 'finished';
}

/** A session, as every command gives it. */
export interface Session {
  host: string;
  account: string;
  id: string | null;
  sessionId: string | null;
  name: string | null;
  kind: Kind;
  activity: Activity;
  running: boolean;
  pid: number | null;
  status: string | null;
  state: string | null;
  waitingFor: string | null;
  needs: string | null;
  cwd: string | null;
  startedAt: number | null;
  rc: boolean;
  link: string | null;
  class: SessionClass | null;
  heldElsewhere: boolean;
  job: JobFields | null;
  sleep: Sleep | null;
  lastMessage: LastMessage | null;
  subagents: SessionSubagent[] | null;
  key: SessionKey | null;
  origin: Origin;
  can: Abilities;
  elsewhere: Elsewhere[];
  found: boolean;
  harness: HarnessName;
  rest: Rest | null;
  since: string | null;
  formerKey: SessionKey | null;
  direct: Direct[];
  ask: Ask | null;
}

/** What every answer starts with. */
export interface Success {
  schema: 1;
  ok: true;
}

/** What any command gives instead when it fails. */
export interface Failed {
  schema: 1;
  ok: false;
  error: string;
  code: Code;
  exit: Exit;
}

/** An answer about one session. `hostFlag` is what to add to a command to reach its host. */
export interface About extends Success {
  host: string;
  hostFlag: string;
  session: Session;
}

export interface ListedHost {
  host: string;
  reachable: boolean;
  error: string | null;
  roots: { account: string; dir: string }[];
  errors: { account: string; error: string }[];
  away: boolean;
  reportedAt: string | null;
  way: 'here' | 'link' | 'ssh' | 'report';
}

export interface ListAnswer extends Success {
  at: string;
  here: string;
  hosts: ListedHost[];
  sessions: Session[];
  unfinished: number;
  hiddenDone: number;
}

/** A program that keeps sessions, on a host. `preview` says what nobody has proven of it yet, `problem` why it cannot be used. */
export interface CheckedHarness {
  id: HarnessName;
  name: string;
  program: string;
  version: string | null;
  minimum: string;
  preview: string | null;
  problem: string | null;
}

export interface CheckedHost {
  host: string;
  ok: boolean;
  error: string | null;
  harness: { name: string; program: string; version: string | null; minimum: string } | null;
  accounts: { account: string; dir: string; signedIn: boolean | null; harness: HarnessName }[];
  config: string | null;
  state: string | null;
  harnesses: CheckedHarness[];
  link: string | null;
  way: ListedHost['way'];
}

export interface CheckAnswer extends Success {
  hosts: CheckedHost[];
}

export interface NewAnswer extends About {
  id: string | null;
  name: string | null;
  sessionId: string | null;
  dir: string;
  account: string;
  link: string | null;
  from: { id: string | null; name: string | null; handoff: string | null } | null;
  notes: string[];
}

/** Something that was said in a conversation, and in which turn. */
export interface SaidInTurn {
  turn: number;
  at: string | null;
  text: string;
}

export interface SummaryAnswer extends About {
  name: string | null;
  title: string | null;
  job: JobFields | null;
  intent: string | null;
  intentFrom: 'job' | 'transcript' | null;
  turns: number;
  prompts: SaidInTurn[];
  lastMessage: SaidInTurn | null;
  subagents: SessionSubagent[];
  transcript: string | null;
  cutOff: ToolCall | null;
}

export type WaitAnswer = About;

export type PromptAnswer = About;

export interface InterruptAnswer extends About {
  interrupted: boolean;
}

export interface ReadAnswer extends About {
  from: number;
  to: number;
  total: number;
  turns: Turn[];
}

export interface SearchMatch {
  turn: number;
  from: TurnFrom;
  at: string | null;
  part: 'prompt' | 'reply' | 'output' | 'meta' | 'tool' | 'result';
  snippet: string;
}

export interface SearchAnswer extends About {
  words: string[];
  total: number;
  offset: number;
  limit: number;
  next: number | null;
  turns: number;
  matches: SearchMatch[];
}

export interface PeekAnswer extends About {
  detail: string | null;
  result: string | null;
  lastMessage: string | null;
  screen: string | null;
  where: string | null;
}

export interface SendAnswer extends About {
  account: string;
  msgId: string;
  fromName: string;
  from: string | null;
  fromMode: 'bypass' | 'prompting' | null;
  replyHint: string | null;
  seen: boolean | null;
  notes: string[];
}

export interface StopAnswer extends About {
  stopped: boolean;
  note: string | null;
}

/** What `park` and `done` give. */
export interface MarkAnswer extends About {
  self: boolean;
  mark: Mark;
  stopped: boolean;
  stopsLater: boolean;
  note: string | null;
}

export interface WakeAnswer extends About {
  woken: boolean;
  note: string | null;
  link: string | null;
  oldLink: string | null;
  sameLink: boolean;
  sessionId: string | null;
  sameSession: boolean;
  notes: string[];
}

/** What `take` gives: the session as it goes on, and what `origin` it had. */
export interface TakeAnswer extends About {
  was: Origin;
  notes: string[];
}

/** The program and its arguments to run in a terminal; no shell is needed. */
export interface OpenAnswer extends Success {
  host: string;
  session: Session;
  argv: string[];
}

export interface TrustAnswer extends Success {
  host: string;
  dir: string;
  account: string;
  trusted: boolean;
  argv: string[] | null;
}

export interface VersionAnswer extends Success {
  version: string;
  minimumClaudeCode: string;
}

/** What a paired machine may ask for. */
export type LinkRight = 'list' | 'read' | 'message';

/** What `link` gives: whether it runs, who may ask this machine, and whom this one may ask. */
export interface LinkAnswer extends Success {
  running: boolean;
  key: string | null;
  relay: string | null;
  problem: string | null;
  version: string | null;
  peers: {
    name: string;
    key: string;
    rights: LinkRight[];
    accounts: string[] | null;
    added: string;
    seen: string | null;
    unused: boolean;
    last: { at: string; op: string; about: string | null; outcome: string } | null;
  }[];
  machines: { name: string; key: string; rights: LinkRight[]; host: string | null; added: string }[];
  codeTwiceAt: string | null;
}

export interface UnpairAnswer extends Success {
  name: string;
  peer: boolean;
  machine: boolean;
  told: boolean | null;
}

/** One line of `pair`, which prints several. */
export type PairLine =
  | { event: 'invitation'; text: string; until: string }
  | { event: 'asking'; name: string; key: string; number: string }
  | { event: 'number'; name: string; number: string }
  | { event: 'paired'; name: string; rights: LinkRight[]; way: 'in' | 'out' };

/** What each command prints with `--json` when it succeeds. */
export interface AnswerOf {
  ls: ListAnswer;
  check: CheckAnswer;
  new: NewAnswer;
  summary: SummaryAnswer;
  wait: WaitAnswer;
  read: ReadAnswer;
  search: SearchAnswer;
  peek: PeekAnswer;
  send: SendAnswer;
  stop: StopAnswer;
  park: MarkAnswer;
  done: MarkAnswer;
  wake: WakeAnswer;
  take: TakeAnswer;
  prompt: PromptAnswer;
  answer: PromptAnswer;
  interrupt: InterruptAnswer;
  open: OpenAnswer;
  trust: TrustAnswer;
  version: VersionAnswer;
  link: LinkAnswer;
  pair: Success & PairLine;
  unpair: UnpairAnswer;
}

/** What a command prints with `--json`, whatever happens. */
export type Answer<C extends keyof AnswerOf> = AnswerOf[C] | Failed;

/** One line of `agents watch`. */
export type WatchLine = { schema: 1; at: string } & WatchEvent;

export type WatchEvent =
  | { event: 'added' | 'changed' | 'removed'; session: Session }
  | { event: 'ready' }
  | { event: 'host'; host: string; reachable: boolean; error: string | null };
