import { expect, test, type Page } from '@playwright/test';
import { campaignDigest, compareHandoff, linkDelivery, projectLinks, reconcileGraph, type Campaign } from '../packages/engine/src/index.ts';
import { calls, installBridge, otioWithClips, overflowReport, plusOne, racing, savedState, type BridgeConfig } from './support.ts';

async function openLocal(page: Page, project: 'racing' | 'documentary' = 'racing') {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.getByTestId('load-' + project).click();
  await expect(page.getByTestId('ship-count')).toBeVisible();
}

async function saveThroughDialog(page: Page) {
  await page.getByTestId('save').click();
  await page.getByRole('button', { name: 'Confirm save' }).click();
}

/* ------------------------------------------------------------------ crashes */

test('clip names that match Object.prototype members import and map without crashing', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openLocal(page);
  await page.getByTestId('tab-challenge').click();
  const file = otioWithClips('Prototype cut', [['constructor', null], ['hasOwnProperty', 'toString'], ['__proto__', null]]);
  await page.getByTestId('otio-file').setInputFiles({ name: 'proto.otio', mimeType: 'application/json', buffer: Buffer.from(file) });
  await expect(page.getByTestId('import-preview')).toBeVisible();
  for (const ref of ['constructor', 'toString', '__proto__']) {
    await expect(page.getByLabel('Identity for ' + ref)).toHaveValue('');
  }
  await page.getByLabel('Identity for toString').selectOption('cam07@1');
  await expect(page.getByLabel('Identity for constructor')).toHaveValue('');
  await page.getByTestId('confirm-import').click();
  await expect(page.getByTestId('card-judge-judge-cut')).toBeVisible();
  expect(errors).toEqual([]);
});

test('an import that throws shows a recoverable message instead of a blank page', async ({ page }) => {
  await openLocal(page);
  await page.getByTestId('tab-challenge').click();
  // Nothing in the file can be trusted: a hostile rate and a clip count that exhaust the importer.
  const hostile = JSON.stringify({ OTIO_SCHEMA: 'Timeline.1', name: 'x', tracks: { OTIO_SCHEMA: 'Stack.1', children: [{ OTIO_SCHEMA: 'Track.1', kind: 'Video', children: [{ OTIO_SCHEMA: 'Clip.1', name: 'c', source_range: { OTIO_SCHEMA: 'TimeRange.1', start_time: { OTIO_SCHEMA: 'RationalTime.1', value: 0, rate: 24 }, duration: { OTIO_SCHEMA: 'RationalTime.1', value: 1e308, rate: 1e-308 } } }] }] } });
  await page.getByTestId('otio-file').setInputFiles({ name: 'hostile.otio', mimeType: 'application/json', buffer: Buffer.from(hostile) });
  await expect(page.getByTestId('challenge-panel')).toBeVisible();
  // Whatever the importer decided, the workbench is still alive and a good file still imports.
  await page.getByTestId('otio-file').setInputFiles('kit/fixtures/timelines/launch-v1.otio');
  await expect(page.getByTestId('import-preview')).toBeVisible();
});

test('a saved project that cannot be analysed opens the library with a message, not a blank page', async ({ page }) => {
  const broken = racing();
  const corrupt: Campaign = { ...broken, deliveries: broken.deliveries.map((d, i) => (i ? d : { ...d, publishAt: 'garbage' })) };
  await page.addInitScript((saved) => localStorage.setItem('cutrecall.local.v1', JSON.stringify(saved)), savedState(corrupt, 3));
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('could not be analysed');
  await expect(page.getByTestId('load-documentary')).toBeEnabled();
  await page.getByTestId('load-documentary').click();
  await expect(page.getByTestId('ship-count')).toContainText('on hold');
});

