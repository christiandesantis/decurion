/** Plain-text output of `agents`: tables and short reports, no colour and no symbols. */

import { originText, refOf, shortRef } from '../host/find.ts';
import type { Mark, Reason } from '../harness/index.ts';
import type { Answers, Match, Row } from '../host/protocol.ts';
import { unfinished as isUnfinished } from '../host/state.ts';
import type { HostReply } from '../reach/index.ts';
import type { Broken, Installed, Status, Uninstalled } from '../service/index.ts';
import type { Begun, Checked, Marked, On, Sent, TakenOn } from './json.ts';
import type { Activity } from './schema.ts';
import { toMs } from '../util/text.ts';

const LINGER_NOTE =
  'note: your user services start at login, not at boot; to start them at boot run: loginctl enable-linger';

/** A session with the name of its host. */
export type HostRow = Row & { host: string };

/** The sessions as `ls` shows them, and what it leaves out. */
export interface Arranged {
  rows: HostRow[];
  unfinished: number;
  hiddenDone: number;
}

function short(p: string | null, home?: string | null): string {
  if (!p) return '';
  return home && (p === home || p.startsWith(`${home}/`) || p.startsWith(`${home}\\`)) ? `~${p.slice(home.length)}` : p;
}

/** A length of time in one unit: minutes under an hour, hours under two days, then days. */
export function ago(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60000));
  if (m < 60) return `${m}m`;
  if (m < 48 * 60) return `${Math.floor(m / 60)}h`;
  return `${Math.floor(m / 1440)}d`;
}

/** How long a sleeping session has slept, or null when that is not known. */
function slept(s: Row, now: number): string | null {
  const since = toMs(s.rest?.since ?? s.sleep?.since);
  return Number.isFinite(since) ? ago(now - since) : null;
}

const LONG_IDLE_MS = 60 * 60000; // from here on it is worth saying for how long

// How a conversation ended, after "ended 3h ago"; nothing where nothing says it.
const ENDED: Partial<Record<Reason, string>> = {
  restart: ', by a restart',
  interrupted: ', in the middle of a turn',
  asked: ', with a question open',
  stopped: ', after its turn was stopped',
};

/**
 * One status word: what a running session is doing, or, for a background one that is not
 * running, its class: how long it has slept and its own claim, or its mark.
 */
export function statusText(s: Row, now = Date.now()): string {
  if (s.found && s.rest?.state !== 'asleep')
    return `ended${slept(s, now) ? ` ${slept(s, now)} ago` : ''}${(s.rest && ENDED[s.rest.why]) ?? ''}`;
  if (!s.running && s.heldElsewhere) return 'open elsewhere (same conversation)';
  if (!s.running && s.sleep) {
    const d = slept(s, now);
    if (s.class === 'parked' || s.class === 'done')
      return `${s.class}${s.sleep.mark?.auto ? ' (auto)' : ''}${d ? ` ${d} ago` : ''}`;
    return `asleep${d ? ` ${d}` : ''}, ${s.sleep.claim}`;
  }
  if (!s.running) return s.state === 'stopped' ? 'stopped' : `stopped (${s.state || 'unknown'})`;
  if (s.status === 'waiting' && s.waitingFor) return `waiting: ${s.waitingFor}`;
  const idle = s.status === 'idle' ? now - toMs(s.since) : NaN;
  const status = idle >= LONG_IDLE_MS ? `idle ${ago(idle)}` : s.status;
  const parts = [status, s.kind === 'background' && s.state && s.state !== s.status ? s.state : null].filter(Boolean);
  return parts.join(', ') || '-';
}

function table(cells: readonly string[][], headers: readonly string[]): string {
  const rows = cells.map((r) => r.map((c) => c.replace(/[\t\n]+/g, ' '))); // a line of the table is one session
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]?.length ?? 0)));
  const fmt = (r: readonly string[]) =>
    r
      .map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i] ?? 0)))
      .join('  ')
      .replace(/\s+$/, '');
  return [fmt(headers), ...rows.map(fmt)].join('\n');
}

