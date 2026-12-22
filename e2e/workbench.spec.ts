import { campaignDigest, linkDelivery, loadSample } from '../packages/engine/src/index.ts';
import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function openRacing(page: Page) {
  await page.goto('/');
  await page.getByTestId('load-racing').click();
  await expect(page.getByTestId('card-launch')).toHaveAttribute('aria-pressed', 'true');
}

async function save(page: Page) {
  await page.getByTestId('save').click();
  await page.getByRole('button', { name: 'Confirm save' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('one frame selects the new hold, scrubs the real source and restores a saved selection', async ({ page }) => {
  await openRacing(page);
  await page.getByTestId('plus-one').click();
  await expect(page.getByTestId('card-bumper')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('inspector')).toContainText('source frame 252');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('path')).toContainText('cam07 [253]');
  await page.getByLabel('Scrub output frames').fill('0');
  await expect(page.getByTestId('path')).not.toContainText('cam07');
  await page.getByRole('button', { name: 'First affected' }).click();
  await expect(page.getByTestId('path')).toContainText('cam07 [252]');
  await save(page);
  await page.reload();
  await expect(page.getByTestId('card-bumper')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('end-inclusive')).toHaveValue('252');
  await page.getByTestId('reload-sample').click();
  await expect(page.getByTestId('end-inclusive')).toHaveValue('251');
  await page.getByTestId('reset-saved').click();
  await expect(page.getByTestId('end-inclusive')).toHaveValue('252');
});

test('switching projects preserves saved revisions and asks before discarding a simulation', async ({ page }) => {
  await openRacing(page);
  await page.getByTestId('plus-one').click();
  await save(page);
  await page.getByTestId('plus-one').click();
  await page.getByLabel('Switch sample').selectOption('documentary');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('end-inclusive')).toHaveValue('253');
  await page.getByLabel('Switch sample').selectOption('documentary');
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.getByTestId('ship-count')).toContainText('5 on hold');
  await page.getByTestId('tab-lineage').click();
  await page.locator('.lineage-item').filter({ hasText: 'Instagram ad' }).click();
  await expect(page.getByTestId('inspector')).toContainText('source frame 300');
  await page.getByLabel('Switch sample').selectOption('racing');
  await expect(page.getByTestId('end-inclusive')).toHaveValue('252');
});

test('an old browser tab cannot replace a newer revision', async ({ page, context }) => {
  await openRacing(page);
  const other = await context.newPage();
  await other.goto('/');
  await other.getByTestId('plus-one').click();
  await page.getByTestId('plus-one').click();
  await page.getByTestId('plus-one').click();
  await save(page);
  await save(other);
  await expect(other.getByRole('alert')).toContainText('Campaign changed');
  await other.getByText('Reload latest revision').click();
  await expect(other.getByTestId('end-inclusive')).toHaveValue('253');
});

test('sample fetch recovers, invalid boundaries are rejected, and downloaded evidence matches the board', async ({ page }) => {
  await page.route('**/samples/racing.json', r => r.fulfill({ status: 503 }), { times: 1 });
  await page.goto('/');
  await page.getByTestId('load-racing').click();
  await expect(page.getByRole('alert')).toContainText('503');
  await page.getByTestId('load-racing').click();
  const end = page.getByTestId('end-inclusive');
  await end.fill('999999999');
  await end.press('Enter');
  await expect(page.getByRole('alert')).toContainText('valid inclusive range');
  await expect(end).toHaveValue('251');
  await end.fill('252');
  await end.press('Enter');
  await page.getByTestId('tab-evidence').click();
  const event = page.waitForEvent('download');
  await page.getByTestId('download-evidence').click();
  const report = JSON.parse(await readFile(await (await event).path(), 'utf8'));
  expect(report.complete).toBe(false);
  expect(report.simulation).toBe(true);
  expect(report.restrictions[0].sourceSha256).toMatch(/^[0-9a-f]{64}$/);
  expect(report.incompleteBecause.join(' ')).toContain('bumper');
  expect(report.deliveries).toContainEqual(expect.objectContaining({ id: 'bumper', status: 'hold', affectedOutput: [{ start: 24, end: 25 }] }));
  expect(report.repair.cost).toBe(4);
});

test('library import goes directly to the file chooser and an invalid file is recoverable', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Use light theme' }).click();
  await page.getByRole('button', { name: /Import an OpenTimelineIO/ }).click();
  await page.getByRole('button', { name: /Sponsor embargo/ }).click();
  await expect(page.getByTestId('otio-file')).toBeFocused();
  await page.getByTestId('otio-file').setInputFiles({ name: 'bad.otio', mimeType: 'application/json', buffer: Buffer.from('{') });
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByTestId('otio-file').setInputFiles('kit/fixtures/timelines/launch-v1.otio');
  await expect(page.getByTestId('import-preview')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Use dark theme' })).toBeVisible();
});