test('a project that cannot be analysed can be replaced by a fresh sample and saved over', async ({ page }) => {
  const broken = racing();
  const corrupt: Campaign = { ...broken, deliveries: broken.deliveries.map((d, i) => (i ? d : { ...d, publishAt: 'garbage' })) };
  await page.addInitScript((saved) => { if (!localStorage.getItem('cutrecall.local.v1')) localStorage.setItem('cutrecall.local.v1', JSON.stringify(saved)); }, savedState(corrupt, 3));
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('could not be analysed');
  await page.getByTestId('load-racing').click();
  await expect(page.getByTestId('ship-count')).toContainText('2 on hold');
  await expect(page.getByTestId('save')).toBeEnabled();
  await saveThroughDialog(page);
  await expect(page.getByText('Rev 4')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('ship-count')).toContainText('2 on hold');
});

test('the issue panel survives a malformed response and offers a retry after a failed call', async ({ page }) => {
  await installBridge(page, {
    context: { moduleKey: 'cutrecall-issue-panel', extension: { issue: { key: 'TEST-12' } } },
    rules: { issueContext: [
      { fail: { code: 'unavailable', error: 'Jira did not answer.' } },
      { data: { campaign: { label: 'Livery reveal', revision: 2, synthetic: true }, deliveries: 'not a list' } },
      { data: { campaign: { label: 'Livery reveal', revision: 2, synthetic: true }, deliveries: [{ id: 'bumper', label: 'Sponsor bumper', statusLabel: 'Hold', status: 'hold', headline: 'x', output: ['24'], owner: null, nextAction: 'Repair', path: null }] } },
    ] },
  });
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('Jira did not answer');
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('alert')).toContainText('Something went wrong');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('issue-panel')).toContainText('Sponsor bumper');
});

/* ------------------------------------------------------------------ backend calls */

test('every failure code gets plain guidance and a malformed bridge answer cannot blank the page', async ({ page }) => {
  const campaign = racing();
  await installBridge(page, { rules: {
    getState: { data: savedState(campaign) },
    saveCampaign: [
      { fail: { code: 'conflict', error: 'Campaign changed: you edited revision 1, current is 2.' } },
      { fail: { code: 'permission', error: 'Missing Jira scope.' } },
      { fail: { code: 'unavailable', error: 'Timed out.' } },
      { fail: { code: 'user', error: 'Delivery bumper has no render.' } },
      { fail: { code: 'internal', error: 'Storage write failed.' } },
      { reject: 'Bridge unreachable' },
      { nothing: true },
    ],
  } });
  await page.goto('/');
  await page.getByTestId('plus-one').click();
  const alert = page.getByRole('alert');
  const expectations = [
    /Campaign changed[\s\S]*Reload/,
    /Missing Jira scope[\s\S]*permission/,
    /Timed out[\s\S]*try again/i,
    /Delivery bumper has no render\./,
    /Storage write failed[\s\S]*try again/i,
    /Bridge unreachable[\s\S]*try again/i,
    /unexpected response/i,
  ];
  for (const expected of expectations) {
    await saveThroughDialog(page);
    await expect(alert).toContainText(expected);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('save')).toBeEnabled();
  }
  expect(await calls(page, 'saveCampaign')).toBe(expectations.length);
  await expect(page.getByTestId('end-inclusive')).toHaveValue('252');
});

test('a slow save is sent once, keeps its dialog open on Escape and completes', async ({ page }) => {
  const campaign = racing();
  const next = plusOne(campaign);
  await installBridge(page, { rules: {
    getState: { data: savedState(campaign) },
    saveCampaign: { delay: 600, data: { revision: 2, digest: campaignDigest(next) } },
  } });
  await page.goto('/');
  await page.getByTestId('plus-one').click();
  await page.getByTestId('save').click();
  await page.getByRole('button', { name: 'Confirm save' }).dblclick();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText('Saving…');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Rev 2')).toBeVisible();
  expect(await calls(page, 'saveCampaign')).toBe(1);
});

