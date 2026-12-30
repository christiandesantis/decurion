'use strict';

/** Starting and opening: new, trust, open. */

const harness = require('../../harness');
const { Failure, usage } = require('../../util/errors');
const { commandLine, quote, shq } = require('../../util/text');
const { notOurs } = require('../../host/find');
const { fanOut, hostFlag, hostOrder, pickHost, run } = require('../../reach');
const { onAccount } = require('./overview');
const { emit, out } = require('../output');
const { fail, findTarget, placeRequest } = require('../target');
const { harnessArgv, defaultAsk, interactive } = require('../terminal');
const json = require('../../output/json');
const view = require('../../output/text');

/**
 * The first prompt of a session started `--from` another: it points at the earlier session's
 * handoff, with the caller's own words first when given. Refused when there is neither.
 */
function fromPrompt(src, handoff, text) {
  const who = `${src.session.name || 'the earlier session'} (${src.session.id})`;
  if (!handoff && !text)
    throw new Failure(
      `${who} on ${src.host} has no handoff; park it with one (agents park --handoff PATH), or give a prompt`,
      'refused',
    );
  if (!handoff) return text;
  if (!text)
    return `Read the handoff at ${handoff}, written by the earlier session ${who} when it was parked, and carry on from where it left off.`;
  return `${text}\n\nThe handoff from the earlier session ${who} is at ${handoff}; read it first.`;
}

async function newSession(parsed, deps) {
  const { opts, positional, after } = parsed;
  if (positional.length && after.length)
    throw usage('give the prompt once: as the bare words, or after -- when it starts with a dash');
  if (opts.remoteControl && opts.noRemoteControl) throw usage('give --remote-control or --no-remote-control, not both');
  const text = after.length ? after.join(' ') : positional.join(' ');
  let place;
  let from = null;
  if (opts.from !== undefined) {
    if (opts.project !== undefined || opts.path !== undefined)
      throw usage("--from starts in the earlier session's folder; give no --project or --path");
    const src = await findTarget(String(opts.from), opts, deps);
    if (src.session.kind !== 'background' || src.session.found)
      throw new Failure(
        `${src.session.name || src.session.sessionId} is not a background session; --from takes a parked one`,
        'refused',
      );
    if (!src.session.cwd) throw new Failure(`${src.session.name || src.session.id} has no folder on record`, 'refused');
    const mark = src.session.sleep && src.session.sleep.mark;
    from = { id: src.session.id, name: src.session.name, handoff: (mark && mark.handoff) || null };
    place = {
      target: src.host,
      req: { account: src.root.account, path: src.session.cwd, prompt: fromPrompt(src, from.handoff, text) },
    };
  } else {
    place = placeRequest(opts, deps);
    place.req.prompt = text || undefined;
  }
  const { target, req } = place;
  Object.assign(req, { op: 'start', name: opts.name, worktree: opts.worktree, model: opts.model, effort: opts.effort });
  if (opts.remoteControl || opts.noRemoteControl) req.remoteControl = Boolean(opts.remoteControl);
  const res = await run(target, req, deps);
  if (!res.ok) throw fail(res, target === deps.here ? null : target);
  const r = { host: target, hostFlag: hostFlag(target, deps), from, ...res.result };
  if (from)
    r.notes = [
      ...r.notes,
      `from ${from.name || from.id} (${from.id})${from.handoff ? `, handoff ${from.handoff}` : ''}`,
    ];
  emit(opts, view.startView(r), json.newJson(r));
  return 0;
}

/**
 * `trust`: open Claude Code in a folder it does not trust yet, so the person at this terminal
 * can answer its trust question. Never answers it, and never writes the trust itself.
 */