/**
 * The order `ls` shows: the possibly unfinished sessions first (every class of a sleeping
 * background session but parked and done), the most recently asleep first, then the rest as
 * listed. Done sessions are left out unless `all`; with `unfinished` only the first part.
 */
export function arrange(sessions: readonly HostRow[], { all = false, unfinished = false } = {}): Arranged {
  const since = (s: HostRow) => toMs(s.sleep?.since) || 0;
  const open = sessions.filter(isUnfinished).sort((a, b) => since(b) - since(a));
  if (unfinished) return { rows: open, unfinished: open.length, hiddenDone: 0 };
  const rest = sessions.filter((s) => !isUnfinished(s) && (all || s.class !== 'done'));
  return {
    rows: [...open, ...rest],
    unfinished: open.length,
    hiddenDone: all ? 0 : sessions.filter((s) => s.class === 'done').length,
  };
}

/** A line per host that did not answer, that only reports, or that answered with an account that failed. */
function hostNotes(hosts: readonly HostReply<'list'>[], now: number): string[] {
  const notes: string[] = [];
  for (const h of hosts) {
    if (h.ok && h.result.reportedAt)
      notes.push(`${h.host}: as it reported ${ago(now - Date.parse(h.result.reportedAt))} ago`);
    else if (!h.ok && h.away && h.code === 'unreachable') notes.push(`${h.host}: away`);
    else if (!h.ok) notes.push(`${h.host}: ${h.code === 'unreachable' ? 'unreachable' : 'failed'} (${h.error})`);
    else for (const e of h.result.errors) notes.push(`${h.host}: ${e.account} account: ${e.error}`);
  }
  return notes;
}

/** A table whose HOST and ACCOUNT columns, the first two, show only when there is more than one to tell apart. */
function sessionTable(hosts: readonly HostReply<'list'>[], rows: readonly string[][], headers: string[]): string {
  const accounts = new Set(hosts.filter((h) => h.ok).flatMap((h) => h.result.roots.map((r) => r.account)));
  const keep = [hosts.length > 1, accounts.size > 1];
  const shown = (r: readonly string[]) => r.filter((_, i) => i > 1 || keep[i]);
  return table(rows.map(shown), shown(headers));
}

/**
 * The merged `ls` table: one row per session in the order arrange gives, then what is hidden
 * and a line per host that did not answer.
 */
export function listView(
  hosts: readonly HostReply<'list'>[],
  arranged: Arranged,
  now = Date.now(),
  broken: Broken | null = null,
): string {
  const home = Object.fromEntries(hosts.filter((h) => h.ok).map((h) => [h.host, h.result.home]));
  const rows = arranged.rows.map((s) => [
    s.host,
    s.account,
    s.name || '(unnamed)',
    shortRef(s),
    statusText(s, now),
    originText(s),
    short(s.cwd, home[s.host]),
  ]);
  const lines = [
    rows.length
      ? sessionTable(hosts, rows, ['HOST', 'ACCOUNT', 'NAME', 'ID', 'STATUS', 'KIND', 'FOLDER'])
      : 'no sessions',
  ];
  const tail = [];
  if (arranged.unfinished)
    tail.push(
      `${arranged.unfinished} possibly unfinished, listed first: agents wake <name> wakes one; agents park or agents done marks it`,
    );
  if (arranged.hiddenDone) tail.push(`${arranged.hiddenDone} marked done, hidden; --all shows them`);
  if (arranged.rows.some((s) => s.can.take))
    tail.push('agents take <name> goes on in the background with one that has ended');
  const notes = [
    ...hostNotes(hosts, now),
    ...(broken
      ? [
          `${broken.name} runs ${broken.script}, which is gone, so nothing brings sessions back after a reboot; to put that right: agents service install`,
        ]
      : []),
  ];
  if (tail.length) lines.push('', ...tail);
  if (notes.length) lines.push('', ...notes);
  return lines.join('\n');
}

