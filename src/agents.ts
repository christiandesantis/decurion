#!/usr/bin/env node
/** The `agents` command. src/cli/main.ts runs one command line; this gives its result to the shell. */

import { main } from './cli/main.ts';
import { out } from './cli/output.ts';
import { failure } from './output/json.ts';
import { Failure } from './util/errors.ts';
import { visible } from './util/text.ts';

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    const failed = Failure.from(e);
    process.stderr.write(`agents: ${visible(failed.message)}\n`);
    if (process.argv.includes('--json')) out(`${JSON.stringify(failure(failed))}\n`);
    process.exitCode = failed.exit;
  },
);
