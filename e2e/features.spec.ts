import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';

mkdirSync('test-results/screens', { recursive: true });

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.getByTestId('load-racing').click();
  await expect(page.getByTestId('card-launch')).toHaveAttribute('data-status', 'hold');
});

test('safety margin: the bumper reads 0 frames of margin before +1 frame', async ({ page }) => {
  await expect(page.getByTestId('margin-bumper')).toContainText('0 frames of margin (next: source 252)');
  await expect(page.getByTestId('margin-bts')).toContainText('15 min after the lift');
  await page.getByTestId('plus-one').click();
  await expect(page.getByTestId('card-bumper')).toHaveAttribute('data-status', 'hold');
  await expect(page.getByTestId('margin-bumper')).toHaveCount(0);
});

test('release gate preview refuses the held cut with frames and lift time', async ({ page }) => {
  await page.getByTestId('tab-release').click();
  await expect(page.getByTestId('gate-launch')).toContainText('Refused. Launch film is on Hold: output frames 204–215 show cam07@1 frames 240–251');
  await expect(page.getByTestId('gate-launch')).toContainText('lifts 2026-12-20 18:00 +05:30 (12:30 UTC)');
  await expect(page.getByTestId('gate-bumper')).toContainText('Allowed');
  await page.screenshot({ path: 'test-results/screens/10-release-gate.png', fullPage: true });
});

test('embargo intake: a pasted message becomes a reviewed restriction that holds the bumper', async ({ page }) => {
  await page.getByTestId('tab-release').click();
  await page.getByTestId('intake-text').fill('Sponsor: hold Cam 07 frames 240-252 until 6 pm IST');
  await page.getByTestId('intake-draft').click();
  await expect(page.getByTestId('draft-review')).toContainText('240–252');
  await expect(page.getByTestId('draft-impact')).toContainText('Sponsor bumper: Ready under checked rules → Hold at output 24');
  await page.screenshot({ path: 'test-results/screens/11-intake-review.png', fullPage: true });
  await page.getByTestId('draft-confirm').click();
  await expect(page.getByTestId('card-bumper')).toHaveAttribute('data-status', 'hold');
  await expect(page.getByTestId('end-inclusive')).toHaveValue('252');
  await page.getByTestId('save').click();
  await expect(page.getByRole('dialog', { name: 'Review changes before saving' })).toContainText('Livery reveal embargo: 240–251 → 240–252');
});

test('intake questions block confirmation', async ({ page }) => {
  await page.getByTestId('tab-release').click();
  await page.getByTestId('intake-text').fill('please hold the livery shot until 6 pm IST');
  await page.getByTestId('intake-draft').click();
  await expect(page.getByTestId('draft-questions')).toContainText('Which source is restricted?');
  await expect(page.getByTestId('draft-confirm')).toBeDisabled();
});

test('recall from a still: the screenshot from legal finds cam07 and traces the restriction', async ({ page }) => {
  await page.getByTestId('plus-one').click();
  await page.getByTestId('plus-one').click();
  await page.getByTestId('still-open').click();
  await page.getByTestId('still-sample-legal').click();
  await expect(page.getByTestId('still-matches')).toContainText('cam07@1 frame 24');
  await expect(page.getByTestId('still-proposal')).toContainText('Proposed restriction');
  await page.screenshot({ path: 'test-results/screens/12-still.png', fullPage: true });
  await page.getByTestId('still-end').fill('251');
  await page.getByTestId('still-apply').click();
  await expect(page.getByTestId('still-dialog')).toHaveCount(0);
  await expect(page.getByTestId('end-inclusive')).toHaveValue('251');
  await expect(page.getByTestId('card-bumper')).toHaveAttribute('data-status', 'ready-under-checked-rules');
});

test('recall from a still: a grab from a vertical short still matches through crop regions', async ({ page }) => {
  await page.getByTestId('still-open').click();
  await page.getByTestId('still-sample-vertical').click();
  await expect(page.getByTestId('still-matches')).toContainText('vertical 9:16');
  await expect(page.getByTestId('still-matches')).toContainText('cam07@1 frame 24');
});

test('as-of clock: live cuts inside the embargo need takedown', async ({ page }) => {
  await page.getByTestId('as-of-input').fill('2026-12-20T17:50');
  await page.getByTestId('as-of-input').press('Enter');
  await expect(page.getByTestId('card-launch')).toHaveAttribute('data-status', 'takedown-required');
  await expect(page.getByTestId('card-short')).toHaveAttribute('data-status', 'takedown-required');
  await expect(page.getByTestId('card-launch')).toContainText('Published: takedown required');
  await expect(page.getByTestId('ship-count')).toContainText('2 live, takedown required');
  await page.screenshot({ path: 'test-results/screens/13-takedown.png', fullPage: true });
  await page.getByTestId('as-of-clear').click();
  await expect(page.getByTestId('card-launch')).toHaveAttribute('data-status', 'hold');
});

test('corrected timeline export downloads an OTIO file for the repaired bumper', async ({ page }) => {
  await page.getByTestId('plus-one').click();
  await page.getByTestId('tab-repair').click();
  await expect(page.getByTestId('export-otio')).toContainText('Sponsor bumper (.otio)');
  const wait = page.waitForEvent('download');
  await page.getByTestId('export-otio-bumper').click();
  const d = await wait;
  expect(d.suggestedFilename()).toMatch(/^bumper-r\d+\.otio$/);
  await expect(page.getByTestId('export-otio-result')).toContainText('downloaded');
  const doc = JSON.parse(readFileSync((await d.path())!, 'utf8'));
  expect(doc.OTIO_SCHEMA).toBe('Timeline.1');
  expect(doc.metadata.cutrecall.derivedFrom).toMatchObject({ id: 'bumper', revision: 1 });
});
