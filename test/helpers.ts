import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';

import { main } from '../src/cli/main.ts';
import { abilities, type Message } from '../src/harness/index.ts';
import type { HostDeps } from '../src/host/context.ts';
import type { Row } from '../src/host/protocol.ts';
import type { Ssh } from '../src/reach/ssh.ts';
import { Failure } from '../src/util/errors.ts';
import { readJson } from '../src/util/files.ts';
import { setOutput } from '../src/cli/output.ts';
import { type Env, type Exec, type Ran, type RunOptions } from '../src/util/programs.ts';
import { partOf } from '../src/util/parts.ts';
import { fields } from '../src/util/unknown.ts';

export const WINDOWS = process.platform === 'win32';
/** The Node that the built program runs on in a test. The oldest one supported cannot run the tests themselves. */
export const NODE = process.env.TEST_NODE || process.execPath;
// Tests run as Linux on macOS too, for the parts that differ; paths leave no such choice on Windows.
const PLATFORM = WINDOWS ? 'win32' : 'linux';

/** The argv that runs `claude` here on an account: `dir` is its config folder, null for the usual one. */
export function localArgv(dir: string | null, ...args: string[]): string[] {
  if (WINDOWS) return [process.execPath, partOf('on-account.js'), dir || '-', ...args];
  return ['env', ...(dir ? [`CLAUDE_CONFIG_DIR=${dir}`] : ['-u', 'CLAUDE_CONFIG_DIR']), ...args];
}

/** Where a session of a test listens for messages: a socket in its home, or on Windows a pipe. */
export function socketPath(home: string): string {
  return WINDOWS ? `\\\\.\\pipe\\${path.basename(home)}` : path.join(home, 's.sock');
}

/** The key Claude Code leaves next to a session's registry entry, for the other sessions of the same user. */
export function writeKey(root: string, pid: number, socket: string, token: string): void {
  write(
    path.join(
      root,
      'sessions',
      `${pid}.${crypto
        .createHash('sha256')
        .update(WINDOWS ? socket.toLowerCase() : socket)
        .digest('hex')}.key`,
    ),
    { peerToken: token },
  );
}

/**
 * A throwaway home folder, removed after the test. Its real path, because a temporary folder
 * is behind a link on macOS and can have a short name on Windows.
 */
export function tmpHome(t: TestContext): string {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agents-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  return home;
}

export function write(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
}

/** Make folders (relative to home), with `.git` for a checkout when the name ends in `*`. */
export function dirs(home: string, list: readonly string[]): void {
  for (const d of list) {
    const git = d.endsWith('*');
    const p = path.join(home, git ? d.slice(0, -1) : d);
    fs.mkdirSync(p, { recursive: true });
    if (git) fs.mkdirSync(path.join(p, '.git'));
  }
}

/** Trust folders on an account, as Claude Code records it. */
export function trust(configFile: string, folders: readonly string[]): void {
  const cfg = fields(readJson(configFile));
  const projects = Object.fromEntries(folders.map((f) => [f, { hasTrustDialogAccepted: true }]));
  write(configFile, { ...cfg, projects: { ...fields(cfg.projects), ...projects } });
}

// A second account whose folder is ~/client, and three more machines.
export const WORK = { name: 'work', configDir: '~/.claude-work', folders: ['~/client'] };
export const HOSTS = [{ name: 'hub', flag: 'r' }, { name: 'devbox' }, { name: 'devbox-two' }];

/** A call of a program, and on which account. */
export interface Call {
  bin: string;
  args: readonly string[];
  cwd: string | undefined;
  root: string;
  configDirSet: boolean;
}

export interface Fake {
  home: string;
  agents?: Record<string, readonly object[]>; // by config folder, what `claude agents --json` prints there
  bg?: (args: readonly string[], opts: RunOptions, root: string) => Ran;
  logs?: string;
  version?: string | null;
  auth?: { code: number; stdout: string; stderr?: string };
}

/**
 * A fake `exec` for a context. Every call is recorded with its config folder, but for the version and
 * sign-in checks, which are in `checks`.
 */
export function fakeExec({
  home,
  agents = {},
  bg,
  logs = '',
  version = '2.1.358 (Claude Code)',
  auth = { code: 0, stdout: '{"loggedIn":true}' },
}: Fake): { exec: Exec; calls: Call[]; checks: Call[] } {
  const calls: Call[] = [];
  const checks: Call[] = [];
  const said = (stdout: string): Ran => ({ code: 0, stdout, stderr: '' });
  const exec: Exec = (bin, args, opts = {}) => {
    const root = opts.env?.CLAUDE_CONFIG_DIR ?? path.join(home, '.claude');
    const call = { bin, args, cwd: opts.cwd, root, configDirSet: 'CLAUDE_CONFIG_DIR' in (opts.env ?? {}) };
    const [verb, id] = args;
    if (verb === '--version' || verb === 'auth') {
      checks.push(call);
      if (verb === 'auth') return { stderr: '', ...auth };
      if (version === null) return { code: 1, stdout: '', stderr: 'spawnSync claude ENOENT', missing: true };
      return said(`${version}\n`);
    }
    calls.push(call);
    if (verb === 'agents') return said(JSON.stringify(agents[root] ?? []));
    if (verb === '--bg') return bg ? bg(args, opts, root) : said('backgrounded · abcd1234 · fresh\n');
    if (verb === 'logs') return said(logs);
    if (verb === 'stop' || verb === 'respawn') return said(`${verb}ped ${id}\n`);
    return { code: 1, stdout: '', stderr: `unexpected ${bin} ${args.join(' ')}` };
  };
  return { exec, calls, checks };
}

