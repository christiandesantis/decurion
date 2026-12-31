/**
 * What a harness tells of its sessions, in words that would fit any harness. Part of it is in the JSON,
 * so these types go out with the package, and this file needs no other.
 */

// Where a session comes from. The harness runs a background one itself, whatever it was started from.
export const ORIGINS = ['background', 'terminal', 'desktop', 'editor', 'script', 'cloud', 'unknown'] as const;

export type Origin = (typeof ORIGINS)[number];

/** The programs that keep sessions and that this knows. */
export const HARNESSES = ['claude', 'codex'] as const;

export type HarnessId = (typeof HARNESSES)[number];

/** The same for a session of another machine, whose version may know one more. */
export type HarnessName = HarnessId | 'unknown';

/** The kinds that Claude Code itself tells apart. */
export type Kind = 'background' | 'interactive';

/** A program and its arguments, to be run as they are. */
export type Argv = [string, ...string[]];

/** An account as it is told to another machine. */
export interface RootRef {
  account: string;
  dir: string; // its folder
}

/** An account on this machine: a folder in which a harness keeps a sign-in and the sessions of it. */
export interface Root extends RootRef {
  harness: HarnessId;
  usual: boolean; // the folder that the harness takes by itself, for which nothing has to be set
}

/** A session as the harness lists it. */
export interface Listed {
  pid: number | null;
  id: string | null;
  sessionId: string | null;
  name: string | null;
  kind: Kind;
  cwd: string | null;
  status: string | null;
  state: string | null;
  waitingFor: string | null;
  startedAt: number | null;
}

/** What a session with a process says of itself. */
export interface Registered {
  pid: number;
  background: boolean;
  id: string | null;
  sessionId: string | null;
  name: string | null;
  cwd: string | null;
  origin: Origin;
  status: string | null;
  statusAt: number | null;
  startedAt: number | null;
  link: string | null;
  socket: string | null;
  protocol: number | null;
}

/** What a background session's saved state says about its work. */
export interface JobFields {
  state: string | null;
  tempo: string | null;
  detail: string | null;
  needs: string | null;
  suggestedReply: string | null;
  intent: string | null;
  updatedAt: string | null;
  result: string | null;
}

/** The saved state of a background session. */
export interface JobState extends JobFields {
  sessionId: string | null; // the conversation it began with
  resumes: string | null; // the one it goes on with, another after a /clear
  name: string | null;
  cwd: string | null;
  link: string | null; // the Remote Control address it last had
  transcript: string | null; // where it says that its conversation is
  shell: boolean; // a shell command, which has no conversation
  reapedAt: number | null; // when the harness last cleared it away
}

export const MARKS = ['parked', 'done'] as const;

/** What a person, or the snapshot, said of a session that they put to sleep. */
export interface Mark {
  mark: (typeof MARKS)[number];
  at: string;
  handoff: string | null;
  note: string | null;
  wokenAt: string | null;
  auto: boolean;
}

/** Every class of background session that may still have work left. */
export const UNFINISHED = [
  'asleep-says-finished',
  'asleep-waiting-for-you',
  'asleep-stuck',
  'interrupted',
  'stopped-by-hand',
  'asleep-other',
] as const;

export const CLASSES = ['running', ...MARKS, ...UNFINISHED] as const;

/** Whether a background session runs, and if not, why it sleeps. */
export type SessionClass = (typeof CLASSES)[number];

/** The last thing that happened to a background session, from the log of its supervisor. */
export type SessionEvent = (
  | { event: 'started' | 'killed'; at: string }
  | { event: 'retired'; at: string; cause: string; idle: string; settled?: string }
  | { event: 'killed-by-shutdown'; at: string; cause: string }
  | { event: 'ended'; at: string; reason: string }
) & { startedAt?: string | undefined }; // when it last started before that, where the log told

/** How far a log was read. */
export interface LogPosition {
  ino: number;
  headLen: number;
  head: string;
  offset: number;
}

/** What the log of an account's supervisor has told so far. */
export interface Lifecycle {
  log: LogPosition | null;
  shutdown: { cause: string; at: string } | null;
  sessions: Record<string, SessionEvent>;
  savedAt?: string;
}

export interface Classified {
  class: SessionClass;
  claim: string; // the class in words
  since: string | null;
  cause: string | null;
  state: string | null;
  needs: string | null;
  mark: Mark | null;
}

export const REASONS = ['finished', 'idle', 'asked', 'interrupted', 'stopped', 'failed', 'restart', 'unknown'] as const;

/** Why nothing runs for a conversation. `unknown` is an ordinary answer: most programs leave no reason. */
export type Reason = (typeof REASONS)[number];

/** That nothing runs for a conversation, in words that are true of every kind of session. */
export interface Rest {
  state: 'asleep' | 'ended'; // its harness brings it back, or only the conversation is left
  why: Reason;
  since: string | null;
}

/** Why a session sleeps, and since when. */
export type Sleep = Omit<Classified, 'class'>;

/** What can be done with a session from here; made by its harness, with `abilities` in src/harness/can.ts. */
export interface Abilities {
  readonly read: boolean;
  readonly message: boolean; // as another session's words
  readonly prompt: boolean; // as the person's own, in the terminal that `attach` gives
  readonly answer: boolean; // a question of the session, there too
  readonly attach: boolean;
  readonly stop: boolean;
  readonly done: boolean; // can be marked done or parked, asleep too
  readonly wake: boolean;
  readonly take: boolean; // go on with it as a background session, once it has ended
  readonly interrupt: boolean; // end its turn and keep it open
}

