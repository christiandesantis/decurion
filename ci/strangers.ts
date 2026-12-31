/**
 * Strangers in front of a machine: `node ci/strangers.ts <its key> <relay>`. Each has a key of its own, connects as
 * often as one may and then says nothing. Prints how many connections are held, and holds them until its stdin
 * ends. For ci/networks.ts, and only for a machine and a relay that were made for it.
 */

import { setTimeout as wait } from 'node:timers/promises';

import {
  Endpoint,
  EndpointAddr,
  EndpointId,
  presetMinimal,
  RelayMode,
} from '../link/node_modules/@number0/iroh/index.js';

const STRANGERS = 32;
const EACH = 4;
const ALPN = Buffer.from('agents-link-1');

const [key, relay] = process.argv.slice(2);
if (!key || !relay) throw new Error('usage: strangers.ts <key> <relay>');
const to = new EndpointAddr(EndpointId.fromBytes(Buffer.from(key, 'base64url')), relay);

async function stranger() {
  const builder = Endpoint.builder();
  presetMinimal(builder);
  builder.relayMode(RelayMode.customFromUrls([relay]));
  const endpoint = await builder.bind();
  await Promise.race([endpoint.online(), wait(5000)]);
  return Array.from({ length: EACH }, () => endpoint.connect(to, ALPN));
}

const strangers = await Promise.all(Array.from({ length: STRANGERS }, stranger));
const came = strangers.flat().map((c) => Promise.race([c, wait(8000).then(() => null)]).catch(() => null));
const held = (await Promise.all(came)).filter((c) => c?.closeReason() === null);
process.stdout.write(`${JSON.stringify({ held: held.length })}\n`);
process.stdin.once('end', () => process.exit(0)).resume();
