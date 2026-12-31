/**
 * What a harness has to answer, and nothing of how. Everything else in this package knows a harness only
 * through these two: `Harness`, the program and its accounts, and `Sessions`, those of one account.
 */

import type { Env, Exec } from '../util/programs.ts';
import type {
  Argv,
  BootStep,
  Delivered,
  Dormant,
  Found,
  HarnessId,
  Mark,
  Message,
  More,
  Ran,
  Root,
  Said,
  Scan,
  Self,
  Start,
  Started,
  Subagent,
  Taken,
  Turn,
  Woken,
} from './types.ts';

/** An answer that one harness has at once and another has to wait for. */
export type Soon<T> = T | Promise<T>;

/** What a harness needs to know of the machine it runs on. */
export interface Machine {
  readonly home: string;
  readonly platform: NodeJS.Platform;
  readonly env: Env;
  readonly exec: Exec;
  readonly programs: Readonly<Record<HarnessId, string>>; // each harness, as it is run
  readonly config: { readonly accounts: readonly { readonly configDir: string }[] };
  readonly isLive: (pid: number | null) => boolean; // whether a pid is a live process of the harness
  readonly isLiveNow: (pid: number | null) => boolean; // the same, never from memory
  readonly now: () => number;
  readonly sleep: (ms: number) => void;
  readonly recordFile: (kind: string, account: string) => string; // where a harness may keep what its own files forget
}

/** What Decurion itself remembers of the sessions of an account. */
export interface Memory {
  mark: (id: string) => Mark | null;
  name: (id: string) => string | null; // the one it last ran under, when its harness has lost that
}

export interface Harness {
  readonly id: HarnessId;
  readonly name: string; // as people know it
  readonly preview: string | null; // what nobody has proven yet, in words; null once it was used for real
  readonly minimum: string; // the oldest version it works with
  readonly site: string; // resolves once there is a network that it can work with
  readonly folderVar: string; // the variable that names an account's folder

  /** Its version here, null when it does not say; fails when it is missing or too old. */
  version: (h: Machine) => string | null;
  /** The same check, made once for a process. */
  require: (h: Machine) => void;

  usualDir: (h: Machine) => string;
  account: (h: Machine, name: string, dir: string) => Root;
  /** Whether somebody is signed in; null when it does not say. */
  signedIn: (h: Machine, root: Root) => Soon<boolean | null>;
  /** What a person types to sign in. Never run from here. */
  signIn: (h: Machine, root: Root) => string;
  /** Whether a person trusted that folder; null when it cannot be told. */
  trusted: (root: Root, dir: string) => boolean | null;
  /** What asks a person whether they trust the folder that it is run in. */
  askTrust: (h: Machine, root: Root) => Argv;
  /** Its own list of sessions, in a terminal. */
  view?: (h: Machine, root: Root, asked: { remoteControl: boolean }) => Argv;

  /** The conversation that a command runs in, from its environment; null outside of one. */
  selfId: (env: Env) => string | null;
  /** The session that a command runs in, as it presents itself to another. */
  self: (h: Machine, own: readonly Root[]) => Self | null;
  /** What to tell a sender whose harness could have reached that session by itself. */
  ownWay?: (name: string) => string;

  open: (h: Machine, root: Root, memory: Memory) => Soon<Sessions>;
}

/**
 * The sessions of one account, for as long as one command takes. What `can` of a session says is there
 * has its function here; what this harness never can has none. test/contract.ts holds every harness to it.
 */
export interface Sessions {
  list: (more: More) => Soon<Found[]>;
  /** A conversation that ended and that no list has, by its whole id. */
  ended: (conversation: string) => Soon<Found | null>;
  /** Its turns one by one, and what the whole of it tells. */
  read: (s: Found, asked: { tools: boolean }, onTurn: (turn: Turn) => void) => Soon<Scan>;
  lastMessage: (s: Found) => Soon<Said | null>;
  subagents: (s: Found) => Soon<Subagent[]>;
  start: (dir: string, asked: Start) => Soon<Started>;

  /** As another session's words, never the person's. */
  message?: (s: Found, m: Message, asked: { verify: boolean; waitMs?: number | undefined }) => Soon<Delivered>;
  /** As the person's own words. Only a harness that takes them from a program has this; else there is `attach`. */
  prompt?: (s: Found, text: string) => Soon<void>;
  /** The person's answer to what the session asks, by the id of the question, so that no other one is answered. */
  answer?: (s: Found, ask: string, given: readonly string[]) => Soon<void>;
  /** Ends its turn and nothing else. */
  interrupt?: (s: Found) => Soon<void>;
  /** What opens it in a terminal. */
  attach?: (s: Found) => Argv;
  /** Ends what runs for it and keeps the conversation. Gives why that failed, or null. */
  stop?: (s: Found) => Soon<string | null>;
  /** The same once its reply has finished, for a session that stops itself. */
  stopLater?: (id: string, asked: { since: number; minMs: number; maxMs: number }) => Soon<Stopped>;
  wake?: (s: Found, asked: { waitMs?: number | undefined }) => Soon<Woken>;
  /** Go on with a conversation that ended as a background session, idle, without its ever being open twice. */
  take?: (s: Found, asked: { remoteControl: boolean }) => Soon<Taken>;
  screen?: (s: Found, lines?: number) => Soon<string | null>;

  /** What runs right now, looked up without starting anything. */
  running: () => Soon<Ran[]>;
  /** What sleeps, looked up in the same way. */
  dormant?: () => Soon<Dormant[]>;
  /** Keep what its own log will forget; gives of how many sessions. */
  remember?: () => Soon<number>;
  /** Bring back what a restart of the machine ended; with `dryRun` only say so. */
  revive?: (before: readonly Ran[], asked: { dryRun: boolean }) => Soon<BootStep[]>;

  close: () => void;
}

/** How a session came to its end that was to be stopped once it is idle. */
export interface Stopped {
  stopped: boolean;
  why: string;
  error?: string | null;
}
