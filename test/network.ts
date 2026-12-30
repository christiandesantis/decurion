/** Two or more machines with the link between them, over a pretended road, and the commands on each. */

import type { TestContext } from 'node:test';
import path from 'node:path';

import { linkFolders } from '../src/host/config.ts';
import { VERSION } from '../src/cli/commands/upkeep.ts';
import { startWorker } from '../src/link/worker.ts';
import type { Road, RoadOptions, RoadPackage } from '../src/road/road.ts';
import { loadKey } from '../src/gate/keys.ts';
import { startServer, type Server } from '../src/road/server.ts';
import { cli, dirs, fakeExec, hostDeps, stubSsh, tmpHome } from './helpers.ts';
import { pretendRoad } from './road.ts';

/** A road by key like the real one: whoever comes has proven its key, and is refused where nobody may ask. */
export function network(): { openRoad: RoadPackage['openRoad']; cut: () => void } {
  const there = new Map<string, RoadOptions & { id: string; calls: Map<string, (() => void)[]> }>();
  const roads: { cut: () => void }[] = [];
  return {
    openRoad: async (options) => {
      const id = options.id;
      const me = { ...options, calls: new Map<string, (() => void)[]>() };
      there.set(id, me);
      const road: Road = {
        connect: async ({ key }) => {
          const other = there.get(key);
          if (!other?.isAnybody() || !other.isWelcome(id)) throw new Error('it refuses this machine');
          const way = pretendRoad((stream) => {
            other.calls.set(id, [...(other.calls.get(id) ?? []), () => stream.destroy()]);
            other.serve(stream, { address: id, key: id });
          });
          roads.push(way);
          return way.open();
        },
        callers: () => [...me.calls.keys()],
        drop: (key) => {
          for (const end of me.calls.get(key) ?? []) end();
          me.calls.delete(key);
        },
        status: () => ({ relay: 'https://relay.example', problem: null }),
        close: async () => void there.delete(id),
      };
      return road;
    },
    cut: () => {
      for (const r of roads) r.cut();
    },
  };
}

export interface MachineOptions {
  agents?: readonly object[];
  config?: object;
  ssh?: Parameters<typeof stubSsh>[0];
}

/** A machine called `name`, with these sessions, whose link runs. */
export async function machine(
  t: TestContext,
  net: ReturnType<typeof network>,
  name: string,
  { agents = [], config = {}, ssh = {} }: MachineOptions = {},
) {
  const home = tmpHome(t);
  dirs(home, ['.claude']);
  const { exec, calls } = fakeExec({ home, agents: { [path.join(home, '.claude')]: agents } });
  const deps = hostDeps(home, { exec, live: [21, 22], config: { hosts: [], ...config } });
  const folders = linkFolders(path.join(home, 'state'));
  const start = (): Promise<Server> =>
    startServer({
      folder: folders.gate,
      worker: folders.worker,
      relay: null,
      openRoad: net.openRoad,
      version: VERSION,
    });
  const worker = await startWorker(folders.worker, { deps, every: 50 });
  let server = await start();
  t.after(async () => {
    worker.close();
    await server.close();
  });
  const stub = stubSsh(ssh);
  return {
    home,
    folders,
    deps,
    calls,
    ssh: stub.calls,
    key: loadKey(folders.gate).id,
    stop: () => server.close(),
    again: async () => {
      server = await start();
    },
    /** One command line. `answers` are what the person types, in turn. */
    run: async (
      line: readonly string[],
      answers: readonly (string | ((question: string) => string | Promise<string>))[] = [],
      more = {},
      chunks: string[] = [],
    ) => {
      const left = [...answers];
      const asked: string[] = [];
      const r = await cli(
        line,
        {
          here: name,
          hostDeps: deps,
          ssh: stub.ssh,
          tty: answers.length > 0,
          ask: async (question) => {
            asked.push(question);
            const next = left.shift() ?? '';
            return typeof next === 'string' ? next : next(question);
          },
          ...more,
        },
        chunks,
      );
      return { ...r, asked };
    },
  };
}
