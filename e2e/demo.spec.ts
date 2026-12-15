import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';

mkdirSync('test-results/screens', { recursive: true });

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test('decisive demo path: one frame, repair, stale export, approval', async ({ page }) => {
  const t0 = Date.now();
  await page.getByTestId('load-racing').click();
  await expect(page.getByTestId('card-launch')).toHaveAttribute('data-status', 'hold');
  const firstFindingMs = Date.now() - t0;
  console.log(`first finding visible after ${firstFindingMs} ms (local preview, includes sample fetch)`);
  expect(firstFindingMs).toBeLessThan(15_000);
  await expect(page.getByTestId('card-short')).toHaveAttribute('data-status', 'hold');
  await expect(page.getByTestId('card-bumper')).toHaveAttribute('data-status', 'ready-under-checked-rules');
  await expect(page.getByTestId('card-bts')).toHaveAttribute('data-status', 'ready-under-checked-rules');
  await expect(page.getByTestId('end-inclusive')).toHaveValue('251');
  await page.screenshot({ path: 'test-results/screens/01-opening.png', fullPage: true });

  // +1 frame turns the bumper into a hold at output frame 24 showing camera frame 252.
  await page.getByTestId('plus-one').click();
  await expect(page.getByTestId('card-bumper')).toHaveAttribute('data-status', 'hold');
  await expect(page.getByTestId('end-inclusive')).toHaveValue('252');
  await page.getByTestId('card-bumper').click();
  await expect(page.getByTestId('inspector-headline')).toContainText('1 restricted frame at output 24');
  await expect(page.getByLabel('Output frame', { exact: true })).toHaveValue('24');
  await expect(page.getByTestId('inspector')).toContainText('source frame 252');
  await page.screenshot({ path: 'test-results/screens/02-plus-one.png', fullPage: true });

  // A repeated click recomputes rather than toggling.
  await page.getByTestId('plus-one').click();
  await expect(page.getByTestId('end-inclusive')).toHaveValue('253');
  await expect(page.getByTestId('inspector-headline')).toContainText('2 restricted frames at output 24–25');
  await page.getByRole('button', { name: 'Shrink restriction by one frame' }).click();

  // Minimum repair plan: shared edit + one-frame slip, cost 4, previewed without applying.
  await expect(page.getByTestId('plan-cost')).toHaveText('4');
  await expect(page.getByTestId('plan-status')).toContainText('Proven optimal');
  await expect(page.getByTestId('plan-actions')).toContainText('shared block "shared-reveal"');
  await expect(page.getByTestId('plan-actions')).toContainText('by +1 frame');
  await expect(page.getByTestId('reexports')).toContainText('3:');
  await page.getByTestId('preview-toggle').click();
  await expect(page.getByText('Repair preview · not applied')).toBeVisible();
  await expect(page.getByTestId('card-bumper')).not.toHaveAttribute('data-status', 'hold');
  await page.screenshot({ path: 'test-results/screens/03-repair-preview.png', fullPage: true });
  await page.getByTestId('preview-toggle').click();
  await expect(page.getByTestId('card-bumper')).toHaveAttribute('data-status', 'hold');

  // Stale export: corrected launch timeline with the old movie.
  await page.getByTestId('card-launch').click();
  await page.getByTestId('tab-verify').click();
  await page.getByTestId('timeline-pick').selectOption('launch-v2.otio');
  await expect(page.getByTestId('verification-label')).toHaveText(/Stale export/);
  await expect(page.getByTestId('stale-detail')).toContainText('cam07 frames 240–252 at output 204–216');
  await expect(page.getByTestId('card-launch')).toHaveAttribute('data-status', 'replacement-awaiting-verification');
  await page.getByTestId('approve').click();
  await expect(page.getByRole('alert')).toContainText('Cannot approve');
  await page.screenshot({ path: 'test-results/screens/04-stale-export.png', fullPage: true });

  await page.getByTestId('render-pick').selectOption('launch-v2.mp4');
  await expect(page.getByTestId('verification-label')).toHaveText(/Exact decoded match/);
  await expect(page.getByTestId('card-launch')).toHaveAttribute('data-status', 'awaiting-approval');
  await page.getByTestId('approve').click();
  await expect(page.getByTestId('card-launch')).toHaveAttribute('data-status', 'no-matching-restriction');

  // Evidence tells the same story.
  await page.getByTestId('tab-evidence').click();
  await expect(page.getByTestId('evidence-panel')).toContainText('Incomplete report');
  await expect(page.getByTestId('evidence-panel')).toContainText('Launch film');
});

