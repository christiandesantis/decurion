/** What the commands are given besides their command line. */

import type { Reach } from '../reach/index.ts';
import type { RoadPackage } from '../road/road.ts';
import type { Env } from '../util/programs.ts';

/** Runs a program on this terminal and waits for it; gives its exit status. */
export type Spawn = (bin: string, args: readonly string[], opts?: { cwd?: string }) => number | Promise<number>;

/** What a test can replace of the world around a command; without it the real thing is used. */
export interface Stubs {
  tty?: boolean | undefined; // whether a person is at the terminal
  ask?: ((question: string, signal?: AbortSignal) => Promise<string> | string) | undefined;
  env?: Env | undefined;
  now?: (() => number) | undefined;
  stdin?: string | undefined;
  wait?: ((ms: number) => Promise<boolean>) | undefined;
  road?: (() => Promise<RoadPackage>) | undefined; // the package that holds the road
  lookup?: ((name: string) => Promise<unknown>) | undefined;
}

export interface Deps extends Reach, Stubs {
  platform: NodeJS.Platform;
  cwd: string;
  spawn: Spawn;
}
