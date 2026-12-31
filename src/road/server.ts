/**
 * The server of the link: the road, the gate behind it, and the door through which the commands of this
 * machine come. It holds the only connection to the outside.
 */

import type { Duplex } from 'node:stream';

import { RIGHTS } from '../gate/calls.ts';
import { createGate, type Gate } from '../gate/gate.ts';
import { isKey, loadKey } from '../gate/keys.ts';
import { linesOf, writeLine } from '../gate/lines.ts';
import { listenOn } from '../gate/listen.ts';
import type { Asking, Ended, Grant } from '../gate/pairing.ts';
import { peerWith } from '../gate/peers.ts';
import { errorText, fields, isText, listOf, oneOf, orNull, shape, tryJson, type Fields } from '../util/unknown.ts';
import { controlAsk, forgetDoor, newDoor, tellDoor } from './control.ts';
import type { Road, RoadPackage } from './road.ts';

const LOOK_MS = 500; // between two looks at whether those who are connected still may be
const WRITE_MS = 10000;
const MAX_LINE = 64 * 1024;

const isPlace = shape({ key: isKey, relay: orNull(isText) });
const isInvite = shape({ name: isText });
const isGrant = shape({
  grant: orNull(shape({ name: isText, rights: listOf(oneOf(RIGHTS)), accounts: orNull(listOf(isText)) })),
});

export interface Server {
  id: string;
  close: () => Promise<void>;
}

/** What the server says to the one who invites: the code first, then who came, then how it ended. */
export type InviteLine =
  { ok: true; code: string; until: number } | { ok: true; asking: Asking } | { ok: true; ended: Ended };

export async function startServer({
  folder,
  worker,
  relay,
  openRoad,
  version,
}: {
  folder: string; // of the gate
  worker: string; // the folder of the worker
  relay: string | null;
  openRoad: RoadPackage['openRoad'];
  version: string; // of this program, for whoever asks how it is
}): Promise<Server> {
  const own = loadKey(folder);
  const gate = createGate({ folder, worker });
  const isPeer = (key: string) => peerWith(folder, key, Date.now()) !== null;
  const road = await openRoad({
    id: own.id,
    secret: own.secret(),
    relay,
    isAnybody: gate.isAnybody,
    // A stranger may come as far as the gate only while an invitation is open.
    isWelcome: (key) => isPeer(key) || gate.isInviting(),
    isPaired: isPeer,
    serve: (stream, from) => void gate.serve(stream, from),
  });

  // What is on its way already is with the road and not with the gate, so the road has to be told too.
  const known = new Map<string, string>();
  const watch = setInterval(() => {
    const callers = road.callers();
    for (const key of known.keys()) if (!callers.includes(key)) known.delete(key);
    for (const key of callers) {
      const peer = peerWith(folder, key, Date.now());
      const may = JSON.stringify(peer && [peer.rights, peer.accounts]);
      const before = known.get(key);
      known.set(key, may);
      const isLess = before !== undefined && before !== 'null' && before !== may;
      if (isLess || (!peer && !gate.isInviting())) road.drop(key);
    }
  }, LOOK_MS);

  const door = newDoor(folder);
  const started = new Date().toISOString();
  const status = () => ({ ok: true, id: own.id, version, started, relay, road: road.status() });
  const commands = new Set<Duplex>();
  const listener = await listenOn(door.socket, false, (stream) => {
    commands.add(stream);
    stream.once('close', () => commands.delete(stream));
    stream.on('error', () => {});
    serveDoor(stream, { token: door.token, gate, road, status }).catch((e: unknown) => {
      if (stream.destroyed) return;
      stream.end(`${JSON.stringify({ ok: false, error: errorText(e) })}\n`);
    });
  });
  tellDoor(folder, door);

  return {
    id: own.id,
    close: async () => {
      forgetDoor(folder);
      clearInterval(watch);
      const closed = new Promise((resolve) => listener.close(resolve));
      for (const stream of commands) stream.destroy();
      await closed;
      await road.close();
    },
  };
}

async function serveDoor(
  stream: Duplex,
  { token, gate, road, status }: { token: string; gate: Gate; road: Road; status: () => object },
): Promise<void> {
  const asked = await controlAsk(stream, token);
  if (!asked) {
    stream.destroy();
    return;
  }
  const say = (what: object) => writeLine(stream, JSON.stringify(what), WRITE_MS);
  switch (asked.do) {
    case 'status':
      await say(status());
      stream.end();
      return;
    case 'road':
      await giveRoad(stream, asked.what, road);
      return;
    case 'invite':
      await invite(stream, asked.what, gate, say);
      return;
    default:
      throw new Error('the link that runs here has another version; start it again with agents link on');
  }
}

/** Join the stream of a command to a road to another machine. Whichever ends first ends the other. */
async function giveRoad(stream: Duplex, to: Fields, road: Road): Promise<void> {
  if (!isPlace(to)) throw new Error('that is no machine');
  const far = await road.connect(to);
  far.on('error', () => {});
  if (stream.destroyed) {
    far.destroy();
    return;
  }
  stream.once('close', () => far.destroy());
  far.once('close', () => {
    if (far.readableEnded) stream.end();
    else stream.destroy(); // it broke off, which must not look like an end
  });
  await writeLine(stream, '{"ok":true}', WRITE_MS);
  stream.pipe(far);
  far.pipe(stream);
}

/** An invitation, open for as long as the command that asked for it stays. */
async function invite(
  stream: Duplex,
  what: Fields,
  gate: Gate,
  say: (what: InviteLine) => Promise<void>,
): Promise<void> {
  if (!isInvite(what)) throw new Error('an invitation needs the name of this machine');
  const lines = linesOf(stream, MAX_LINE);
  const decide = async (asking: Asking): Promise<Grant | null> => {
    await say({ ok: true, asking });
    const { value } = await lines.next();
    const answer = fields(tryJson(value ?? ''));
    return isGrant(answer) ? answer.grant : null;
  };
  const invitation = gate.invite(what.name, decide);
  stream.once('close', invitation.withdraw);
  await say({ ok: true, code: invitation.code, until: invitation.until });
  const ended = await invitation.ended;
  await say({ ok: true, ended });
  stream.end();
}