test('narrow Jira issue panel uses the Forge bridge contract and shows next action', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.addInitScript(() => {
    Object.assign(window, { __bridge: { callBridge: async (method: string, request?: { functionKey: string }) => {
      if (method === 'getContext') return { moduleKey: 'cutrecall-issue-panel', extension: { issue: { key: 'TEST-12' } } };
      if (method === 'invoke' && request?.functionKey === 'issueContext') return { ok: true, data: {
        campaign: { label: 'Livery reveal', revision: 2, synthetic: true },
        deliveries: [{ id: 'bumper', label: 'Sponsor bumper', statusLabel: 'Hold', status: 'hold', headline: '1 restricted frame at output 24', output: ['24'], owner: 'Dev Malhotra', nextAction: 'Repair output frames from 24' }],
      } };
      return {};
    } } });
  });
  await page.goto('/');
  await expect(page.getByTestId('issue-panel')).toContainText('Dev Malhotra');
  await expect(page.getByTestId('issue-panel')).toContainText('Output frames 24');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('all three replacement exports can be verified, approved and reopened without a hold', async ({ page }) => {
  await openRacing(page);
  await page.getByTestId('plus-one').click();
  await page.getByTestId('tab-verify').click();
  for (const id of ['launch', 'short', 'bumper']) {
    await page.getByTestId('card-' + id).click();
    await page.getByTestId('timeline-pick').selectOption(id + '-v2.otio');
    await expect(page.getByTestId('verification-label')).toContainText('Stale export');
    await page.getByTestId('render-pick').selectOption(id + '-v2.mp4');
    await expect(page.getByTestId('verification-label')).toContainText('Exact decoded match');
    await expect(page.getByTestId('card-' + id)).toHaveAttribute('data-status', 'awaiting-approval');
    await page.getByTestId('approve').click();
    await expect(page.getByTestId('card-' + id)).toHaveAttribute('data-status', /no-matching-restriction|ready-under-checked-rules/);
  }
  await expect(page.getByTestId('ship-count')).toContainText('4 ready');
  await save(page);
  await page.reload();
  await expect(page.getByTestId('ship-count')).toContainText('0 on hold');
  await expect(page.getByTestId('ship-count')).toContainText('4 ready');
  await page.getByTestId('tab-atlassian').click();
  await expect(page.getByTestId('dry-run').locator('tbody tr')).toHaveCount(0);
  await page.getByTestId('tab-evidence').click();
  const event = page.waitForEvent('download');
  await page.getByTestId('download-evidence').click();
  const report = JSON.parse(await readFile(await (await event).path(), 'utf8'));
  expect(report.simulation).toBe(false);
  expect(report.savedRevision).toBe(2);
  expect(report.incompleteBecause.every((reason: string) => reason.startsWith('integration '))).toBe(true);
});

test('publication clock keeps already-public restrictions separate from ready deliveries', async ({ page }) => {
  await openRacing(page);
  await page.getByTestId('tab-challenge').click();
  await page.getByLabel('Simulate as of').selectOption('2026-12-20T17:30:00+05:30');
  await expect(page.getByTestId('card-launch')).toHaveAttribute('data-status', 'takedown-required');
  await expect(page.getByTestId('card-short')).toHaveAttribute('data-status', 'hold');
  await expect(page.getByTestId('ship-count')).toContainText('2 ready');
  await page.getByLabel('Simulate as of').selectOption('2026-12-20T18:00:00+05:30');
  await expect(page.getByTestId('card-launch')).toHaveAttribute('data-status', 'published');
  await expect(page.getByTestId('ship-count')).toContainText('3 published');
  await page.getByRole('button', { name: 'Return to planning' }).click();
  await expect(page.getByTestId('ship-count')).toContainText('2 on hold');
});

test('teaser replacement leaves launch and short on hold after save', async ({ page }) => {
  await openRacing(page);
  await page.getByTestId('tab-atlassian').click();
  await page.getByLabel('Work item key', { exact: true }).fill('LIV-5');
  await page.getByTestId('manual-link').click();
  await page.getByTestId('card-teaser').click();
  await page.getByTestId('tab-verify').click();
  await page.getByTestId('timeline-pick').selectOption('teaser-v2.otio');
  await expect(page.getByTestId('verification-label')).toContainText('Stale export');
  await page.getByTestId('approve').click();
  await expect(page.getByRole('alert')).toContainText('Cannot approve');
  await page.getByTestId('render-pick').selectOption('teaser-v2.mp4');
  await expect(page.getByTestId('verification-label')).toContainText('Exact decoded match');
  await expect(page.getByTestId('card-teaser')).toHaveAttribute('data-status', 'awaiting-approval');
  await page.getByTestId('approve').click();
  await save(page);
  await page.reload();
  await expect(page.getByTestId('card-teaser')).toHaveAttribute('data-status', /ready-under-checked-rules|no-matching-restriction/);
  for (const id of ['launch', 'short']) await expect(page.getByTestId('card-' + id)).toHaveAttribute('data-status', 'hold');
});

test('an older sample can add the new render evidence without resetting saved links', async ({ page }) => {
  const bundle = JSON.parse(await readFile('static/workbench/public/samples/racing.json', 'utf8'));
  const { campaign } = loadSample(bundle);
  const old = linkDelivery({
    ...campaign,
    edits: campaign.edits.filter(e => !(e.id === 'teaser' && e.revision === 2)),
    manifests: campaign.manifests.filter(m => m.fileName !== 'teaser-v2.mp4'),
    mediaReports: campaign.mediaReports.filter(m => m.fileName !== 'teaser-v2.mp4'),
  }, 'teaser', 'LIV-5', 'manual');
  await page.addInitScript(saved => localStorage.setItem('cutrecall.local.v1', JSON.stringify(saved)),
    { campaign: old, revision: 8, digest: campaignDigest(old) });
  await page.goto('/');
  await page.getByTestId('card-teaser').click();
  await page.getByTestId('tab-verify').click();
  await page.getByTestId('timeline-pick').selectOption('teaser-v2.otio');
  await page.getByTestId('render-pick').selectOption('teaser-v2.mp4');
  await expect(page.getByTestId('verification-label')).toContainText('Exact decoded match');
  await page.getByTestId('tab-release').click();
  await expect(page.getByTestId('gate-teaser')).toContainText('LIV-5');
});
