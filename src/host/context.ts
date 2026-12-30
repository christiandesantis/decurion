/**
 * What every other file here gets as `h`: this host's home, config and state folder, and how to
 * run things on it.
 */

import os from 'node:os';

import path from 'node:path';

import { findPrograms, liveCheck, type Machine } from '../harness/index.ts';
import { sleep } from '../util/files.ts';
import { runProgram, spawnDetached } from '../util/programs.ts';
import { checkConfig, DEFAULT_ACCOUNT, loadConfig, statePath, type Config } from './config.ts';

export interface Host extends Machine {
  readonly config: Config;
  readonly stateDir: string;
  readonly stateName: (account: string) => string; // what an account is called in there
  readonly uptime: () => number; // seconds
  readonly spawnDetached: typeof spawnDetached;
  readonly uid: number; // the user, as launchd and loginctl want it
  readonly only: readonly string[] | null; // the accounts it knows of, for one who may see no other; null for all
}

/** What a test replaces. `config` is a config as its file has it, to use instead of the file. */
export type HostDeps = { [K in Exclude<keyof Host, 'config'>]?: Host[K] | undefined } & { config?: unknown };

/**
 * Where this host keeps things, and how to run commands on it. A non-interactive ssh shell often has a
 * short PATH, so `claude` is also looked for where its installers put it; AGENTS_CLAUDE_BIN, or
 * `claude` in the config, names it outright.
 */
export function context(deps: HostDeps = {}): Host {
  const home = deps.home ?? os.homedir();
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const exec = deps.exec ?? runProgram;
  const config = deps.config ? checkConfig(deps.config, home) : loadConfig(home, env, platform);
  const stateDir = statePath(home, env, platform);
  // The usual account keeps its own name there when the config calls it something else, so that its marks stay.
  const stateName = (account: string) => (account === config.defaultAccount ? DEFAULT_ACCOUNT : account);
  return {
    home,
    platform,
    env,
    exec,
    config,
    programs: findPrograms(home, env, platform, config),
    stateDir,
    stateName,
    recordFile: (kind, account) => path.join(stateDir, kind, `${stateName(account)}.json`),
    isLive: deps.isLive ?? liveCheck(platform, exec, env),
    // Except on Linux, the check caches one process table; waiting for a process to end needs a fresh look each time.
    isLiveNow: deps.isLive ?? ((pid) => liveCheck(platform, exec, env)(pid)),
    now: deps.now ?? Date.now,
    uptime: deps.uptime ?? os.uptime,
    sleep: deps.sleep ?? sleep,
    spawnDetached: deps.spawnDetached ?? spawnDetached,
    only: deps.only ?? null,
    uid: deps.uid ?? process.getuid?.() ?? -1,
  };
}
