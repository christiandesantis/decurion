/**
 * `node gate.js <its folder> <the worker's folder> <socket> [--shared]`: the gate as a program of its own,
 * for the one road there is so far, a socket on this machine. With `--shared` the group of the socket's
 * folder may use it too.
 */

import { createGate } from './gate.ts';
import { listenOn } from './listen.ts';

const [folder, worker, socket, shared] = process.argv.slice(2);
if (!folder || !worker || !socket) throw new Error('usage: gate.js <its folder> <the folder of the worker> <socket>');

const gate = createGate({ folder, worker });
await listenOn(socket, shared === '--shared', (stream) => void gate.serve(stream, { address: 'here', key: null }));
process.stdout.write(`${JSON.stringify({ ready: true, id: gate.id })}\n`);
