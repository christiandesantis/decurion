'use strict';

/** One command line from start to exit status. */

const { usage } = require('../util/errors');
const { context } = require('../host/context');
const { thisHost } = require('../reach');
const { newSession, open, trust } = require('./commands/open');
const { ls, agentView, check, watchSessions } = require('./commands/overview');
const { peek, read, search, summary, wait } = require('./commands/read');
const { mark, send, stop, wake } = require('./commands/steer');
const { boot, service, snapshot, showVersion } = require('./commands/upkeep');
const { parse } = require('./args');
const { HELP } = require('./help');
const { out } = require('./output');
const { defaultSpawn } = require('./terminal');

const EXIT = {
  usage: 2,
  ambiguous: 2,
  config: 2,
  unreachable: 3,
  refused: 4,
  untrusted: 4,
  'not-found': 5,
  'claude-missing': 6,
  'claude-old': 6,
  'claude-login': 6,
};

const COMMANDS = {
  ls,
  list: ls,
  check,
  watch: watchSessions,
  new: newSession,
  trust,
  open,
  attach: open,
  stop,
  peek,
  summary,
  search,
  read,
  wait,
  send,
  wake,
  park: (parsed, deps) => mark(parsed, deps, 'parked'),
  done: (parsed, deps) => mark(parsed, deps, 'done'),
  service,
  snapshot,
  boot,
  version: showVersion,
};

/**
 * Run one command line.
 * @param {string[]} argv
 * @param {{ here?: string, ssh?: Function, hostDeps?: object, spawn?: Function, cwd?: string, tty?: boolean, ask?: Function, env?: object, now?: Function, stdin?: string, wait?: Function, lookup?: Function }} [deps] what tests replace; `hostDeps` goes to lib/host
 * @returns {Promise<number>} the exit status
 * @throws {Error} with the `exit` status and `code` of what went wrong
 */
async function main(argv, deps = {}) {
  try {
    return await dispatch(argv, deps);
  } catch (e) {
    if (!e.exit) e.exit = EXIT[e.code] || 1;
    throw e;
  }
}

async function dispatch(argv, deps) {
  // Help and the version answer whatever the config file holds.
  const end = argv.indexOf('--');
  const flags = end < 0 ? argv : argv.slice(0, end);
  if (argv[0] === 'help' || flags.includes('--help') || flags.includes('-h')) {
    out(`${HELP}\n`);
    return 0;
  }
  if (argv[0] === 'version' || flags.includes('--version') || flags.includes('-v'))
    return showVersion({ opts: { json: flags.includes('--json') } });
  const { config, platform } = context(deps.hostDeps);
  const parsed = parse(argv, { hostFlags: config.hosts.map((h) => h.flag).filter(Boolean) });
  const d = {
    spawn: defaultSpawn,
    cwd: process.cwd(),
    ...deps,
    platform,
    hosts: config.hosts,
    here: deps.here || thisHost(config.hosts),
  };
  if (!parsed.cmd) return agentView(parsed, d);
  if (!Object.hasOwn(COMMANDS, parsed.cmd)) throw usage(`unknown command "${parsed.cmd}"; run agents help`);
  return COMMANDS[parsed.cmd](parsed, d);
}

module.exports = { main };
