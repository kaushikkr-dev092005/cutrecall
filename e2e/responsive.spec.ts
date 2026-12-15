import { expect, test } from '@playwright/test';

test('390 px viewport: no horizontal page overflow, decision visible', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.getByTestId('load-racing').click();
  await expect(page.getByTestId('card-launch')).toHaveAttribute('data-status', 'hold');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.getByTestId('plus-one').click();
  await expect(page.getByTestId('card-bumper')).toHaveAttribute('data-status', 'hold');
  await page.screenshot({ path: 'test-results/screens/06-mobile.png', fullPage: true });
});
