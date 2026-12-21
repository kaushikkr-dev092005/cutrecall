/**
 * Installed-mode flows through a simulated Forge bridge: the issue panel's policy and clock notes,
 * retiring a mapping, and creating Jira work. Every payload the workbench sends is also run through
 * the server's own validators, so the two sides cannot drift apart unnoticed.
 */
import { expect, test } from '@playwright/test';
import { analyzeCampaign, planRepairs, proposeIncident } from '../packages/engine/src/index.ts';
import * as input from '../backend/input.ts';
import { installBridge, racing, savedState } from './support.ts';

type Sent = { key: string; payload: Record<string, unknown> };
const calls = (page: import('@playwright/test').Page) => page.evaluate(() => (window as unknown as { __calls: Sent[] }).__calls);

test('the issue panel shows a policy source that needs review and says when the saved clock is simulated', async ({ page }) => {
  await installBridge(page, {
    context: { moduleKey: 'cutrecall-issue-panel', extension: { issue: { key: 'LIV-4' } } },
    rules: { issueContext: { data: {
      campaign: { label: 'Livery reveal', revision: 3, synthetic: true },
      deliveries: [{ id: 'bts', label: 'Behind the scenes', statusLabel: 'Ready under checked rules', status: 'ready-under-checked-rules', clearance: 'Clear', headline: 'Uses restricted frames outside the active window', output: [], owner: null, nextAction: 'None under checked rules', path: null,
        policyReview: 'Sponsor embargo: its Confluence page has not been checked in the last 24 hours. Check policy sources in CutRecall.', simulatedClock: '2026-12-20T13:30:00Z' }],
    } } },
  });
  await page.goto('/');
  const panel = page.getByTestId('issue-panel');
  await expect(panel.getByTestId('policy-review-bts')).toContainText('Policy source needs review');
  await expect(panel.getByTestId('policy-review-bts')).toContainText('has not been checked in the last 24 hours');
  await expect(panel).toContainText('simulated clock');
  await expect(panel).toContainText('real time');
});

test('a reviewed mapping can be retired, and the request is one the server accepts', async ({ page }) => {
  const campaign = racing();
  await installBridge(page, { rules: {
    getState: { data: savedState(campaign) },
    reviewMapping: { data: { previous: 'launch', next: 'short' } },
    retireMapping: { data: { issueKey: 'LIV-1', remaining: 0 } },
  } });
  await page.goto('/');
  await page.getByTestId('tab-atlassian').click();
  await page.getByRole('textbox', { name: 'Work item key', exact: true }).fill('LIV-1');
  await page.getByLabel('Delivery to map').selectOption('short');
  await page.getByTestId('manual-link').click();
  // Only an existing mapping can be retired, and the screen says what that does.
  const retire = page.getByRole('button', { name: 'Retire the current mapping' });
  await expect(retire).toBeVisible();
  await expect(page.getByText('the release gate stops checking LIV-1')).toBeVisible();
  await retire.click();
  await expect(page.getByRole('status').filter({ hasText: 'Retired the mapping for LIV-1' })).toBeVisible();
  const sent = (await calls(page)).find((c) => c.key === 'retireMapping')!;
  expect(sent.payload).toMatchObject({ campaignId: campaign.id, expectedRevision: 1, issueKey: 'LIV-1', previous: 'launch' });
  expect(() => input.savedTarget(sent.payload)).not.toThrow();
  expect(input.issueKey(sent.payload['issueKey'])).toBe('LIV-1');
});

test('creating Jira work sends requests the server accepts and reports links that wait for a retry', async ({ page }) => {
  const campaign = racing();
  const analysis = analyzeCampaign(campaign);
  const proposal = proposeIncident(campaign, analysis, planRepairs(campaign, { mode: 'preserve-launch' }, analysis), 'inst-1');
  await installBridge(page, { rules: {
    getState: { data: savedState(campaign) },
    listProjects: { data: [{ id: '1', key: 'LIV', name: 'Livery test', issueTypes: [{ id: '10001', name: 'Task', subtask: false, fields: ['summary', 'description', 'labels', 'assignee'], required: ['summary', 'project', 'issuetype'] }] }] },
    previewIncident: { data: { proposal, campaignId: campaign.id, revision: 1, plan: { cost: 3, status: 'optimal', chosen: [] } } },
    commitIncident: { data: {
      results: proposal.issues.map((i, n) => ({ role: i.role, summary: i.summary, outcome: 'created', key: `LIV-${20 + n}`, detail: 'unassigned' })),
      links: [{ from: 'LIV-21', to: 'LIV-20', outcome: 'linked', detail: 'Relates' }, { from: 'LIV-22', to: 'LIV-20', outcome: 'retry', detail: 'another request is writing this link' }, { from: 'LIV-23', to: 'LIV-20', outcome: 'failed', detail: 'HTTP 400' }],
    } },
  } });
  await page.goto('/');
  await page.getByTestId('tab-atlassian').click();
  await page.getByRole('button', { name: 'Choose test project…' }).click();
  await page.getByLabel('Project', { exact: true }).selectOption('LIV');
  await page.getByLabel('Issue type').selectOption('10001');
  await page.getByRole('button', { name: /Server dry run/ }).click();
  await page.getByTestId('commit-jira').click();
  const result = page.getByTestId('jira-result');
  await expect(result).toContainText('1 link created');
  await expect(result).toContainText('1 waiting for a retry');
  await expect(result).toContainText('1 failed');
  await expect(result).toContainText('Run again to finish');

  const sent = await calls(page);
  const preview = sent.find((c) => c.key === 'previewIncident')!;
  expect(() => input.savedTarget(preview.payload)).not.toThrow();
  expect(() => input.planOptions(preview.payload['planOptions'])).not.toThrow();
  const commit = sent.find((c) => c.key === 'commitIncident')!;
  const parsed = input.commitRequest(commit.payload);
  expect(parsed).toMatchObject({ campaignId: campaign.id, expectedRevision: 1, projectKey: 'LIV', issueTypeId: '10001', incidentRevision: proposal.incidentRevision });
});
