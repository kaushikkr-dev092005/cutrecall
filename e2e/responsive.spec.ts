import { expect, test } from '@playwright/test';

test('390 px viewport: no horizontal page overflow, decision visible', async ({ page }, testInfo) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByTestId('load-racing')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `test-results/screens/library-${testInfo.project.name}.png`, fullPage: true });
  await page.getByTestId('load-racing').click();
  await expect(page.getByTestId('card-launch')).toHaveAttribute('data-status', 'hold');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.getByTestId('plus-one').click();
  await expect(page.getByTestId('card-bumper')).toHaveAttribute('data-status', 'hold');
  await expect(page.getByTestId('card-bumper')).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: `test-results/screens/06-${testInfo.project.name}.png`, fullPage: true });
  for (const tab of ['repair', 'verify', 'release', 'challenge', 'atlassian', 'lineage', 'evidence', 'timeline']) {
    await page.getByTestId('tab-' + tab).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), tab).toBeLessThanOrEqual(0);
  }
});