function graphRun(campaign: Campaign, truncated = false) {
  const item = { key: 'LIV-5', ari: 'ari:cloud:jira:cloud-1:issue/1005', status: 'Delivered', statusCategory: 'done' };
  const delta = reconcileGraph(campaign, [], [item], [{ issueKey: 'LIV-5', deliveryId: 'teaser', source: 'manual' }]);
  const comparison = compareHandoff(campaign, projectLinks(campaign, delta, 'LIV-1'), delta.joined);
  return { campaignIssue: 'LIV-1', returnedKeys: ['LIV-5'], revision: 1, source: 'teamwork-graph', reference: 'AB12CD34EF56', decisionDigest: 'reviewed-decision', at: '2026-12-20T10:00:00Z', query: 'jiraWorkItemHierarchy', delta, comparison, pages: 1, truncated };
}

async function openHandoff(page: Page, cfg: Partial<BridgeConfig> = {}, extra: BridgeConfig['rules'] = {}) {
  const campaign = racing();
  await installBridge(page, { ...cfg, rules: { getState: { data: savedState(campaign) }, refreshGraph: { data: graphRun(campaign) }, ...extra } });
  await page.goto('/');
  await page.getByTestId('tab-atlassian').click();
  await page.getByLabel('Campaign work item key').fill('LIV-1');
  await page.getByTestId('graph-refresh').click();
}

test('a Graph read that finishes after the saved revision changed cannot mark the Graph verified', async ({ page }) => {
  const next = plusOne(racing());
  await openHandoff(page, {}, {
    refreshGraph: { gate: true, data: graphRun(racing()) },
    saveCampaign: { data: { revision: 2, digest: campaignDigest(next) } },
  });
  await expect.poll(() => calls(page, 'refreshGraph')).toBe(1);
  await page.getByTestId('plus-one').click();
  await saveThroughDialog(page);
  await expect(page.getByText('Rev 2')).toBeVisible();
  await page.evaluate(() => (window as unknown as { __release: (k: string) => void }).__release('refreshGraph'));
  await expect(page.getByTestId('graph-refresh')).toBeEnabled();
  await expect(page.getByTestId('handoff')).toHaveCount(0);
  await expect(page.getByTestId('int-teamworkGraph')).toHaveText('teamworkGraph: unverified');
});

test('the Release clearance sync is sent once and a result for an older revision is not shown', async ({ page }) => {
  const campaign = racing();
  const next = plusOne(campaign);
  await installBridge(page, { rules: {
    getState: { data: savedState(campaign) },
    syncClearance: { gate: true, data: { updated: [{ key: 'LIV-5', value: 'Hold' }], skipped: [] } },
    saveCampaign: { data: { revision: 2, digest: campaignDigest(next) } },
    listDrafts: { data: [] },
  } });
  await page.goto('/');
  await page.getByTestId('tab-release').click();
  await page.getByTestId('sync-clearance').dblclick();
  await expect.poll(() => calls(page, 'syncClearance')).toBe(1);
  await page.getByTestId('plus-one').click();
  await saveThroughDialog(page);
  await expect(page.getByText('Rev 2')).toBeVisible();
  await page.evaluate(() => (window as unknown as { __release: (k: string) => void }).__release('syncClearance'));
  await expect(page.getByTestId('sync-clearance')).toBeEnabled();
  await expect(page.getByTestId('sync-result')).toHaveCount(0);
  expect(await calls(page, 'syncClearance')).toBe(1);
});

/* ------------------------------------------------------------------ simulated clock */

test('saving with a simulated publication clock says so plainly and shows the clock in the diff', async ({ page }) => {
  await openLocal(page);
  await page.getByTestId('as-of-input').fill('2026-12-20T17:50');
  await page.getByTestId('as-of-input').press('Enter');
  await page.getByTestId('save').click();
  const dialog = page.getByRole('dialog', { name: 'Review changes before saving' });
  await expect(dialog).toContainText('Release clock: Planning → ');
  await expect(dialog.getByTestId('asof-warning')).toContainText('simulated publication clock');
  await expect(dialog.getByTestId('asof-warning')).toContainText('not a real publication');
  await dialog.getByRole('button', { name: 'Confirm save' }).click();
  // The clock is now part of the saved revision. A later save must still say so.
  await page.getByTestId('plus-one').click();
  await page.getByTestId('save').click();
  await expect(page.getByRole('dialog')).toContainText('240–251 → 240–252');
  await expect(page.getByTestId('asof-warning')).toContainText('simulated publication clock');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByTestId('as-of-clear').click();
  await page.getByTestId('save').click();
  await expect(page.getByTestId('asof-warning')).toHaveCount(0);
});