async function trust(parsed, deps) {
  const { opts } = parsed;
  const { target, req } = placeRequest(opts, deps);
  const ask = async () => {
    const res = await run(target, { op: 'trustPlan', ...req }, deps);
    if (!res.ok) throw fail(res, target === deps.here ? null : target);
    return res.result;
  };
  const plan = await ask();
  const where = `${plan.dir} on the ${plan.account} account`;
  const argv = plan.trusted ? null : harnessArgv(target, plan.root, plan.program, [], deps, plan.dir);
  if (plan.trusted || opts.print || opts.json) {
    const line = plan.trusted ? `${where} is already trusted` : commandLine(argv, deps.platform);
    // Windows PowerShell has no &&.
    const cd =
      deps.platform === 'win32'
        ? `Set-Location -LiteralPath ${quote(plan.dir, deps.platform)};`
        : `cd ${shq(plan.dir)} &&`;
    emit(
      opts,
      target === deps.here && !plan.trusted ? `${cd} ${line}` : line,
      json.answer({ host: target, dir: plan.dir, account: plan.account, trusted: plan.trusted, argv }),
    );
    return 0;
  }
  if (!interactive(deps))
    throw new Failure('trust needs a person at a terminal; --print gives the command to run in one', 'refused');
  out(`Claude Code will ask whether you trust ${where}. Answer it, then leave with /exit.\n`);
  await deps.spawn(argv[0], argv.slice(1), target === deps.here ? { cwd: plan.dir } : {});
  if (!(await ask()).trusted) throw new Failure(`${where} is still not trusted`, 'untrusted');
  out(`${where} is trusted now\n`);
  return 0;
}

/** Every background session on every host, numbered, and the one the person picks; null when they pick none. */
async function pickSession(parsed, deps) {
  const chosen = pickHost(parsed.opts, deps);
  const hosts = (await fanOut(chosen ? [chosen] : hostOrder(deps), { op: 'list' }, deps)).map((h) =>
    onAccount(h, parsed.opts.account),
  );
  if (hosts.length === 1 && !hosts[0].ok) throw fail(hosts[0], hosts[0].host === deps.here ? null : hosts[0].host);
  const rows = hosts
    .filter((h) => h.ok)
    .flatMap((h) =>
      h.result.sessions
        .filter((s) => s.kind === 'background' && !s.wontOpen && !s.reported)
        .map((s) => ({
          host: h.host,
          session: s,
          root: h.result.roots.find((r) => r.account === s.account),
          program: h.result.program,
          home: h.result.home,
        })),
    );
  const down = hosts
    .filter((h) => !h.ok)
    .map((h) => `${h.host}: ${h.code === 'unreachable' ? 'unreachable' : 'failed'} (${h.error})`);
  out(
    `${[rows.length ? view.pickView(rows) : 'no background sessions', ...(down.length ? ['', ...down] : [])].join('\n')}\n`,
  );
  if (!rows.length) return null;
  const text = String(await (deps.ask || defaultAsk)(`open which (1-${rows.length}, Enter for none): `)).trim();
  if (!text) return null;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1 || n > rows.length)
    throw usage(`"${text}" is not a number from 1 to ${rows.length}`);
  return rows[n - 1];
}

/**
 * `open`: attach to a background session in this terminal. `--print` (and `--json`) give the
 * program and arguments instead, for another program to run in a terminal of its own.
 */
async function open(parsed, deps) {
  const { opts } = parsed;
  const query = parsed.positional[0];
  const print = Boolean(opts.print || opts.json);
  if (!query && print) throw usage('agents open <name|id> --print');
  if (!print && !interactive(deps))
    throw new Failure(
      `open needs a terminal; ${query ? `agents open ${quote(query, deps.platform)} --print gives the command to run in one` : 'see agents ls'}`,
      'refused',
    );
  const t = query ? await findTarget(query, opts, deps) : await pickSession(parsed, deps);
  if (!t) {
    out('nothing opened\n');
    return 0;
  }
  const s = t.session;
  const why = notOurs(s) || (s.wontOpen && `${s.name || s.id} ${s.wontOpen}`);
  if (why) throw new Failure(`refused: ${why}, on ${t.host}; only background sessions can be attached to`, 'refused');
  const argv = harnessArgv(t.host, t.root, t.program, harness.attachArgs(s.id), deps);
  if (print) {
    emit(
      opts,
      commandLine(argv, deps.platform),
      json.answer({ host: t.host, session: json.sessionOf(t.host, s), argv }),
    );
    return 0;
  }
  // Opening a parked or done session wakes it, so its mark stops counting.
  if (!s.running && s.sleep && s.sleep.mark && !s.sleep.mark.wokenAt)
    await run(t.host, { op: 'markWoken', account: t.root.account, id: s.id }, deps);
  return deps.spawn(argv[0], argv.slice(1));
}

module.exports = { newSession, trust, open };
