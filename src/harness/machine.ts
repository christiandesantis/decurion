import type { Env, Exec } from '../util/programs.ts';

/** What the harness needs to know of the machine it runs on. */
export interface Machine {
  readonly home: string;
  readonly platform: NodeJS.Platform;
  readonly env: Env;
  readonly exec: Exec;
  readonly program: string; // the harness itself, as it is run
  readonly config: { readonly accounts: readonly { readonly configDir: string }[] };
  readonly isLive: (pid: number | null) => boolean; // whether a pid is a live process of the harness
}
