'use strict';

/** The machine: service, snapshot, boot, version. */

const dns = require('node:dns');
const path = require('node:path');

const harness = require('../../harness');
const { usage } = require('../../util/errors');
const { context } = require('../../host/context');
const { handle } = require('../../host');
const { pickHost } = require('../../reach');
const { emit } = require('../output');
const json = require('../../output/json');
const view = require('../../output/text');
const services = require('../../service');
const { version } = require('../../../package.json');

const AGENTS = path.join(__dirname, '..', '..', '..', 'agents.js'); // what the service files run
const NETWORK_WAIT_MS = 90000; // how long boot waits for the network before respawning anyway

async function service(parsed, deps) {
  const verb = parsed.positional[0] || 'status';
  if (pickHost(parsed.opts, deps)) throw usage('agents service works on this host only; run it on the other one');
  const h = context(deps.hostDeps);
  const dryRun = Boolean(parsed.opts.dryRun);
  let r;
  if (verb === 'install') r = services.install(h, { script: AGENTS, dryRun });
  else if (verb === 'uninstall') r = services.uninstall(h, { dryRun });
  else if (verb === 'status') r = services.status(h);
  else throw usage(`unknown service command "${verb}"; agents service install | uninstall | status`);
  emit(parsed.opts, view.serviceView(r), json.answer(r));
  return 0;
}

async function snapshot(parsed, deps) {
  const r = handle({ op: 'snapshot' }, deps.hostDeps);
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
async function waitForNetwork(deps, limitMs = NETWORK_WAIT_MS) {
  const lookup = deps.lookup || ((name) => dns.promises.lookup(name));
  const until = Date.now() + limitMs;
  for (;;) {
    try {
      await lookup(harness.NETWORK_NAME);
      return true;
    } catch {
      if (Date.now() >= until) return false;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

async function boot(parsed, deps) {
  if (!parsed.opts.dryRun) await waitForNetwork(deps);
  const r = handle({ op: 'boot', dryRun: Boolean(parsed.opts.dryRun) }, deps.hostDeps);
  emit(parsed.opts, view.bootView(r), json.answer(r));
  return r.plan.some((p) => p.result && p.result.startsWith('failed')) ? 1 : 0;
}

function showVersion(parsed) {
  emit(parsed.opts, version, json.answer({ version, minimumClaudeCode: harness.MIN_CLAUDE }));
  return 0;
}

module.exports = { service, snapshot, boot, showVersion };
