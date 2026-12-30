/**
 * `node worker.js <its folder> [--shared]`: the worker as a program of its own, run by the user whose
 * sessions it answers for. With `--shared` the group of the folder may reach it. With `--with-parent` it ends
 * when its stdin does, which is when the program that started it is gone.
 */

import { startWorker } from './worker.ts';

const [folder, ...flags] = process.argv.slice(2);
if (!folder) throw new Error('usage: worker.js <its folder> [--shared] [--with-parent]');

const worker = await startWorker(folder, { shared: flags.includes('--shared') });
const end = () => {
  worker.close();
  process.exit(0);
};
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, end);
if (flags.includes('--with-parent')) process.stdin.once('end', end).once('error', end).resume();
process.stdout.write(`${JSON.stringify({ ready: true })}\n`);
