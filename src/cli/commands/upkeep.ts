/** The machine: service, snapshot, boot, version. */

import dns from 'node:dns';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import * as harness from '../../harness/index.ts';
import { readJson } from '../../util/files.ts';
import { fields, text } from '../../util/unknown.ts';
import { partOf } from '../../util/programs.ts';
import { usage } from '../../util/errors.ts';
import { context } from '../../host/context.ts';
import { handle } from '../../host/index.ts';
import { pickHost } from '../../reach/index.ts';
import type { CommandLine } from '../args.ts';
import type { Deps } from '../deps.ts';
import { emit } from '../output.ts';
import * as json from '../../output/json.ts';
import type { VersionAnswer } from '../../output/schema.ts';
import * as view from '../../output/text.ts';
import * as services from '../../service/index.ts';

const VERSION =
  text(fields(readJson(fileURLToPath(new URL('../../../package.json', import.meta.url))))['version']) ?? '';
const AGENTS = partOf(import.meta.url, '../../agents'); // what the service files run
const NETWORK_WAIT_MS = 90000; // how long boot waits for the network before respawning anyway

export async function service(parsed: CommandLine, deps: Deps): Promise<number> {
  const verb = parsed.positional[0] || 'status';
  if (pickHost(parsed.opts, deps)) throw usage('agents service works on this host only; run it on the other one');
  const h = context(deps.hostDeps);
  const dryRun = parsed.opts.dryRun ?? false;
  let r: services.Installed | services.Uninstalled | services.Status;
  if (verb === 'install') r = services.install(h, { script: AGENTS, dryRun });
  else if (verb === 'uninstall') r = services.uninstall(h, { dryRun });
  else if (verb === 'status') r = services.status(h);
  else throw usage(`unknown service command "${verb}"; agents service install | uninstall | status`);
  emit(parsed.opts, view.serviceView(r), json.answer(r));
  return 0;
}

export async function snapshot(parsed: CommandLine, deps: Deps): Promise<number> {
  const r = await handle({ op: 'snapshot' }, deps.hostDeps);
  for (const l of r.lifecycle)
    if (l.error)
      process.stderr.write(
        `agents: supervisor log not recorded${l.account ? ` for the ${l.account} account` : ''}: ${l.error}\n`,
      );
  for (const e of r.autoDone.errors)
    process.stderr.write(`agents: auto-done failed on the ${e.account} account: ${e.error}\n`);
  const n = r.autoDone.marked.length;
  const marked = n ? `; marked ${n} session${n === 1 ? '' : 's'} done (asleep over ${r.autoDone.afterDays} days)` : '';
  emit(
    parsed.opts,
    `${r.saved ? `saved ${r.count} running background session${r.count === 1 ? '' : 's'} to ${r.file}` : `not saved: ${r.reason}`}${marked}`,
    json.answer(r),
  );
  return 0;
}

/**
 * Wait, up to a limit, until claude.ai resolves: at boot the network may come up after the
 * user manager, and a session respawned before it may never connect its Remote Control.
 * Carries on when the time is up.
 */
async function waitForNetwork(deps: Deps, limitMs = NETWORK_WAIT_MS): Promise<boolean> {
  const lookup = deps.lookup ?? ((name: string) => dns.promises.lookup(name));
  const until = Date.now() + limitMs;
  for (;;) {
    try {
      await lookup(harness.NETWORK_NAME);
      return true;
    } catch {
      if (Date.now() >= until) return false;
      await setTimeout(2000);
    }
  }
}

export async function boot(parsed: CommandLine, deps: Deps): Promise<number> {
  if (!parsed.opts.dryRun) await waitForNetwork(deps);
  const r = await handle({ op: 'boot', dryRun: parsed.opts.dryRun ?? false }, deps.hostDeps);
  emit(parsed.opts, view.bootView(r), json.answer(r));
  return r.plan.some((p) => p.result?.startsWith('failed')) ? 1 : 0;
}

export function showVersion({ opts }: Pick<CommandLine, 'opts'>): number {
  const answer: VersionAnswer = json.answer({ version: VERSION, minimumClaudeCode: harness.MIN_CLAUDE });
  emit(opts, VERSION, answer);
  return 0;
}