/* ------------------------------------------------------------------ Rovo */

for (const mode of ['disabled', 'throws', 'openFails'] as const) {
  test(`Rovo ${mode}: the question is shown for manual use and never leaks results`, async ({ page }) => {
    await openHandoff(page, { rovo: mode });
    await expect(page.getByTestId('handoff')).toBeVisible();
    await page.getByTestId('ask-rovo').click();
    await expect(page.getByTestId('rovo-question')).toBeVisible();
    await expect(page.getByTestId('rovo-question')).toContainText('AB12CD34EF56');
    await expect(page.getByTestId('rovo-question')).not.toContainText(/LIV-5|Teaser|40|240|Ravi/);
    await expect(page.getByTestId('copy-rovo-question')).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem('observed-chat'))).toBeNull();
  });
}

test('the handoff panel fits a 390 px screen without clipped timecodes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openHandoff(page);
  await expect(page.getByTestId('handoff')).toBeVisible();
  expect(await overflowReport(page)).toEqual([]);
});

/* ------------------------------------------------------------------ security */

test('a hostile site URL cannot become a javascript link', async ({ page }) => {
  await installBridge(page, {
    context: { moduleKey: 'cutrecall-workbench', siteUrl: 'javascript:alert(document.domain)//' },
    rules: { getState: { data: savedState(linkDelivery(racing(), 'teaser', 'LIV-5', 'manual')) } },
  });
  await page.goto('/');
  await page.getByTestId('card-teaser').click();
  const link = page.getByTestId('path').locator('a.atl');
  await expect(link).toContainText('LIV-5');
  const href = await link.getAttribute('href');
  expect(href === null || /^https:/.test(href), String(href)).toBe(true);
});

test('downloads get safe file names even when the project id came from imported data', async ({ page }) => {
  const hostile = { ...racing(), id: 'x/../..\\evil"name' };
  await page.addInitScript((saved) => localStorage.setItem('cutrecall.local.v1', JSON.stringify(saved)), savedState(hostile));
  await page.goto('/');
  await page.getByTestId('tab-evidence').click();
  const download = page.waitForEvent('download');
  await page.getByTestId('download-evidence').click();
  expect((await download).suggestedFilename()).toMatch(/^[A-Za-z0-9._-]+$/);
});

/* ------------------------------------------------------------------ accessibility */

test('the still dialog traps focus, closes on Escape and returns focus to its opener', async ({ page }) => {
  await openLocal(page);
  const opener = page.getByTestId('still-open');
  await opener.click();
  const dialog = page.getByTestId('still-dialog');
  await expect(dialog).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-testid="still-dialog"]'))).toBe(true);
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    // A modal dialog keeps focus on itself or hands it to the browser; it never reaches the page behind.
    expect(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement?.closest('[data-testid="still-dialog"]')), 'tab ' + i).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('the save dialog closes on Escape and returns focus to the Save button', async ({ page }) => {
  await openLocal(page);
  await page.getByTestId('plus-one').click();
  await page.getByTestId('save').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('save')).toBeFocused();
});

test('async results are announced and the timeline tabs have a keyboard path', async ({ page }) => {
  await openLocal(page);
  await page.getByTestId('tab-release').click();
  await page.getByTestId('intake-text').fill('please hold the livery shot until 6 pm IST');
  await page.getByTestId('intake-draft').click();
  await expect(page.getByTestId('draft-review')).toBeVisible();
  await page.getByTestId('tab-release').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('tab-challenge')).toBeFocused();
  await expect(page.getByTestId('tab-challenge')).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('tab-timeline').click();
  const frame = page.getByLabel('Output frame', { exact: true });
  const before = Number(await frame.inputValue());
  await page.getByTestId('card-launch').focus();
  await page.keyboard.press('ArrowRight');
  await expect(frame).toHaveValue(String(before + 1));
  await page.keyboard.press('ArrowLeft');
  await expect(frame).toHaveValue(String(before));
  await expect(page.getByRole('region', { name: 'Source and output frames' })).toBeVisible();
});

