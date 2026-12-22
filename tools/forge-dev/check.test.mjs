import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkoutPinned, deploy, readInstallations } from './deploy.mjs';

test('checkout keeps the tested app revision after the feature branch advances', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cutrecall launcher test '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, 'remote');
  const dest = join(root, 'checkout');
  mkdirSync(origin);
  mkdirSync(dest);
  const git = (cwd, ...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Local Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { cwd, encoding: 'utf8' },
    ).trim();
  git(origin, 'init', '--quiet', '-b', 'feature/graph-rovo-handoff');
  git(origin, 'commit', '--allow-empty', '-m', 'tested build');
  const tested = git(origin, 'rev-parse', 'HEAD');
  git(origin, 'commit', '--allow-empty', '-m', 'later change');
  assert.throws(() => checkoutPinned(dest, origin, 'HEAD'), /full commit SHA/);
  checkoutPinned(dest, origin, tested);
  assert.equal(git(dest, 'rev-parse', 'HEAD'), tested);
  assert.notEqual(git(origin, 'rev-parse', 'HEAD'), tested);
});
const target = 'kaushiksworkspace-50acae93.atlassian.net';
const dev = { environment: 'development', product: 'Jira', site: target, status: 'Up-to-date', appVersion: '4' };
const outdated = { ...dev, status: 'Outdated permissions', appVersion: '3' };
const success = {
  environmentKey: 'default',
  createdAt: '2026-12-20T08:00:00Z',
  status: 'Success',
  majorVersion: '4',
};
const delayed = async () => {};
const yes = async () => true;
function mock({
  already = false,
  empty = false,
  version = dev,
  deployments = [success],
  account = true,
  stop = false,
} = {}) {
  const calls = [];
  let deployed = false,
    installed = false,
    signedIn = account;
  function cli(args) {
    const s = args.join(' ');
    calls.push(s);
    if (s === 'whoami') return signedIn;
    if (s === 'login') {
      signedIn = true;
      return true;
    }
    if (s === 'lint') return true;
    if (s === 'deploy -e development') {
      if (stop) throw Error('failed deploy');
      deployed = true;
      return true;
    }
    if (s === 'deploy list -e development --json --non-interactive')
      return JSON.stringify(deployed ? deployments : []);
    if (s === 'install list -e development --json --non-interactive') {
      if (installed || (already && deployed)) return JSON.stringify([version]);
      return JSON.stringify(empty ? [] : [deployed ? outdated : { ...dev, appVersion: '3' }]);
    }
    if (s === 'install -e development --site ' + target + ' --product jira' + (empty ? '' : ' --upgrade')) {
      assert.ok(deployed);
      installed = true;
      return true;
    }
    assert.fail('Unexpected command ' + s);
  }
  return { cli, calls };
}
test('existing installation requires interactive login then upgrade', async () => {
  const { cli, calls } = mock({ account: false });
  await deploy(cli, yes, delayed);
  assert.deepEqual(calls.slice(0, 4), ['whoami', 'login', 'whoami', 'lint']);
  assert.equal(calls.filter((s) => s.endsWith('--upgrade')).length, 1);
});
test('minor update needs no extra install', async () => {
  const { cli, calls } = mock({ already: true });
  await deploy(cli, yes, delayed);
  assert.ok(!calls.some((s) => s.includes('--site') || s === 'login'));
});
test('clean site installs without upgrade', async () => {
  const { cli, calls } = mock({ empty: true });
  await deploy(cli, yes, delayed);
  assert.ok(calls.some((s) => s.endsWith('--product jira')));
});
test('cancellation cannot deploy', async () => {
  const { cli, calls } = mock();
  await assert.rejects(
    deploy(cli, async () => false, delayed),
    /Stopped/,
  );
  assert.ok(!calls.some((s) => s.startsWith('deploy')));
});
test('shared, unknown, wrong site and production refused', () => {
  for (const sample of [
    [dev, dev],
    [{ ...dev, site: 'wrong.atlassian.net' }],
    [{ ...dev, environment: 'production' }],
    [{ ...dev, product: 'Confluence' }],
    [{}],
  ]) {
    assert.throws(() => readInstallations(JSON.stringify(sample)));
  }
  assert.throws(() => readInstallations('no response'));
  assert.deepEqual(readInstallations('notice\n' + JSON.stringify([dev], null, 2)), dev);
});
test('failed, missing or ambiguous deployment cannot install', async () => {
  for (const settings of [
    { stop: true },
    { deployments: [] },
    { deployments: [success, success] },
    { deployments: [{ ...success, status: 'Failed' }] },
  ]) {
    const { cli, calls } = mock(settings);
    await assert.rejects(deploy(cli, yes, delayed));
    assert.ok(!calls.some((s) => s.includes('--site')));
  }
});
test('mismatched version and stale permissions never count as ready', async () => {
  for (const version of [outdated, { ...dev, appVersion: '3' }]) {
    await assert.rejects(deploy(mock({ version }).cli, yes, delayed), /not confirmed/);
  }
});
