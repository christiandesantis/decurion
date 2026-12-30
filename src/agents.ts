#!/usr/bin/env node
/** The `agents` command. lib/cli/main.js runs one command line; this gives its result to the shell. */

import { main } from './cli/main.ts';
import { out } from './cli/output.ts';
import { failure } from './output/json.ts';

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e) => {
    process.stderr.write(`agents: ${e.message}\n`);
    if (process.argv.includes('--json')) out(`${JSON.stringify(failure(e))}\n`);
    process.exitCode = e.exit;
  },
);
