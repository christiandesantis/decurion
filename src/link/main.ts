/**
 * `node worker.js <its folder> [--shared]`: the worker as a program of its own, run by the user whose
 * sessions it answers for. With `--shared` the group of the folder may reach it.
 */

import { startWorker } from './worker.ts';

const [folder, shared] = process.argv.slice(2);
if (!folder) throw new Error('usage: worker.js <its folder> [--shared]');

const worker = await startWorker(folder, { shared: shared === '--shared' });
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    worker.close();
    process.exit(0);
  });
process.stdout.write(`${JSON.stringify({ ready: true })}\n`);