/** What a session asks of a person and takes an answer to by a call. */
export interface Ask {
  id: string;
  kind: 'permission' | 'question';
  text: string;
  choices: string[]; // empty for a question that takes any words, or none from here
}

/** What of `prompt` and `answer` needs no terminal, but has a call. */
export const DIRECT = ['prompt', 'answer'] as const;

export type Direct = (typeof DIRECT)[number];

/** Another place where a session can be reached. */
export interface Elsewhere {
  where: 'remote-control';
  link: string;
}

export interface Subagent {
  id: string;
  parent: string | null; // the subagent that started it, null for the session itself
  type: string | null;
  description: string | null;
  model: string | null;
  running: boolean;
  startedAt: string | null;
  updatedAt: string | null;
}

export interface Said {
  at: string | null;
  text: string;
}

export type TurnFrom = 'user' | 'peer' | 'notification' | 'command' | 'unknown'; // the last from a later version

export type TurnItem =
  | { type: 'text'; at: string | null; text: string }
  | { type: 'output' | 'meta'; text: string }
  | { type: 'tool'; name: string; input: string }
  | { type: 'result'; error: boolean; text: string };

/** A message that came into a conversation from outside, and everything up to the next one. */
export interface Turn {
  turn: number;
  from: TurnFrom;
  at: string | null;
  prompt: string;
  items: TurnItem[];
}

export interface ToolCall {
  tool: string;
  input: string;
}

/** What a whole conversation tells besides its turns. */
export interface Scan {
  turns: number;
  customTitle: string | null;
  aiTitle: string | null;
  openCall: ToolCall | null; // the last tool call that never got a result
  file: string | null; // where it is kept
}

/** What a list tells of a session only when it is asked for. */
export interface More {
  lastMessage?: boolean | undefined;
  subagents?: boolean | undefined;
  ended?: boolean | undefined;
}

/**
 * A session as its harness tells of it. The words that are true of every kind come first; below are those
 * of Claude Code's background sessions, which are part of the JSON and empty for all others.
 */
export interface Found {
  account: string;
  harness: HarnessName;
  sessionId: string | null; // the conversation
  former?: string | null | undefined; // the one it began with, when that is another
  name: string | null;
  cwd: string | null;
  kind: Kind;
  origin: Origin;
  running: boolean;
  status: string | null; // busy, waiting or idle
  since: string | null; // since when
  needs: string | null; // what it needs of a person
  rest: Rest | null;
  startedAt: number | null;
  found: boolean; // a conversation that ended and that its harness does not list
  can: Abilities;
  direct: Direct[];
  ask: Ask | null;
  elsewhere: Elsewhere[];
  lastMessage?: Said | null | undefined;
  subagents?: Subagent[] | null | undefined;

  id: string | null; // the short id, of a background session of Claude Code
  pid: number | null;
  state: string | null;
  waitingFor: string | null;
  rc: boolean;
  link: string | null;
  job: JobFields | null;
  class: SessionClass | null;
  heldElsewhere: boolean;
  sleep: Sleep | null;
  wontOpen: string | null; // why it cannot be opened, in words that follow its name
}

/** How a new session is wanted. */
export interface Start {
  name?: string | undefined;
  worktree?: string | undefined;
  model?: string | undefined;
  effort?: string | undefined;
  prompt?: string | undefined;
  remoteControl?: boolean | undefined;
  waitMs?: number | undefined; // how long it may take to say more of itself
  agreed?: boolean | undefined; // to what the harness says before it sets itself up
}

/** The new session, or that nobody trusted the folder yet. */
export type Started = { untrusted: true } | { untrusted?: never; session: Found; notes: string[] };

/** Whether a sender asks a person before it acts; null when that is not known. */
export type AsksFirst = 'bypass' | 'prompting' | null;

/** A message from one session, terminal or machine to a session: words, and who says them. How it is handed over is up to the harness. */
export interface Message {
  id: string;
  text: string;
  note: string | null; // of the sender's side, below the words: how to answer
  from: { name: string; address: string | null; mode: AsksFirst };
}

/** The session that sends a message, as others see it. */
export interface Self {
  harness: HarnessId;
  account: string;
  name: string;
  ref: string; // what a command calls it
  address: string | null; // where a session of the same harness on this machine can answer it
  mode: AsksFirst;
}

/** That a message was handed over, and with `verify` whether it was seen in the conversation. */
export interface Delivered {
  seen: boolean | null;
  notes: string[];
}

/** A session that was started again. */
export interface Woken {
  session: Found;
  link: string | null;
  oldLink: string | null;
  notes: string[];
}

/** A conversation that goes on as a background session. */
export interface Taken {
  session: Found;
  notes: string[];
}

/** A session that runs, as the snapshot writes it down. `id` only for one that can be brought back after a restart. */
export interface Ran {
  id: string | null;
  sessionId: string | null;
  name: string | null;
}

/** A session that sleeps, and why. */
export interface Dormant extends Classified {
  id: string;
  sessionId: string | null;
  name: string | null;
  cwd: string | null;
}

/** What `boot` did, or would do, with one session. */
export interface BootStep {
  account: string;
  rootDir: string;
  id: string;
  name: string | null;
  from: 'snapshot' | 'roster';
  skip: string | null;
  nameLost?: true;
  result?: string;
}