/** `ls --unfinished`: only the possibly unfinished sessions, with how long each has slept and its claim. */
export function unfinishedView(hosts: readonly HostReply<'list'>[], arranged: Arranged, now = Date.now()): string {
  const home = Object.fromEntries(hosts.filter((h) => h.ok).map((h) => [h.host, h.result.home]));
  const rows = arranged.rows.map((s) => [
    s.host,
    s.account,
    s.name || '(unnamed)',
    s.id ?? '',
    slept(s, now) ?? '?',
    s.sleep?.claim ?? '',
    short(s.cwd, home[s.host]),
  ]);
  const lines = [
    rows.length
      ? sessionTable(hosts, rows, ['HOST', 'ACCOUNT', 'NAME', 'ID', 'ASLEEP', 'CLAIM', 'FOLDER'])
      : 'no possibly unfinished sessions',
  ];
  const notes = hostNotes(hosts, now);
  if (notes.length) lines.push('', ...notes);
  return lines.join('\n');
}

/** `check`: a line for each host, and one for each of its accounts. */
export function checkView(hosts: readonly Checked[], now = Date.now()): string {
  const width = Math.max(...hosts.map((h) => h.host.length));
  const line = (first: string, rest: string) => `${first.padEnd(width)}  ${rest}`;
  return hosts
    .flatMap((h) => {
      if (!h.ok)
        return [
          line(
            h.host,
            h.away && h.code === 'unreachable'
              ? 'away'
              : `${h.code === 'unreachable' ? 'unreachable' : 'failed'} (${h.error})`,
          ),
        ];
      if ('reportedAt' in h.result)
        return [line(h.host, `only reports, last ${ago(now - Date.parse(h.result.reportedAt))} ago`)];
      const { harnesses, accounts, config } = h.result;
      const [first, ...others] = harnesses.map((x) =>
        x.problem
          ? `${x.name}: ${x.problem}`
          : `${x.name} ${x.version || '(version unknown)'} at ${x.program}${x.preview ? ` (${x.preview})` : ''}`,
      );
      return [
        line(h.host, `${h.ready ? 'ok' : 'not ready'}  ${first ?? ''}${config ? `, config ${config}` : ''}`),
        ...others.map((x) => line('', x)),
        ...accounts.map((a) =>
          line(
            '',
            `${a.account}  ${a.signedIn ? 'signed in' : a.signedIn === false ? `not signed in: ${a.login}` : 'did not say whether it is signed in'}`,
          ),
        ),
      ];
    })
    .join('\n');
}

/** What a session does once `agents wait` is over. */
export function waitView(r: { host: string; session: Row; activity: Activity }): string {
  const s = r.session;
  return `${s.name || '(unnamed)'} (${shortRef(s)}) on ${r.host}: ${r.activity}${s.needs ? `, ${s.needs}` : ''}`;
}

/** What `agents park` or `agents done` did. */
export function markView(r: Marked): string {
  const s = r.session;
  const m = r.mark;
  const flag = r.hostFlag ? `${r.hostFlag} ` : '';
  const lines = [
    `${m.mark === 'parked' ? 'parked' : 'done'}    ${s.name || '(unnamed)'} (${refOf(s)}) on ${r.host}, ${r.root.account} account`,
  ];
  if (m.handoff) lines.push(`handoff  ${m.handoff}`);
  if (m.note) lines.push(`note     ${m.note}`);
  if (r.stopsLater) lines.push('stop     in a few seconds, once this reply has finished');
  else if (r.stopped) lines.push('stop     stopped; its conversation is kept');
  else lines.push(`stop     ${r.note || 'not stopped'}`);
  lines.push(`wake     agents wake ${flag}${refOf(s)}, or agents open ${flag}${refOf(s)}`);
  if (m.mark === 'parked' && m.handoff)
    lines.push(`carry on agents new --from ${flag}${refOf(s)} starts a fresh session from the handoff`);
  return lines.join('\n');
}

/** What `agents park --dry-run` or `agents done --dry-run` would do, and where a handoff could go. */
export function markPlanView(r: {
  host: string;
  account: string;
  session: Row;
  self: boolean;
  mark: Mark['mark'];
  handoffPath: string | null;
}): string {
  const s = r.session;
  return [
    `${s.name || '(unnamed)'} (${refOf(s)}) on ${r.host}, ${r.account} account${r.self ? ', this session' : ''}`,
    `folder   ${s.cwd || ''}`,
    ...(r.handoffPath ? [`handoff  ${r.handoffPath}  (suggested; any path works)`] : []),
    `would    mark it ${r.mark} and stop it${r.self ? ' once this reply has finished' : ''}`,
    '(dry run: nothing done)',
  ].join('\n');
}

