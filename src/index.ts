/**
 * For programs that read what `agents --json` prints: its types, and the `schema` they are written
 * for. The command itself is run, not called: `agents ls --json`.
 */

export { SCHEMA } from './output/json.ts';
export type * from './output/schema.ts';