/** The parts of a context that a test chooses itself. */
export interface Chosen {
  exec?: Exec;
  live?: readonly number[]; // the pids that are alive
  platform?: NodeJS.Platform;
  env?: Env;
  uptime?: number;
  now?: () => number;
  config?: object;
}

/** What a test replaces of a context, as an object that it may change before it uses it. */
export type FakeHost = { -readonly [K in keyof HostDeps]: HostDeps[K] } & { home: string; env: Env };

/**
 * What a test replaces of a context (src/host/context.ts): a fake home, on Linux unless told otherwise or on Windows, with given live pids.
 * Without a `config` the config file in that home counts, which is none unless a test writes it.
 */
export function hostDeps(
  home: string,
  { exec, live = [], platform = PLATFORM, env = {}, uptime = 1e6, now = Date.now, config }: Chosen = {},
): FakeHost {
  const alive = new Set<number | null>(live);
  return {
    home,
    platform,
    config,
    env: { PATH: '/usr/bin', AGENTS_CLAUDE_BIN: 'claude', AGENTS_STATE_DIR: path.join(home, 'state'), ...env },
    exec,
    isLive: (pid) => alive.has(pid),
    uptime: () => uptime,
    now,
  };
}

/** What a command line did: its exit status, what it printed, and the failure it ended with. */
export interface Outcome {
  code: number;
  stdout: string;
  error: Failure | null;
}

// What each command line printed, also when two run at the same time.
const printed = new AsyncLocalStorage<string[]>();

/** Run the CLI with this host faked. `chunks` gets what it prints while it runs. */
export function cli(
  argv: readonly string[],
  deps: Parameters<typeof main>[1],
  chunks: string[] = [],
): Promise<Outcome> {
  setOutput((s) => printed.getStore()?.push(s));
  return printed.run(chunks, async () => {
    try {
      const code = await main(argv, { env: {}, ...deps });
      return { code, stdout: chunks.join(''), error: null };
    } catch (e) {
      const error = Failure.from(e);
      return { code: error.exit, stdout: chunks.join(''), error };
    }
  });
}

/** A session's row as another host answers with it: one that runs there in the background, but for what `over` says. */
export function row(over: Partial<Row> = {}): Row {
  return {
    account: 'default',
    harness: 'claude',
    id: 'dev00001',
    sessionId: 'dev00001-full',
    name: 'dev-one',
    key: null,
    kind: 'background',
    origin: over.kind === 'interactive' ? 'unknown' : 'background',
    running: true,
    pid: null,
    status: 'idle',
    state: 'done',
    waitingFor: null,
    needs: null,
    cwd: '/home/sam/x',
    startedAt: null,
    rc: false,
    link: null,
    job: null,
    class: 'running',
    heldElsewhere: false,
    sleep: null,
    rest: null,
    since: null,
    formerKey: null,
    found: false,
    wontOpen: null,
    elsewhere: [],
    can: abilities(),
    direct: [],
    ask: null,
    ...over,
  };
}

/** A request as it arrives at another host: any of the keys that some operation takes. */
export interface Arrived {
  op: string;
  query: string;
  account?: string;
  prompt?: string;
  message: Message;
  [key: string]: unknown;
}

export interface SshCall {
  alias: string;
  command: string;
  input: string;
  timeoutMs: number;
  req: Arrived;
}

/** The request in the command that ssh is given. */
export function requestIn(command: string): Arrived {
  return JSON.parse(Buffer.from(/ - ([A-Za-z0-9+/=]+);/.exec(command)?.[1] ?? '', 'base64').toString('utf8'));
}

/** A stub ssh: each destination answers a request with `answers[destination](request)`, or is unreachable. */
export function stubSsh(answers: Partial<Record<string, (req: Arrived) => unknown>> = {}): {
  ssh: Ssh;
  calls: SshCall[];
} {
  const calls: SshCall[] = [];
  const ssh: Ssh = async (alias, command, input, timeoutMs) => {
    const req = requestIn(command);
    calls.push({ alias, command, input, timeoutMs, req });
    const answer = answers[alias];
    if (!answer)
      return { code: 255, stdout: '', stderr: `ssh: connect to host ${alias} port 22: Connection timed out` };
    return { code: 0, stdout: `\n${JSON.stringify(await answer(req))}\n`, stderr: '' };
  };
  return { ssh, calls };
}
