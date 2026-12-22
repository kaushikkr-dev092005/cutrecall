import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const repo = 'https://github.com/kaushikkr-dev092005/cutrecall.git';
const revision = 'e99b5630202af03d124390734cd524297f267d49';
const app = 'ari:cloud:ecosystem::app/763e43cb-5801-41e1-8481-19b42c84bb46';
const site = 'kaushiksworkspace-50acae93.atlassian.net';
const envArgs = ['-e', 'development'];
const node = process.execPath;
const base = dirname(node);
const isWin = process.platform === 'win32';
const cli = join('node_modules', '@forge', 'cli', 'out', 'bin', 'cli.js');
const safeEnv = { ...process.env };
for (const key of Object.keys(safeEnv)) if (/^FORGE_(EMAIL|API_TOKEN)$/i.test(key)) delete safeEnv[key];

function run(cwd, exe, args, { capture = false, allowFailure = false, officialCli = false } = {}) {
  const result = spawnSync(exe, args, {
    cwd,
    encoding: 'utf8',
    env: officialCli ? process.env : safeEnv,
    shell: false,
    stdio: capture ? ['inherit', 'pipe', 'inherit'] : 'inherit',
  });
  if (result.error) throw result.error;
  if (result.signal) throw new Error('Interrupted. Stopped.');
  if (result.status !== 0) {
    if (allowFailure) return false;
    throw new Error('Command failed (' + result.status + '): ' + [exe, ...args].join(' '));
  }
  return capture ? result.stdout.trim() : true;
}

async function confirmDeployment() {
  const reader = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (
      (
        await reader.question(
          'Check the account and site above. Enter DEPLOY to update development, or press Enter to stop. ',
        )
      ).trim() === 'DEPLOY'
    );
  } finally {
    reader.close();
  }
}

