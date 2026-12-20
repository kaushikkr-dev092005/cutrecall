/** Access checks for data copied from Jira. Do not send Jira's raw errors to the client. */
import type { Campaign, DraftSource } from '../packages/engine/src/index.ts';
import { UserError, type JiraPort } from './ports.ts';

export async function visibleIssue(jira: JiraPort | undefined, key: string) {
  if (!jira || !/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) return false;
  try { return (await jira.issue(key))?.key === key; }
  catch { return false; }
}

export async function visibleSource(jira: JiraPort | undefined, source: Partial<DraftSource>) {
  if (!source.issueKey) return !source.commentId;
  if (!jira) return false;
  if (!source.commentId) return visibleIssue(jira, source.issueKey);
  try {
    const current = await jira.comment(source.issueKey, source.commentId);
    return current.id === source.commentId &&
      (!source.text || current.text.slice(0, source.text.length) === source.text) &&
      (!source.author || current.author === source.author);
  } catch { return false; }
}

export async function requireSources(jira: JiraPort | undefined, c: Campaign) {
  const denied = () => new UserError('Campaign evidence is no longer visible or has changed. Verify your Jira access and refresh.');
  const keys = new Set([...c.deliveries, ...(c.pendingDeliveries ?? [])].flatMap(d => d.jira ? [d.jira.key] : []));
  if (c.campaignIssueKey) keys.add(c.campaignIssueKey);
  for (const key of keys) if (!await visibleIssue(jira, key)) throw denied();
  for (const { evidence } of c.restrictions) {
    const match = evidence?.ref.match(/^([A-Z][A-Z0-9_]+-\d+)(?:#comment-(\d+))?$/);
    if (match && !await visibleSource(jira, { issueKey: match[1], commentId: match[2], text: evidence?.excerpt })) throw denied();
  }
}
