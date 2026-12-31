/**
 * The harnesses: the programs that think and keep the sessions. Each has a folder here and answers what
 * contract.ts asks; an account belongs to one of them, and this file says which. DESIGN.md, "A second
 * harness", says what a new one needs.
 */

import type { Env } from '../util/programs.ts';
import { claude } from './claude/index.ts';
import { findProgram, liveCheck } from './claude/program.ts';
import { codex } from './codex/index.ts';
import { findProgram as findCodex } from './codex/program.ts';
import type { Harness } from './contract.ts';
import type { HarnessId, Root } from './types.ts';

const ALL: Readonly<Record<HarnessId, Harness>> = { claude, codex };

export const USUAL: HarnessId = 'claude'; // the harness of an account that names none

export const harnesses: readonly Harness[] = Object.values(ALL);

export function harnessOf({ harness }: Pick<Root, 'harness'>): Harness {
  return ALL[harness];
}

/** Each harness as it is run here: what the config or the environment names, or where it is found. */
export function findPrograms(
  home: string,
  env: Env,
  platform: NodeJS.Platform,
  named: Readonly<Record<HarnessId, string | null>>,
): Record<HarnessId, string> {
  return { claude: findProgram(home, env, platform, named.claude), codex: findCodex(home, env, named.codex) };
}

export { liveCheck };
export * from './can.ts';
export * from './contract.ts';
export * from './types.ts';