/** What `agents wake` did, and whether the link stayed the same. */
export function wakeView(r: On<Answers['wake']>): string {
  const s = r.session;
  const lines = [
    `${r.woken ? 'woken' : 'running'}    ${s.name || '(unnamed)'} (${refOf(s)}) on ${r.host}, ${r.root.account} account${r.woken ? '' : `: ${r.note}`}`,
  ];
  if (r.link || r.oldLink)
    lines.push(
      `remote   ${r.link || 'not connected yet'}${r.link && r.oldLink ? (r.sameLink ? ' (same link)' : ` (was ${r.oldLink})`) : ''}`,
    );
  lines.push(`open     agents open ${r.hostFlag ? `${r.hostFlag} ` : ''}${refOf(s)}`);
  for (const n of r.notes) lines.push(`note     ${n}`);
  return lines.join('\n');
}

/** What a session asks, and how it is answered. */
export function askView(r: { host: string; session: Row; hostFlag: string }): string {
  const s = r.session;
  const { ask } = s;
  const who = `${s.name || '(unnamed)'} (${shortRef(s)}) on ${r.host}`;
  if (!ask) return `${who} asks nothing`;
  const lines = [`${who} asks${ask.kind === 'permission' ? ' whether it may' : ''}:`, indent(ask.text)];
  if (ask.choices.length) lines.push(`one of   ${ask.choices.join(', ')}`);
  lines.push(
    `answer   agents answer ${r.hostFlag ? `${r.hostFlag} ` : ''}${refOf(s)} ${ask.choices[0] ?? '"<your words>"'}`,
  );
  return lines.join('\n');
}

/** What `agents prompt`, `answer` and `interrupt` did. */
export function spokenView(r: { host: string; session: Row }, did: string): string {
  const s = r.session;
  return `${did} ${s.name || '(unnamed)'} (${shortRef(s)}), ${s.account} account on ${r.host}`;
}

/** What `agents take` did. */
export function takeView(r: TakenOn): string {
  const s = r.session;
  const flag = r.hostFlag ? `${r.hostFlag} ` : '';
  const lines = [
    `taken on ${s.name || '(unnamed)'} (${refOf(s)}) on ${r.host}, ${r.root.account} account, was ${r.was}`,
    `folder   ${s.cwd || ''}`,
  ];
  if (s.link) lines.push(`remote   ${s.link}`);
  lines.push(`open     agents open ${flag}${refOf(s)}`);
  for (const n of r.notes) lines.push(`note     ${n}`);
  return lines.join('\n');
}

export function startView(r: Begun): string {
  const s = r.session;
  const lines = [`started  ${s.name}  (id ${refOf(s)}) on ${r.host}, ${s.account} account`, `folder   ${s.cwd}`];
  if (s.link || r.remoteControl) lines.push(`remote   ${s.link || 'not connected yet'}`);
  lines.push(`open     agents open ${r.hostFlag ? `${r.hostFlag} ` : ''}${refOf(s)}`);
  for (const n of r.notes) lines.push(`note     ${n}`);
  return lines.join('\n');
}

export function peekView(r: On<Answers['peek']>, { full = false } = {}): string {
  const s = r.session;
  const msg = r.lastMessage && cut(r.lastMessage.text, 1500, full);
  const lines = [
    `${s.name || '(unnamed)'}  ${refOf(s)}  on ${r.host}, ${s.account} account`,
    `status   ${statusText(s)}${s.kind === 'interactive' ? ` (${originText(s)})` : ''}`,
    `folder   ${s.cwd || ''}`,
    ...(s.link ? [`remote   ${s.link}`] : []),
  ];
  if (r.detail) lines.push(`needs    ${r.detail}`);
  if (r.result) lines.push(`result   ${r.result}`);
  if (msg) lines.push('', 'last message:', msg);
  if (r.screen) lines.push('', 'screen:', r.screen);
  lines.push('', `the conversation: agents summary, search or read ${refOf(s)}`);
  return lines.join('\n');
}

