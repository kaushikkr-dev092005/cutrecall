import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { loadSample, campaignDigest, compareHandoff, projectLinks, reconcileGraph } from '../packages/engine/src/index.ts';

async function openCheck(page: Page, enabled: boolean, truncated = false) {
  const { campaign } = loadSample(JSON.parse(readFileSync('static/workbench/public/samples/racing.json', 'utf8')));
  const item = { key: 'LIV-5', ari: 'ari:cloud:jira:cloud-1:issue/1005', status: 'Delivered', statusCategory: 'done' };
  const delta = reconcileGraph(campaign, [], [item], [{ issueKey: 'LIV-5', deliveryId: 'teaser', source: 'manual' }]);
  const comparison = compareHandoff(campaign, projectLinks(campaign, delta, 'LIV-1'), delta.joined);
  const saved = { campaign, revision: 1, digest: campaignDigest(campaign) };
  const run = { campaignIssue: 'LIV-1', returnedKeys: ['LIV-5'], revision: 1, source: 'teamwork-graph',
    reference: 'AB12CD34EF56', decisionDigest: 'reviewed-decision', at: '2026-12-20T10:00:00Z', query: 'jiraWorkItemHierarchy', delta, comparison, pages: 1, truncated };
  await page.addInitScript(({ saved, run, enabled }) => {
    Object.assign(window, { __bridge: { callBridge: async (method: string, request?: { functionKey?: string; payload?: Record<string, unknown> }) => {
      if (method === 'getContext') return { moduleKey: 'cutrecall-workbench', siteUrl: 'https://test.atlassian.net' };
      if (method === 'invoke') {
        if (request?.functionKey === 'getState') return { ok: true, data: saved };
        if (request?.functionKey === 'refreshGraph' && request.payload?.['digest'] === saved.digest && request.payload?.['issueKey'] === 'LIV-1') {
          return { ok: true, data: run };
        }
        if (request?.functionKey === 'confirmGraphPreview' && request.payload?.['reference'] === run.reference) {
          return { ok: true, data: { digest: run.comparison.projectedDigest } };
        }
        if (request?.functionKey === 'saveCampaign') {
          const payload = request.payload as { campaign: typeof saved.campaign; graphReview: { reference: string; decisionDigest: string } };
          sessionStorage.setItem('observed-save', JSON.stringify({ ...payload.graphReview, span: payload.campaign.restrictions[0]!.span }));
          return { ok: true, data: { revision: 2, digest: run.comparison.projectedDigest, graphReadAt: '2026-12-20T10:01:00Z' } };
        }
        if (request?.functionKey === 'platformCheck') return { ok: true, data: { checks: {
          teamworkGraph: { status: 'verified', detail: 'Echo answered' },
        } } };
        throw new Error('Unexpected resolver call');
      }
      if (method === 'isRovoEnabled') return enabled;
      if (method === 'openRovo') {
        sessionStorage.setItem('observed-chat', JSON.stringify(request));
        return true;
      }
      return {};
    } } });
  }, { saved, run, enabled });
  await page.goto('/');
  await page.getByTestId('tab-atlassian').click();
  await page.getByRole('button', { name: 'Run live check' }).click();
  await expect(page.getByTestId('int-teamworkGraph')).toContainText('unverified');
  await page.getByLabel('Campaign work item key').fill('LIV-1');
  await page.getByTestId('graph-refresh').click();
  await expect(page.getByTestId('handoff')).toBeVisible();
}

test('simulated bridge opens the agent with a reference only and previews before saving', async ({ page }) => {
  await openCheck(page, true);
  await expect(page.getByRole('heading', { name: 'Jira marks LIV-5 done. 12 frames are still restricted.' })).toBeVisible();
  await expect(page.getByTestId('handoff-item')).toContainText('240–251 → output 40–51');
  await expect(page.getByTestId('handoff-item')).toContainText('embargo-7 r1');
  await expect(page.getByTestId('handoff-item')).toContainText('2026-12-20T17:40:00+05:30');
  await expect(page.getByTestId('old-misses')).toContainText('Teaser · output 40–51');
  await expect(page.getByTestId('int-teamworkGraph')).toHaveText('teamworkGraph: verified');
  await expect(page.getByTestId('card-teaser')).toHaveCount(0);
  await page.getByTestId('ask-rovo').click();
  await expect(page.getByTestId('handoff')).toContainText('Opening chat alone');
  const chat = JSON.parse((await page.evaluate(() => sessionStorage.getItem('observed-chat'))) ?? '{}');
  expect(chat.agentKey).toBe('cutrecall-coordinator');
  expect(chat.prompt).toContain('AB12CD34EF56');
  expect(chat.prompt).not.toMatch(/LIV-5|40–51|Teaser|Ravi|240–251/);
  await expect(page.getByTestId('int-rovo')).toContainText('unverified');
  await page.getByTestId('apply-graph').click();
  await expect(page.getByTestId('card-teaser')).toHaveAttribute('data-status', 'hold');
  await expect(page.getByTestId('save')).toBeEnabled();
  await page.getByRole('button', { name: 'Inspect affected frames' }).click();
  await expect(page.getByTestId('inspector')).toContainText('Ravi Iyer');
  await expect(page.getByLabel('Output frame', { exact: true })).toHaveValue('40');
});

test('partial graph and disabled Rovo stay explicit on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCheck(page, false, true);
  await expect(page.getByTestId('graph-truncated')).toBeVisible();
  await expect(page.getByTestId('apply-graph')).toBeDisabled();
  await page.getByTestId('ask-rovo').click();
  await expect(page.getByTestId('handoff')).toContainText('Rovo is disabled');
  expect(await page.evaluate(() => sessionStorage.getItem('observed-chat'))).toBeNull();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('review survives navigation and later edits stay separate from the graph save', async ({ page }) => {
  await openCheck(page, true);
  await page.getByTestId('apply-graph').click();
  await expect(page.getByTestId('card-teaser')).toBeVisible();
  await page.getByTestId('tab-timeline').click();
  await page.getByTestId('plus-one').click();
  await page.getByTestId('save').click();
  await expect(page.getByRole('dialog')).toContainText('AB12CD34EF56');
  await expect(page.getByRole('dialog')).toContainText('later edits will stay unsaved');
  await page.getByRole('button', { name: 'Confirm save' }).click();
  await expect(page.getByText(/Saved r2 with Jira links checked at 2026-12-20T10:01:00Z/)).toBeVisible();
  expect(JSON.parse((await page.evaluate(() => sessionStorage.getItem('observed-save'))) ?? '{}')).toEqual({
    reference: 'AB12CD34EF56', decisionDigest: 'reviewed-decision', span: { start: 240, end: 252 },
  });
  await expect(page.getByTestId('card-bumper')).toHaveAttribute('data-status', 'hold');
  await expect(page.getByTestId('save')).toBeEnabled();
  await page.getByTestId('reset-saved').click();
  await expect(page.getByTestId('card-teaser')).toBeVisible();
  await expect(page.getByTestId('save')).toBeDisabled();
});
