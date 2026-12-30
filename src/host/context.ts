'use strict';

/**
 * What every other file here gets as `h`: this host's home, config and state folder, and how to
 * run things on it.
 */

const os = require('node:os');

const harness = require('../harness');
const { sleep } = require('../util/files');
const { runProgram, spawnDetached } = require('../util/programs');
const { checkConfig, loadConfig, statePath } = require('./config');

/**
 * Where this host keeps things, and how to run commands on it. Every part can be replaced in tests.
 * `config` is a parsed config to use instead of the file. A non-interactive ssh shell often has a
 * short PATH, so `claude` is also looked for where its installers put it; AGENTS_CLAUDE_BIN, or
 * `claude` in the config, names it outright.
 * @param {{ home?: string, platform?: string, env?: object, config?: object, exec?: Function, isLive?: Function, now?: Function, uptime?: Function, sleep?: Function, spawnDetached?: Function }} [deps]
 */
function context(deps = {}) {
  const home = deps.home || os.homedir();
  const platform = deps.platform || process.platform;
  const env = deps.env || process.env;
  const exec = deps.exec || runProgram;
  const config = deps.config ? checkConfig(deps.config, home) : loadConfig(home, env, platform);
  return {
    home,
    platform,
    env,
    exec,
    config,
    program: harness.findProgram(home, env, platform, config.claude),
    stateDir: statePath(home, env, platform),
    isLive: deps.isLive || harness.liveCheck(platform, exec, env),
    // Except on Linux, the check caches one process table; waiting for a process to end needs a fresh look each time.
    isLiveNow: deps.isLive || ((pid) => harness.liveCheck(platform, exec, env)(pid)),
    now: deps.now || Date.now,
    uptime: deps.uptime || os.uptime,
    sleep: deps.sleep || sleep,
    spawnDetached: deps.spawnDetached || spawnDetached,
  };
}

module.exports = { context };
