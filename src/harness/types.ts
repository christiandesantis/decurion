/**
 * What a harness tells of its sessions, in words that would fit any harness. Part of it is in the JSON,
 * so these types go out with the package, and this file needs no other.
 */

// Where a session comes from. The harness runs a background one itself, whatever it was started from.
export const ORIGINS = ['background', 'terminal', 'desktop', 'editor', 'script', 'cloud', 'unknown'] as const;

export type Origin = (typeof ORIGINS)[number];

/** The programs that keep sessions and that this knows. */
export const HARNESSES = ['claude'] as const;

export type HarnessId = (typeof HARNESSES)[number];

/** The kinds that Claude Code itself tells apart. */
export type Kind = 'background' | 'interactive';

/** An account as it is told to another machine. */
export interface RootRef {
  account: string;
  dir: string; // its config folder
  plain: boolean; // the usual one, for which nothing has to be set
}

/** An account on this machine. */
export interface Root extends RootRef {
  configFile: string;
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
  sessionId: string | null;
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
export type SessionEvent =
  | { event: 'started' | 'killed'; at: string }
  | { event: 'retired'; at: string; cause: string; idle: string; settled?: string }
  | { event: 'killed-by-shutdown'; at: string; cause: string }
  | { event: 'ended'; at: string; reason: string };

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

export const REASONS = ['finished', 'asked', 'interrupted', 'stopped', 'failed', 'restart', 'unknown'] as const;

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

/** What can be done with a session from here; made by `abilities` in src/host/list.ts and nowhere else. */
export interface Abilities {
  readonly read: boolean;
  readonly message: boolean; // as another session's words
  readonly prompt: boolean; // as the person's own, in the terminal that `attach` gives
  readonly answer: boolean; // a question of the session, there too
  readonly attach: boolean;
  readonly stop: boolean;
  readonly wake: boolean;
}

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

export type TurnFrom = 'user' | 'peer' | 'notification' | 'command';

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