test('the Jira release-sync result and intake errors are live regions', async ({ page }) => {
  await installBridge(page, { rules: {
    getState: { data: savedState(racing()) },
    syncClearance: { fail: { code: 'permission', error: 'No write access.' } },
    listDrafts: { fail: { code: 'unavailable', error: 'Drafts offline.' } },
  } });
  await page.goto('/');
  await page.getByTestId('tab-release').click();
  await expect(page.getByRole('alert').filter({ hasText: 'Drafts offline.' })).toBeVisible();
  await page.getByTestId('sync-clearance').click();
  await expect(page.getByRole('alert').filter({ hasText: 'No write access.' })).toBeVisible();
});

/* ------------------------------------------------------------------ layout */

test('every tab and overlay fits a 390 px screen in both sample projects', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const project of ['racing', 'documentary'] as const) {
    await openLocal(page, project);
    for (const tab of ['timeline', 'repair', 'verify', 'release', 'challenge', 'atlassian', 'lineage', 'evidence']) {
      await page.getByTestId('tab-' + tab).click();
      expect(await overflowReport(page), `${project} ${tab}`).toEqual([]);
    }
  }
  await openLocal(page);
  await page.getByTestId('tab-release').click();
  await page.getByTestId('intake-text').fill('Sponsor: hold Cam 07 frames 240-252 until 6 pm IST');
  await page.getByTestId('intake-draft').click();
  await expect(page.getByTestId('draft-review')).toBeVisible();
  expect(await overflowReport(page), 'draft review').toEqual([]);
  await page.getByTestId('still-open').click();
  await page.getByTestId('still-sample-legal').click();
  await expect(page.getByTestId('still-proposal')).toBeVisible();
  expect(await overflowReport(page), 'still dialog').toEqual([]);
});

test('the 320 px issue panel keeps long labels, owners and frames inside the screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const long = 'Aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  await installBridge(page, {
    context: { moduleKey: 'cutrecall-issue-panel', extension: { issue: { key: 'TEST-12' } } },
    rules: { issueContext: { data: {
      campaign: { label: 'Livery reveal ' + long, revision: 12, synthetic: true },
      generated: { role: 'editing ticket ' + long, summary: 's' },
      deliveries: [{ id: 'launch', label: 'Launch film ' + long, statusLabel: 'Takedown required', status: 'takedown-required', clearance: 'Takedown required', headline: '12 restricted frames at output 204–215, 120–131, 400–411', output: ['00:00:08:12', '204–215', '1000000–1000011'], owner: 'Dev Malhotra ' + long, nextAction: 'Repair output frames from 204', path: 'cam07 [240] → ' + long }],
    } } },
  });
  await page.goto('/');
  await expect(page.getByTestId('issue-panel')).toBeVisible();
  expect(await overflowReport(page)).toEqual([]);
});

/* ------------------------------------------------------------------ honesty labels */

test('local preview says Disconnected on every screen size and a manual link is not Jira data', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByTestId('environment')).toContainText('Disconnected');
  await page.getByTestId('load-racing').click();
  await expect(page.getByTestId('environment')).toBeVisible();
  await expect(page.getByTestId('environment')).toContainText('Disconnected');
  await page.getByTestId('tab-atlassian').click();
  await page.getByLabel('Work item key', { exact: true }).fill('LIV-5');
  await page.getByLabel('Delivery to map').selectOption('teaser');
  await page.getByTestId('manual-link').click();
  await expect(page.getByTestId('handoff')).toContainText('Manual simulation · No Atlassian data');
  await page.getByTestId('card-teaser').click();
  await expect(page.getByTestId('path').locator('.atl')).toContainText('manual link');
  await expect(page.getByTestId('inspector')).toContainText('Sample calibration footage');
  await page.getByTestId('tab-release').click();
  await expect(page.getByTestId('gate-teaser')).toContainText('manual');
});