function readRows(raw) {
  const text = raw.replace(/\x1b\[[0-9;]*m/g, '').trim();
  const position = text.search(/^\s*\[(?:\s*\{|\s*\])/m);
  let rows;
  try {
    rows = JSON.parse(text.slice(position, text.lastIndexOf(']') + 1));
  } catch {}
  if (!Array.isArray(rows))
    throw new Error('The Forge CLI list was unreadable. Review the development environment in the Forge console.');
  return rows;
}
export function readInstallations(raw) {
  const rows = readRows(raw);
  if (rows.length === 0) return null;
  if (
    rows.length !== 1 ||
    rows[0].environment !== 'development' ||
    !/^Jira(?:$|[ ,])/i.test(rows[0].product ?? '') ||
    String(rows[0].site)
      .toLowerCase()
      .replace(/^https:\/\//, '')
      .replace(/\/$/, '') !== site
  ) {
    throw new Error(
      'Another or unexpected installation is present. Verify the development site and any shared installations before continuing.',
    );
  }
  return rows[0];
}

export async function deploy(forge, confirm = confirmDeployment, wait = delay) {
  const list = () =>
    readInstallations(forge(['install', 'list', ...envArgs, '--json', '--non-interactive'], { capture: true }));
  const history = () =>
    readRows(forge(['deploy', 'list', ...envArgs, '--json', '--non-interactive'], { capture: true }));
  if (!forge(['whoami'], { allowFailure: true })) {
    console.log(
      'Sign in in the official Forge CLI below. If needed, open https://id.atlassian.com/manage-profile/security/api-tokens',
    );
    console.log('Create API token with scopes > Forge. Paste it only at the Forge CLI token prompt.');
    forge(['login']);
    forge(['whoami']);
  }
  forge(['lint']);
  const prior = list();
  console.log('CutRecall | development | Jira | ' + site);
  console.log('Version before deployment: ' + (prior?.appVersion ?? 'no installation') + ' | commit ' + revision);
  if (!(await confirm())) throw new Error('Stopped before deployment.');
  const old = new Set(history().map((d) => d.createdAt));
  forge(['deploy', ...envArgs]);
  let release;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await wait(4000);
    const added = history().filter((d) => !old.has(d.createdAt));
    if (added.length > 1)
      throw new Error('Concurrent deployments detected. Check the development version before upgrading.');
    const latest = added[0];
    if (
      latest &&
      ['default', 'development'].includes(latest.environmentKey) &&
      latest.status === 'Success' &&
      /^\d+$/.test(latest.majorVersion)
    ) {
      release = latest;
      break;
    }
  }
  if (!release)
    throw new Error(
      'A new successful development deployment could not be verified. Review forge deploy list -e development before retrying.',
    );
  const post = list();
  if (prior && !post) throw new Error('Installation disappeared. Check Forge before changing installations.');
  if (!post || post.status !== 'Up-to-date') {
    console.log('Review the permissions shown by Forge. Graph permissions may require an organization admin.');
    forge(['install', ...envArgs, '--site', site, '--product', 'jira', ...(post ? ['--upgrade'] : [])]);
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await wait(4000);
    const current = list();
    if (current?.status === 'Up-to-date' && String(current.appVersion) === String(release.majorVersion)) {
      console.log(
        'DEV READY | ' +
          revision.slice(0, 7) +
          ' | Jira development | major ' +
          current.appVersion +
          ' | ' +
          current.status,
      );
      console.log('The live Graph, Rovo and transition checks are still pending.');
      return;
    }
  }
  throw new Error(
    'The development installation was not confirmed as current. Inspect forge install list -e development before retrying.',
  );
}

// A launcher or documentation commit can move the branch after an app build is tested.
// Fetch that build by SHA so a later commit can neither replace it nor break checkout.
export function checkoutPinned(dir, remote, sha) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('A full commit SHA is required.');
  run(dir, 'git', ['init', '--quiet']);
  run(dir, 'git', ['fetch', '--quiet', '--no-tags', '--depth=1', remote, sha]);
  run(dir, 'git', ['checkout', '--quiet', '--detach', sha]);
}

async function main() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (!(major === 24 || (major === 22 && minor >= 18)))
    throw new Error('Use Node.js 24 LTS, or Node.js 22.18 or later in the 22 series.');
  const options = process.argv.slice(2);
  if (options.length > 1 || options.some((v) => v !== '--preflight'))
    throw new Error('Only --preflight is supported.');
  const dir = mkdtempSync(join(tmpdir(), 'cutrecall-dev-'));
  console.log('Fresh checkout: ' + dir);
  checkoutPinned(dir, repo, revision);
  const git = (...args) => run(dir, 'git', args, { capture: true });
  function verify() {
    if (git('rev-parse', 'HEAD') !== revision || git('status', '--porcelain', '--untracked-files=no') !== '')
      throw new Error('The checkout does not match the pinned revision. Stopping before deployment.');
    const id = readFileSync(join(dir, 'manifest.yml'), 'utf8').match(/^  id:\s*(\S+)\s*$/m)?.[1];
    if (id !== app) throw new Error('Unexpected Forge app ID.');
  }
  verify();
  const npmCli = join(base, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (isWin && !existsSync(npmCli))
    throw new Error('Install the standard Node 24 distribution with npm, then retry.');
  const npm = (...args) => (isWin ? run(dir, node, [npmCli, ...args]) : run(dir, 'npm', args));
  npm('ci', '--no-fund', '--no-audit');
  npm('run', 'build');
  npm('run', 'validate:manifest');
  verify();
  const forge = (args, options) => run(dir, node, [cli, ...args], { ...options, officialCli: true });
  if (options.includes('--preflight')) {
    console.log('Local build and schema checks passed. No sign-in or deployment requested.');
    return;
  }
  await deploy(forge);
  console.log('Jira: https://' + site + '/jira');
  console.log('Synthetic test files: ' + join(dir, 'fixtures', 'racing-extra'));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
