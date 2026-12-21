/**
 * Serves the built workbench (static/workbench/build) with `vite preview` on one port.
 * The port comes from CUTRECALL_PORT (default 4173); Playwright reads the same variable.
 * The port is strict: if it is taken the command fails instead of moving to another one,
 * so a test run can never talk to somebody else's server.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const workbench = resolve(import.meta.dirname, '..', 'static', 'workbench');
const raw = process.env['CUTRECALL_PORT']?.trim() || '4173';
const port = Number(raw);
if (!/^\d+$/.test(raw) || !Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`preview: CUTRECALL_PORT must be an integer from 1 to 65535, got "${raw}".`);
  process.exit(2);
}

// vite restricts its package "exports", so start from its main entry and walk up to the package root.
function findViteBin(): string {
  let dir = dirname(createRequire(resolve(workbench, 'package.json')).resolve('vite'));
  while (!existsSync(resolve(dir, 'bin', 'vite.js'))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error('bin/vite.js not found');
    dir = parent;
  }
  return resolve(dir, 'bin', 'vite.js');
}
let viteBin: string;
try {
  viteBin = findViteBin();
} catch {
  console.error('preview: cannot find "vite" from static/workbench. Run `npm ci` first.');
  process.exit(1);
}

const child = spawn(process.execPath, [viteBin, 'preview', '--port', String(port), '--strictPort'], { cwd: workbench, stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => child.kill(signal));
child.on('error', (error) => {
  console.error(`preview: could not start vite: ${error.message}`);
  process.exit(1);
});
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
