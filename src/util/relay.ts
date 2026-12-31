/** The address of a relay, which carries what two machines say while they have no direct way. */

import net from 'node:net';

const PRIVATE = new net.BlockList();
PRIVATE.addSubnet('10.0.0.0', 8);
PRIVATE.addSubnet('172.16.0.0', 12);
PRIVATE.addSubnet('192.168.0.0', 16);
PRIVATE.addSubnet('127.0.0.0', 8);
PRIVATE.addSubnet('fc00::', 7, 'ipv6');
PRIVATE.addAddress('::1', 'ipv6');

/**
 * What is wrong with the address of a relay; null when nothing is. A plain connection shows everybody on the way
 * who talks to whom, so it is only for an address in one's own network, and never for a name.
 */
export function relayProblem(address: string): string | null {
  if (!URL.canParse(address)) return 'it is no address such as https://relay.example';
  const { protocol, hostname, username, password, search, hash } = new URL(address);
  if (username || password || search || hash) return 'it must be a plain address, without a password or a query';
  if (protocol === 'https:') return null;
  const host = hostname.replace(/^\[|\]$/g, '');
  const kind = net.isIP(host);
  const isPrivate = kind !== 0 && PRIVATE.check(host, kind === 6 ? 'ipv6' : 'ipv4');
  return protocol === 'http:' && isPrivate ? null : 'it must start with https://';
}
