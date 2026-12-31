/** One command line from start to exit status. */

import { Failure, usage } from '../util/errors.ts';
import { context } from '../host/context.ts';
import { thisHost } from '../reach/index.ts';
import { newSession, open, trust } from './commands/open.ts';
import { ls, agentView, check, watchSessions } from './commands/overview.ts';
import { peek, read, search, summary, wait } from './commands/read.ts';
import { answer, interrupt, mark, prompt, send, stop, take, wake } from './commands/steer.ts';
import { boot, service, snapshot, showVersion } from './commands/upkeep.ts';
import { parse, type CommandLine } from './args.ts';
import type { Deps } from './deps.ts';
import { HELP } from './help.ts';
import { out } from './output.ts';
import { defaultSpawn } from './terminal.ts';

type Command = (parsed: CommandLine, deps: Deps) => number | Promise<number>;

const COMMANDS: ReadonlyMap<string, Command> = new Map<string, Command>([
  ['ls', ls],
  ['list', ls],
  ['check', check],
  ['watch', watchSessions],
  ['new', newSession],
  ['trust', trust],
  ['open', open],
  ['attach', open],
  ['stop', stop],
  ['peek', peek],
  ['summary', summary],
  ['search', search],
  ['read', read],
  ['wait', wait],
  ['send', send],
  ['prompt', prompt],
  ['answer', answer],
  ['interrupt', interrupt],
  ['wake', wake],
  ['take', take],
  ['park', (parsed, deps) => mark(parsed, deps, 'parked')],
  ['done', (parsed, deps) => mark(parsed, deps, 'done')],
  ['service', service],
  ['snapshot', snapshot],
  ['boot', boot],
  ['version', showVersion],
]);

/**
 * Run one command line.
 * @param deps what tests replace; `hostDeps` goes to src/host
 * @returns the exit status
 * @throws {Failure} with the `code` and `exit` status of what went wrong
 */
export async function main(
  argv: readonly string[],
  deps: Partial<Omit<Deps, 'hosts' | 'platform'>> = {},
): Promise<number> {
  try {
    return await dispatch(argv, deps);
  } catch (e) {
    throw Failure.from(e);
  }
}

async function dispatch(argv: readonly string[], deps: Partial<Omit<Deps, 'hosts' | 'platform'>>): Promise<number> {
  // Help and the version answer whatever the config file holds.
  const end = argv.indexOf('--');
  const flags = end < 0 ? argv : argv.slice(0, end);
  if (argv[0] === 'help' || flags.includes('--help') || flags.includes('-h')) {
    out(`${HELP}\n`);
    return 0;
  }
  if (argv[0] === 'version' || flags.includes('--version') || flags.includes('-v'))
    return showVersion({ opts: flags.includes('--json') ? { json: true } : {} });
  const { config, platform } = context(deps.hostDeps);
  const { hosts } = config;
  const parsed = parse(argv, { hostFlags: hosts.flatMap((h) => h.flag ?? []) });
  const d: Deps = {
    ...deps,
    spawn: deps.spawn ?? defaultSpawn,
    cwd: deps.cwd ?? process.cwd(),
    platform,
    hosts,
    here: deps.here ?? thisHost(hosts),
  };
  if (parsed.cmd === null) return agentView(parsed, d);
  const command = COMMANDS.get(parsed.cmd);
  if (!command) throw usage(`unknown command "${parsed.cmd}"; run agents help`);
  return command(parsed, d);
}
