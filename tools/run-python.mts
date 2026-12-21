/**
 * Runs a Python 3 script from the repository root with whatever Python 3 interpreter the machine has.
 *   node tools/run-python.mts [--require-module <name>] <script.py> [script args...]
 *
 * Interpreter order: $CUTRECALL_PYTHON (used alone when set), then python3, then python, then `py -3` on Windows.
 * Arguments are passed as an argv array, never through a shell. The script's exit code is the launcher's exit code.
 * Launcher failures exit 127 (no Python 3 found) or 1 (required module missing), each with one line on stderr.
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

interface Interpreter {
  readonly command: string;
  readonly prefix: readonly string[];
}

const root = resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const requiredModules: string[] = [];
while (argv[0] === '--require-module') {
  const name = argv[1];
  if (name === undefined || !/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name)) {
    console.error('run-python: --require-module needs a Python module name');
    process.exit(2);
  }
  requiredModules.push(name);
  argv.splice(0, 2);
}
const script = argv[0];
if (script === undefined) {
  console.error('usage: node tools/run-python.mts [--require-module <name>] <script.py> [args...]');
  process.exit(2);
}

function candidates(): Interpreter[] {
  const override = process.env['CUTRECALL_PYTHON']?.trim();
  if (override) return [{ command: override, prefix: [] }];
  const list: Interpreter[] = [
    { command: 'python3', prefix: [] },
    { command: 'python', prefix: [] },
  ];
  if (process.platform === 'win32') list.push({ command: 'py', prefix: ['-3'] });
  return list;
}

function run(interpreter: Interpreter, args: readonly string[], stdio: 'inherit' | 'ignore') {
  return spawnSync(interpreter.command, [...interpreter.prefix, ...args], { cwd: root, stdio, shell: false });
}

const isPython3 = 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)';
const found = candidates().find((c) => run(c, ['-c', isPython3], 'ignore').status === 0);
if (!found) {
  const override = process.env['CUTRECALL_PYTHON']?.trim();
  console.error(
    override
      ? `run-python: CUTRECALL_PYTHON="${override}" is not a working Python 3.8+ interpreter.`
      : 'run-python: no Python 3.8+ found (tried python3, python). Install Python 3 or set CUTRECALL_PYTHON to its path.',
  );
  process.exit(127);
}

for (const name of requiredModules) {
  if (run(found, ['-c', `import ${name}`], 'ignore').status !== 0) {
    const hint = name === 'opentimelineio' ? ` Install it with: ${found.command} -m pip install opentimelineio==0.18.1 (the version CI uses).` : '';
    console.error(`run-python: Python module "${name}" is not installed for ${found.command}.${hint}`);
    process.exit(1);
  }
}

const result = run(found, [script, ...argv.slice(1)], 'inherit');
if (result.error) {
  console.error(`run-python: could not start ${found.command}: ${result.error.message}`);
  process.exit(127);
}
if (result.status === null) {
  console.error(`run-python: ${found.command} ended on signal ${result.signal ?? 'unknown'}.`);
  process.exit(1);
}
process.exit(result.status);
