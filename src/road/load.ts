/** The package that holds the road by key. It is not part of this one, and only the server of the link loads it. */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { partOf } from '../util/parts.ts';
import { quote } from '../util/text.ts';
import { errorText, fields } from '../util/unknown.ts';
import type { RoadPackage } from './road.ts';

const PACKAGE = 'decurion-link';
const VERSION = 1; // of the interface in road.ts

const isRoad = (v: unknown): v is RoadPackage => {
  const { version, openRoad } = fields({ ...fields(v) });
  return version === VERSION && typeof openRoad === 'function';
};

/** Where the package lies: beside this one, as npm puts both, or in this checkout. Null when it is not there. */
export function findRoad(): string | null {
  const checkout = path.join(path.dirname(partOf('../package.json')), 'link', 'dist', 'index.js');
  if (fs.existsSync(checkout)) return checkout;
  try {
    return createRequire(partOf('agents.js')).resolve(PACKAGE);
  } catch {
    return null;
  }
}

/**
 * How to install it: from the release that this version came with. Nothing of ours is on npm under that name yet,
 * so the name alone would install what somebody else puts there.
 */
export function howToInstall(version: string, agents = partOf('agents.js')): string {
  const [, prefix] = /^(.+?)[\\/](?:lib[\\/])?node_modules[\\/]decurion[\\/]dist[\\/]/.exec(agents) ?? [];
  const where = prefix === undefined ? '' : ` --prefix ${quote(prefix, process.platform)}`;
  return `npm install --global${where} https://github.com/christiandesantis/decurion/releases/download/v${version}/${PACKAGE}.tgz`;
}

/** @throws when it is not there, or is for another version of this one */
export async function loadRoad(version: string): Promise<RoadPackage> {
  const file = findRoad();
  if (!file) throw new Error(`the link needs a second package. Install it with:\n  ${howToInstall(version)}`);
  let road: unknown;
  try {
    road = await import(pathToFileURL(file).href);
  } catch (e) {
    throw new Error(`${PACKAGE} does not start on this system: ${errorText(e)}`, { cause: e });
  }
  if (!isRoad(road))
    throw new Error(`${PACKAGE} is for another version of agents. Install it again with:\n  ${howToInstall(version)}`);
  return road;
}