/** The numbered list `open` picks from: the `ls` columns with a number in front. */
export function pickView(rows: readonly (Match & { host: string; home?: string | null | undefined })[]): string {
  const body = rows.map((t, i) => {
    const s = t.session;
    return [
      String(i + 1),
      t.host,
      s.account,
      s.name || '(unnamed)',
      shortRef(s),
      statusText(s),
      originText(s),
      short(s.cwd, t.home),
    ];
  });
  return table(body, ['#', 'HOST', 'ACCOUNT', 'NAME', 'ID', 'STATUS', 'KIND', 'FOLDER']);
}

function cut(text: string, max: number, full: boolean): string {
  if (!text) return text;
  return !full && text.length > max ? `${text.slice(0, max)} [cut at ${max} characters; --full for all]` : text;
}

function when(iso: string | null): string {
  return iso ? iso.replace('T', ' ').replace(/:\d\d(\.\d+)?Z$/, ' UTC') : '';
}

function indent(text: string, pad = '  '): string {
  return text
    .split('\n')
    .map((l) => (l ? pad + l : l))
    .join('\n');
}

export function summaryView(r: On<Answers['summary']>, { full = false } = {}): string {
  const s = r.session;
  const j = r.job;
  const flag = r.hostFlag ? `${r.hostFlag} ` : '';
  const ref = refOf(s);
  const lines = [`${r.name || '(unnamed)'}  ${ref}  on ${r.host}, ${s.account} account`];
  if (r.title && r.title !== r.name) lines.push(`title    ${r.title}`);
  lines.push(`status   ${statusText(s)}${s.kind === 'interactive' ? ` (${originText(s)})` : ''}`);
  if (j) {
    lines.push(
      `job      ${[j.state, j.tempo && j.tempo !== j.state ? `tempo ${j.tempo}` : null].filter(Boolean).join(', ') || '-'}${j.updatedAt ? `, updated ${when(j.updatedAt)}` : ''}`,
    );
    if (j.detail) lines.push(`detail   ${cut(j.detail, 300, full)}`);
    if (j.needs && j.needs !== j.detail) lines.push(`needs    ${cut(j.needs, 300, full)}`);
    if (j.suggestedReply) lines.push(`reply    ${cut(j.suggestedReply, 300, full)} (suggested)`);
    if (j.result) lines.push(`result   ${cut(j.result, 300, full)}`);
  }
  if (r.intent)
    lines.push(
      `asked    ${cut(r.intent.replace(/\s+/g, ' '), 300, full)}${r.intentFrom === 'transcript' ? ' (first prompt)' : ''}`,
    );
  if (r.cutOff)
    lines.push(`cut off  in ${r.cutOff.tool}: ${cut(r.cutOff.input, 200, full)} (it may or may not have finished)`);
  lines.push(`folder   ${s.cwd || ''}`);
  if (!r.transcript) {
    lines.push('', 'no transcript on this host');
    return lines.join('\n');
  }
  const last = r.turns ? `; agents read ${flag}${ref} --turns ${r.turns > 1 ? `${r.turns - 1}-` : ''}${r.turns}` : '';
  lines.push(`turns    ${r.turns}${last}`);
  if (r.prompts.length) {
    lines.push('', 'last prompts:');
    for (const p of r.prompts) lines.push(`  turn ${p.turn}, ${when(p.at)}:`, indent(cut(p.text, 500, full), '    '));
  }
  if (r.subagents.some((a) => a.running)) {
    lines.push('', 'running subagents:');
    for (const a of r.subagents.filter((x) => x.running))
      lines.push(
        `  ${a.type || 'agent'}: ${a.description || a.id}${a.parent ? ` (started by subagent ${a.parent})` : ''}`,
      );
  }
  if (r.lastMessage)
    lines.push(
      '',
      `last message (turn ${r.lastMessage.turn}, ${when(r.lastMessage.at)}):`,
      indent(cut(r.lastMessage.text, 1500, full)),
    );
  return lines.join('\n');
}

