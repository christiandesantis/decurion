#!/usr/bin/env node
'use strict';

/** The `agents` command. lib/cli/main.js runs one command line; this gives its result to the shell. */

const { main } = require('./lib/cli/main');
const { out } = require('./lib/cli/output');
const { failure } = require('./lib/output/json');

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
