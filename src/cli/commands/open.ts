/** Starting and opening: new, trust, open. */

import * as harness from '../../harness/index.ts';
import { Failure, usage } from '../../util/errors.ts';
import { commandLine, quote, shq } from '../../util/text.ts';
import { notOurs } from '../../host/find.ts';
import type { Request } from '../../host/protocol.ts';
import { fanOut, hostFlag, hostOrder, pickHost, run } from '../../reach/index.ts';
import { onAccount } from './overview.ts';
import type { CommandLine, Options } from '../args.ts';
import type { Deps } from '../deps.ts';
import { emit, out } from '../output.ts';
import { fail, findTarget, placeRequest, type Found } from '../target.ts';
import { harnessArgv, defaultAsk, interactive } from '../terminal.ts';
import * as json from '../../output/json.ts';
import type { OpenAnswer, TrustAnswer } from '../../output/schema.ts';
import * as view from '../../output/text.ts';

/**
 * The first prompt of a session started `--from` another: it points at the earlier session's
 * handoff, with the caller's own words first when given. Refused when there is neither.
 */
function fromPrompt(src: Found, handoff: string | null, text: string): string {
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

/** The session that a new one carries on from, and where that makes it start. */
async function carryOn(name: string, text: string, opts: Options, deps: Deps) {
  if (opts.project !== undefined || opts.path !== undefined)
    throw usage("--from starts in the earlier session's folder; give no --project or --path");
  const src = await findTarget(name, opts, deps);
  const { session: s } = src;
  if (s.kind !== 'background' || s.found)
    throw new Failure(`${s.name ?? s.sessionId} is not a background session; --from takes a parked one`, 'refused');
  if (!s.cwd) throw new Failure(`${s.name ?? s.id} has no folder on record`, 'refused');
  const from = { id: s.id, name: s.name, handoff: s.sleep?.mark?.handoff ?? null };
  const prompt = fromPrompt(src, from.handoff, text);
  return { from, target: src.host, place: { account: src.root.account, path: s.cwd }, prompt };
}

export async function newSession(parsed: CommandLine, deps: Deps): Promise<number> {
  const { opts, positional, after } = parsed;
  if (positional.length && after.length)
    throw usage('give the prompt once: as the bare words, or after -- when it starts with a dash');
  if (opts.remoteControl && opts.noRemoteControl) throw usage('give --remote-control or --no-remote-control, not both');
  const text = (after.length ? after : positional).join(' ');
  const { from, target, place, prompt } =
    opts.from === undefined
      ? { from: null, ...placeRequest(opts, deps), prompt: text || undefined }
      : await carryOn(opts.from, text, opts, deps);
  const { name, worktree, model, effort } = opts;
  const remoteControl = opts.remoteControl ?? (opts.noRemoteControl ? false : undefined);
  const req: Request<'start'> = { ...place, op: 'start', prompt, name, worktree, model, effort, remoteControl };
  const res = await run(target, req, deps);
  if (!res.ok) throw fail(res, target, deps);
  const notes = [...res.result.notes];
  if (from) notes.push(`from ${from.name ?? from.id} (${from.id})${from.handoff ? `, handoff ${from.handoff}` : ''}`);
  const r: json.Begun = { ...res.result, host: target, hostFlag: hostFlag(target, deps), from, notes };
  emit(opts, view.startView(r), json.newJson(r));
  return 0;
}

/**
 * `trust`: open Claude Code in a folder it does not trust yet, so the person at this terminal
 * can answer its trust question. Never answers it, and never writes the trust itself.
 */
export async function trust(parsed: CommandLine, deps: Deps): Promise<number> {
  const { opts } = parsed;
  const { target, place } = placeRequest(opts, deps);
  const here = target === deps.here;
  const ask = async () => {
    const res = await run(target, { op: 'trustPlan', ...place }, deps);
    if (!res.ok) throw fail(res, target, deps);
    return res.result;
  };
  const { dir, account, trusted, root, program } = await ask();
  const where = `${dir} on the ${account} account`;
  const answered = (argv: string[] | null): TrustAnswer => json.answer({ host: target, dir, account, trusted, argv });
  if (trusted) {
    emit(opts, `${where} is already trusted`, answered(null));
    return 0;
  }
  const argv = harnessArgv(target, root, program, [], deps, dir);
  if (opts.print || opts.json) {
    // Windows PowerShell has no &&.
    const cd =
      deps.platform === 'win32' ? `Set-Location -LiteralPath ${quote(dir, deps.platform)};` : `cd ${shq(dir)} &&`;
    const line = commandLine(argv, deps.platform);
    emit(opts, here ? `${cd} ${line}` : line, answered(argv));
    return 0;
  }
  if (!interactive(deps))
    throw new Failure('trust needs a person at a terminal; --print gives the command to run in one', 'refused');
  out(`Claude Code will ask whether you trust ${where}. Answer it, then leave with /exit.\n`);
  const [bin, ...args] = argv;
  await deps.spawn(bin, args, here ? { cwd: dir } : {});
  if (!(await ask()).trusted) throw new Failure(`${where} is still not trusted`, 'untrusted');
  out(`${where} is trusted now\n`);
  return 0;
}

/** Every background session on every host, numbered, and the one the person picks; null when they pick none. */
async function pickSession({ opts }: CommandLine, deps: Deps): Promise<Found | null> {
  const chosen = pickHost(opts, deps);
  const replies = await fanOut(chosen ? [chosen] : hostOrder(deps), { op: 'list' }, deps);
  const hosts = replies.map((h) => onAccount(h, opts.account));
  const [first, another] = hosts;
  if (first && !another && !first.ok) throw fail(first, first.host, deps);
  const rows = hosts.flatMap((h) => {
    if (!h.ok) return [];
    const { sessions, roots, program, home } = h.result;
    return sessions.flatMap((session) => {
      const root = roots.find((r) => r.account === session.account);
      const can = session.kind === 'background' && !session.wontOpen && !session.reported;
      return can && root && program !== undefined ? [{ host: h.host, session, root, program, home }] : [];
    });
  });
  const down = hosts.flatMap((h) =>
    h.ok ? [] : [`${h.host}: ${h.code === 'unreachable' ? 'unreachable' : 'failed'} (${h.error})`],
  );
  out(
    `${[rows.length ? view.pickView(rows) : 'no background sessions', ...(down.length ? ['', ...down] : [])].join('\n')}\n`,
  );
  if (!rows.length) return null;
  const text = (await (deps.ask ?? defaultAsk)(`open which (1-${rows.length}, Enter for none): `)).trim();
  if (!text) return null;
  const picked = /^\d+$/.test(text) ? rows[Number(text) - 1] : undefined;
  if (!picked) throw usage(`"${text}" is not a number from 1 to ${rows.length}`);
  return picked;
}

/**
 * `open`: attach to a background session in this terminal. `--print` (and `--json`) give the
 * program and arguments instead, for another program to run in a terminal of its own.
 */
export async function open(parsed: CommandLine, deps: Deps): Promise<number> {
  const { opts } = parsed;
  const [query] = parsed.positional;
  const print = opts.print ?? opts.json ?? false;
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
  const why = notOurs(s) ?? (s.wontOpen && `${s.name ?? s.id} ${s.wontOpen}`);
  if (why || s.id === null)
    throw new Failure(`refused: ${why}, on ${t.host}; only background sessions can be attached to`, 'refused');
  const argv = harnessArgv(t.host, t.root, t.program, harness.attachArgs(s.id), deps);
  if (print) {
    const answer: OpenAnswer = json.answer({ host: t.host, session: json.sessionOf(t.host, s), argv });
    emit(opts, commandLine(argv, deps.platform), answer);
    return 0;
  }
  // Opening a parked or done session wakes it, so its mark stops counting.
  if (!s.running && s.sleep?.mark && !s.sleep.mark.wokenAt)
    await run(t.host, { op: 'markWoken', account: t.root.account, id: s.id }, deps);
  const [bin, ...args] = argv;
  return deps.spawn(bin, args);
}