export function searchView(r: On<Answers['search']>): string {
  const s = r.session;
  const ref = refOf(s);
  const head = `${s.name || '(unnamed)'}  ${ref}  on ${r.host}: ${r.total} of ${r.turns} turns hold ${r.words.map((w) => `"${w}"`).join(' and ')}`;
  if (!r.total) return head;
  const [first] = r.matches;
  if (!first) return `${head}; none after the first ${r.offset}`;
  const lines = [`${head}; newest first, ${r.offset + 1}-${r.offset + r.matches.length} shown`];
  for (const m of r.matches)
    lines.push('', `turn ${m.turn} (${m.from}, ${when(m.at)}), in the ${m.part}:`, `  ${m.snippet}`);
  const flag = r.hostFlag ? `${r.hostFlag} ` : '';
  lines.push(
    '',
    `read one: agents read ${flag}${ref} --turns ${first.turn}${r.next !== null ? `; more: --offset ${r.next}` : ''}`,
  );
  return lines.join('\n');
}

export function readView(r: On<Answers['read']>): string {
  const s = r.session;
  const lines = [`${s.name || '(unnamed)'}  ${refOf(s)}  on ${r.host}: turns ${r.from}-${r.to} of ${r.total}`];
  for (const t of r.turns) {
    lines.push('', `=== turn ${t.turn} (${t.from}, ${when(t.at)})`);
    if (t.prompt) lines.push(indent(t.prompt));
    for (const i of t.items) {
      if (i.type === 'tool') lines.push('', `--- tool ${i.name}: ${i.input}`);
      else if (i.type === 'result') lines.push(`--- ${i.error ? 'error' : 'result'}`, indent(i.text));
      else lines.push('', `--- ${i.type === 'text' ? 'assistant' : i.type}`, indent(i.text));
    }
  }
  return lines.join('\n');
}

export function bootView(r: Answers['boot']): string {
  if (!r.plan.length) return r.dryRun ? 'nothing to respawn' : 'nothing to respawn (logged)';
  return r.plan.map((p) => `${p.account}  ${p.id}  ${p.name || ''}  ${p.result}`).join('\n');
}

/** One line for a sent message, then its notes. */
export function sendView(r: Sent): string {
  const s = r.session;
  const seen =
    r.seen === true
      ? '; seen in its conversation'
      : r.seen === false
        ? '; not in its conversation yet (it waits for the turn under way to end, or for approval)'
        : '';
  const lines = [
    `delivered to ${s.name || '(unnamed)'} (${shortRef(s)}), ${s.account} account on ${r.host}, msg_id ${r.msgId}${seen}`,
  ];
  for (const n of r.notes) lines.push(`note: ${n}`);
  return lines.join('\n');
}

/** What `agents service` did, would do, or found. */
export function serviceView(r: Installed | Uninstalled | Status): string {
  if (r.action === 'status') {
    const lines = r.units.map(
      (u) =>
        `${u.name.padEnd(30)} ${u.installed ? (u.enabled ? 'on' : 'installed, but not enabled') : 'not installed'}`,
    );
    lines.push(`last snapshot ${r.lastSnapshot ? when(r.lastSnapshot) : 'none yet'}`);
    if (r.linger === false && r.units.some((u) => u.installed)) lines.push(LINGER_NOTE);
    return lines.join('\n');
  }
  if (r.action === 'uninstall')
    return r.removed.length
      ? `${r.dryRun ? 'would remove' : 'removed'} ${r.removed.join(', ')} from ${r.dir}`
      : `nothing installed in ${r.dir}`;
  if (r.dryRun)
    return `${Object.entries(r.files)
      .map(([name, text]) => `# ${r.dir}/${name}\n${text}`)
      .join('\n')}\n(dry run: nothing written)`;
  const lines = [
    `installed ${Object.keys(r.files).join(', ')} in ${r.dir}`,
    `running sessions are recorded every 5 minutes, and the ones a reboot stops come back at the next ${r.atLogin ? 'login' : 'boot'}`,
  ];
  if (r.replaced.length) lines.push(`in place of ${r.replaced.join(', ')}`);
  if (r.linger === false) lines.push(LINGER_NOTE);
  return lines.join('\n');
}
