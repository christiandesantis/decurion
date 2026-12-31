/** Which paired machine is a host of the config: the one whose key that host gives when it is asked over ssh. */

import { changeMachines, type Linked } from '../link/machines.ts';
import { fanOut, type HostReply, type Reach } from './index.ts';

/** The key that a host said it has, by its name. */
function keysIn(checked: readonly HostReply<'check'>[]): Map<string, string> {
  return new Map(
    checked.flatMap((r) =>
      r.ok && 'link' in r.result && r.result.link !== null ? [[r.host, r.result.link] as const] : [],
    ),
  );
}

/**
 * Ask the hosts of the config over ssh and write down which of `machines` they are. A key that two hosts say
 * they have belongs to neither, and a host that does not answer changes nothing.
 * @returns the machines as they are now
 */
export async function bindHosts(machines: readonly Linked[], file: string, deps: Reach): Promise<Linked[]> {
  const hosts = deps.hosts.filter((h) => !h.reports && h.name !== deps.here).map((h) => h.name);
  if (!machines.length || !hosts.length) return [...machines];
  const checked = await fanOut(hosts, { op: 'check' }, { ...deps, overSsh: true });
  const keys = keysIn(checked);
  const answered = new Set(checked.filter((r) => r.ok).map((r) => r.host));
  const hostOf = (m: Linked): string | null => {
    const same = [...keys].filter(([, key]) => key === m.key).map(([host]) => host);
    if (same.length === 1) return same[0] ?? null;
    return m.host !== null && !answered.has(m.host) && hosts.includes(m.host) ? m.host : null;
  };
  const bound = machines.map((m) => ({ ...m, host: hostOf(m) }));
  if (bound.some((m, i) => m.host !== machines[i]?.host))
    changeMachines(file, (all) => all.map((m) => bound.find((b) => b.key === m.key) ?? m));
  return bound;
}
