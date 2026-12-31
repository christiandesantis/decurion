/** What the commands of the link say to a person. */

import { RIGHTS, type Right } from '../gate/calls.ts';
import type { Asking, Nobody } from '../gate/pairing.ts';
import type { LinkSetUp } from '../service/index.ts';
import { ago } from './text.ts';
import type { LinkAnswer } from './schema.ts';

const list = (words: readonly string[]) => words.join(', ') || 'nothing';

/** What is said once, before the link is switched on. */
export const ABOUT_LINK = (relay: string | null): string =>
  [
    'The link lets machines that you pair reach this one, and this one reach them, without ssh. Before it starts:',
    '',
    '- A small server runs on this machine from then on, about 130 MB of memory. It uses iroh, whose code is not ours.',
    '- It listens on a UDP port and asks your router to open it. Only encrypted connections of iroh are behind it.',
    relay === null
      ? '- It goes through the free relays of the makers of iroh until a direct way works. A relay sees the address of this machine, which machine talks to which, when and how much. It cannot read what they say. "link": { "relay": "https://..." } in the config names another.'
      : `- It goes through the relay ${relay} until a direct way works. A relay sees the address of this machine, which machine talks to which, when and how much. It cannot read what they say.`,
    relay === null
      ? '- The public key of this machine and its relay are published at dns.iroh.link, so that a paired machine finds it. With a relay of your own nothing is published.'
      : '- Nothing about this machine is published.',
    '- Nobody gets in before you have said yes to them with agents pair.',
    '- Every program that runs as you, a session too, can use what this machine may do on another.',
  ].join('\n');

const WHAT: Record<Right, string> = {
  list: 'see which sessions there are: names, states, folders',
  read: 'read whatever was ever said in them, passwords and keys too',
  message: 'send them messages, marked as coming from another machine',
};

/** What a machine is about to be allowed. */
export function rightsView(name: string, chosen: ReadonlySet<Right>): string {
  const rows = RIGHTS.map((r, i) => `  ${i + 1} [${chosen.has(r) ? 'x' : ' '}] ${r.padEnd(8)} ${WHAT[r]}`);
  return [`${name} may ask this machine to:`, ...rows].join('\n');
}

export function invitationView(text: string): string {
  return [
    'On the machine that is to reach this one, run:',
    '',
    `  agents pair ${text}`,
    '',
    'It works for five minutes and for one machine. Whoever has it can ask to be let in, so bring it there in a way that nobody else sees.',
    'Waiting for it...',
  ].join('\n');
}

export function askingView({ name, number }: Asking): string {
  return `\n${name} asks to be let in, and has to show this number: ${number}`;
}

export function goingView(relay: string | null): string {
  return `Asking that machine${relay === null ? '' : `, through the relay ${relay}`}...`;
}

export function numberView(name: string, number: string): string {
  return `${name} has to show this number too: ${number}\nSay yes there only if it does. Waiting...`;
}

export function letInView(name: string, rights: readonly Right[]): string {
  return [
    `${name} may now ask this machine: ${list(rights)}.`,
    `Only in this direction: this machine may not ask ${name}. For that, run agents pair on ${name} and paste its text here.`,
    `agents unpair ${name} takes it back at once.`,
  ].join('\n');
}

export function wasLetInView(name: string, rights: readonly Right[], isHost: boolean): string {
  return [
    `This machine may now ask ${name}: ${list(rights)}.${isHost ? ` It is the host ${name} of your config; ssh is used for the rest.` : ''}`,
    `Only in this direction: ${name} may not ask this machine. For that, run agents pair here and paste its text there.`,
    'agents ls shows its sessions.',
  ].join('\n');
}

/** Why nobody was let in, and what to do. */
export const NOBODY: Record<Nobody, string> = {
  late: 'nobody came within five minutes, and the text is worth nothing now. agents pair makes a new one',
  withdrawn: 'not let in: the invitation was taken back',
  gone: 'not let in: the other machine went away before it was over. agents pair makes a new text',
  no: 'not let in, and the text is worth nothing now. If the other machine showed another number, somebody else had the text: make a new one and bring it there in another way',
  twice:
    'somebody else had this text. Two machines came with it, so nobody was let in. Whatever way you sent it, somebody else can read there: make a new one with agents pair, and bring it to the other machine in another way',
};

export function allowedView(name: string, rights: readonly Right[], accounts: readonly string[] | null): string {
  return `${name} may now ask this machine: ${list(rights)}, on ${accounts ? `the ${list(accounts)} account${accounts.length === 1 ? '' : 's'}` : 'every account'}. What it had open is ended`;
}

export function unpairedView(r: { name: string; peer: boolean; machine: boolean; told: boolean | null }): string {
  const lines = [];
  if (r.peer) lines.push(`${r.name} may not ask this machine any more, and what it had open is ended.`);
  if (r.machine)
    lines.push(
      `This machine asks ${r.name} for nothing any more.${r.told ? ` ${r.name} has taken it off its list.` : ` ${r.name} could not be told, so there this machine is still on the list: agents unpair there takes it off.`}`,
    );
  return lines.join('\n');
}

/** What `agents link on` did; null where no service can be set up. */
export function onView(service: LinkSetUp | null): string {
  if (!service)
    return 'This system has no service for it, so it runs only while a window is open: start agents link run in one, and leave it open. Closing it ends the link.';
  return `the link is on, and starts again at every ${service.atLogin ? 'login' : 'boot'}${service.linger === false ? '. Your user services start at login only; to start them at boot run: loginctl enable-linger' : ''}`;
}

export function linkView(r: LinkAnswer, now: number, version: string): string {
  const since = (iso: string) => `${ago(now - Date.parse(iso))} ago`;
  const lines = [
    r.running
      ? `link     on${r.relay ? `, by the relay ${r.relay}` : `, but it reaches no relay: ${r.problem ?? 'nobody knows why'}`}`
      : 'link     off; agents link on starts it',
  ];
  if (r.version !== null && r.version !== version)
    lines.push(`         it still runs version ${r.version}; agents link on starts ${version}`);
  if (r.key) lines.push(`key      ${r.key}`);
  lines.push('');
  if (!r.peers.length) lines.push('Nobody may ask this machine. agents pair lets one in.');
  else {
    lines.push('May ask this machine:');
    for (const p of r.peers) {
      const what = p.last ? `, ${p.last.op}${p.last.about ? ` ${p.last.about}` : ''}: ${p.last.outcome}` : '';
      const seen = p.unused
        ? 'did not ask for 30 days, so it is off the list; pair it again'
        : p.seen
          ? `last asked ${since(p.seen)}${what}`
          : 'has not asked yet';
      lines.push(`  ${p.name}  ${list(p.rights)}${p.accounts ? ` on ${list(p.accounts)}` : ''}; ${seen}`);
    }
  }
  lines.push('');
  if (!r.machines.length) lines.push('This machine may ask nobody. agents pair on another one makes a text for here.');
  else {
    lines.push('This machine may ask:');
    for (const m of r.machines) lines.push(`  ${m.name}  ${list(m.rights)}${m.host ? '; ssh for the rest' : ''}`);
  }
  if (r.codeTwiceAt)
    lines.push(
      '',
      `${since(r.codeTwiceAt)} a second machine came with a text that was used already: somebody else had it. If you are not sure whom you let in then, take it back with agents unpair and pair again.`,
    );
  if (r.peers.length) lines.push('', 'agents unpair <name> takes one back at once.');
  return lines.join('\n');
}