test('Jira link (manual fallback in local preview) adds the teaser and changes the plan', async ({ page }) => {
  await page.getByTestId('load-racing').click();
  await expect(page.getByTestId('plan-cost')).toHaveText('3');
  await page.getByTestId('tab-atlassian').click();
  await expect(page.getByTestId('local-banner')).toBeVisible();
  await expect(page.getByTestId('int-teamworkGraph')).toContainText('disconnected');
  await page.getByLabel('Work item key', { exact: true }).fill('LIV-5');
  await page.getByLabel('Delivery to map').selectOption('teaser');
  await page.getByTestId('manual-link').click();
  await expect(page.getByTestId('card-teaser')).toHaveAttribute('data-status', 'hold');
  await page.getByTestId('tab-repair').click();
  await expect(page.getByTestId('plan-cost')).toHaveText('5');
  await page.getByTestId('card-teaser').click();
  await expect(page.getByTestId('inspector')).toContainText('Ravi Iyer');
});

test('Generational Recall on the independent project', async ({ page }) => {
  await page.getByTestId('load-documentary').click();
  await expect(page.getByTestId('card-trailer')).toHaveAttribute('data-status', 'hold');
  await expect(page.getByTestId('card-documentary')).toHaveAttribute('data-status', 'ready-under-checked-rules');
  await expect(page.getByTestId('card-regional')).toHaveAttribute('data-status', 'ready-under-checked-rules');
  await page.getByTestId('tab-lineage').click();
  await expect(page.getByTestId('generational-headline')).toContainText('5 independently exported deliveries');
  await page.getByTestId('card-insta').click();
  await expect(page.getByTestId('inspector')).toContainText('source frame 300');
  await page.screenshot({ path: 'test-results/screens/05-generational.png', fullPage: true });
});

test('unfamiliar OTIO import requires identity mapping before it counts', async ({ page }) => {
  await page.getByTestId('load-racing').click();
  await page.getByTestId('tab-challenge').click();
  const otio = JSON.stringify({
    OTIO_SCHEMA: 'Timeline.1',
    name: 'Judge cut',
    tracks: { OTIO_SCHEMA: 'Stack.1', children: [{ OTIO_SCHEMA: 'Track.1', kind: 'Video', children: [
      { OTIO_SCHEMA: 'Gap.1', source_range: { OTIO_SCHEMA: 'TimeRange.1', start_time: { OTIO_SCHEMA: 'RationalTime.1', value: 0, rate: 24 }, duration: { OTIO_SCHEMA: 'RationalTime.1', value: 10, rate: 24 } } },
      { OTIO_SCHEMA: 'Clip.1', name: 'mystery', source_range: { OTIO_SCHEMA: 'TimeRange.1', start_time: { OTIO_SCHEMA: 'RationalTime.1', value: 245, rate: 24 }, duration: { OTIO_SCHEMA: 'RationalTime.1', value: 20, rate: 24 } }, media_reference: { OTIO_SCHEMA: 'ExternalReference.1', target_url: 'C:/footage/A001_C007.mov', available_range: { OTIO_SCHEMA: 'TimeRange.1', start_time: { OTIO_SCHEMA: 'RationalTime.1', value: 0, rate: 24 }, duration: { OTIO_SCHEMA: 'RationalTime.1', value: 336, rate: 24 } } } },
    ] }] },
  });
  await page.getByTestId('otio-file').setInputFiles({ name: 'judge.otio', mimeType: 'application/json', buffer: Buffer.from(otio) });
  await expect(page.getByTestId('import-preview')).toContainText('no verified identity');
  await page.getByTestId('confirm-import').click();
  await expect(page.getByTestId('card-judge-judge-cut')).toHaveAttribute('data-status', 'review-required');
  await page.getByTestId('otio-file').setInputFiles({ name: 'judge2.otio', mimeType: 'application/json', buffer: Buffer.from(otio.replace('Judge cut', 'Judge cut two')) });
  await page.getByLabel('Identity for C:/footage/A001_C007.mov').selectOption('cam07@1');
  await page.getByLabel('New delivery name').fill('Judge two');
  await page.getByTestId('confirm-import').click();
  await expect(page.getByTestId('card-judge-judge-two')).toHaveAttribute('data-status', 'hold');
  await page.getByTestId('card-judge-judge-two').click();
  await expect(page.getByTestId('inspector-headline')).toContainText('7 restricted frames at output 10–16');
});

test('simulation is reversible and saving shows a diff', async ({ page }) => {
  await page.getByTestId('load-racing').click();
  await page.getByTestId('plus-one').click();
  await expect(page.getByText('Unsaved simulation')).toBeVisible();
  await page.getByTestId('save').click();
  await expect(page.getByRole('dialog')).toContainText('240–251 → 240–252');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByTestId('reset-saved').click();
  await expect(page.getByTestId('card-bumper')).toHaveAttribute('data-status', 'ready-under-checked-rules');
});
