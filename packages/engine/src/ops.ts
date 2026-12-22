/** Pure, immutable campaign operations. Every function returns a new campaign and never mutates input. */
import { analyzeCampaign } from './analysis.ts';
import { pictureDigest, CampaignIndex } from './graph.ts';
import { editKey, type Approval, type ApprovalScope, type Campaign, type Delivery, type EditRevision, type Person, type Restriction } from './model.ts';
import { parseInstant } from './time.ts';
import { span } from './interval.ts';
import { digestOf } from './hash.ts';

export const EMPTY_FINDINGS_DIGEST = digestOf({ v: [], r: [] });

function updateDelivery(c: Campaign, id: string, f: (d: Delivery) => Delivery): Campaign {
  if (!c.deliveries.some((d) => d.id === id)) throw new Error(`Unknown delivery ${id}`);
  return { ...c, deliveries: c.deliveries.map((d) => (d.id === id ? f(d) : d)) };
}

/** Change a restriction's frames. Creates a new restriction revision, preserving the old one's identity. */
export function setRestrictionSpan(c: Campaign, id: string, start: number, endExclusive: number): Campaign {
  const r = c.restrictions.find((x) => x.id === id);
  if (!r) throw new Error(`Unknown restriction ${id}`);
  const s = span(start, endExclusive);
  if (s.end <= s.start) throw new RangeError('Restriction must cover at least one frame');
  return { ...c, restrictions: c.restrictions.map((x) => (x.id === id ? ({ ...x, span: s, revision: x.revision + 1 } as Restriction) : x)) };
}

export function setRestrictionLift(c: Campaign, id: string, before: string): Campaign {
  parseInstant(before);
  if (!c.restrictions.some((x) => x.id === id)) throw new Error(`Unknown restriction ${id}`);
  return { ...c, restrictions: c.restrictions.map((x) => (x.id === id ? { ...x, before, revision: x.revision + 1 } : x)) };
}

export function setPublishAt(c: Campaign, deliveryId: string, publishAt: string): Campaign {
  parseInstant(publishAt);
  return updateDelivery(c, deliveryId, (d) => ({ ...d, publishAt }));
}

/** Set or clear the as-of clock. Deliveries published at or before it are treated as live. */
export function setAsOf(c: Campaign, asOf: string | null): Campaign {
  if (asOf === null) {
    const { asOf: _a, ...rest } = c;
    return rest;
  }
  parseInstant(asOf);
  return { ...c, asOf };
}

export function setRegionOutlet(c: Campaign, deliveryId: string, region: string, outlet: string): Campaign {
  return updateDelivery(c, deliveryId, (d) => ({ ...d, region, outlet }));
}

/** Add imported edit revisions. Rejects a revision key that already exists with different content. */
export function addEdits(c: Campaign, edits: readonly EditRevision[]): Campaign {
  const existing = new Map(c.edits.map((e) => [editKey(e), e]));
  const add: EditRevision[] = [];
  for (const e of edits) {
    const prev = existing.get(editKey(e));
    if (prev) {
      if (prev.sourceDigest !== e.sourceDigest) throw new Error(`${editKey(e)} already exists with different content; import it as a new revision`);
      continue;
    }
    add.push(e);
  }
  return { ...c, edits: [...c.edits, ...add] };
}

export function nextRevision(c: Campaign, editId: string): number {
  return Math.max(0, ...c.edits.filter((e) => e.id === editId).map((e) => e.revision)) + 1;
}

/** Point a delivery at another timeline revision. The attached render stays until replaced, so a stale export is visible. */
export function setDeliveryEdit(c: Campaign, deliveryId: string, edit: { id: string; revision: number }): Campaign {
  if (!c.edits.some((e) => editKey(e) === editKey(edit))) throw new Error(`Timeline ${editKey(edit)} is not loaded`);
  return updateDelivery(c, deliveryId, (d) => ({ ...d, edit: { id: edit.id, revision: edit.revision } }));
}

export function addDelivery(c: Campaign, d: Delivery): Campaign {
  if (c.deliveries.some((x) => x.id === d.id)) throw new Error(`Delivery ${d.id} already exists`);
  parseInstant(d.publishAt);
  return { ...c, deliveries: [...c.deliveries, d] };
}

export function removeDelivery(c: Campaign, id: string): Campaign {
  return { ...c, deliveries: c.deliveries.filter((d) => d.id !== id) };
}

export function attachRender(c: Campaign, deliveryId: string, sha256: string, fileName: string, by: string, at: string): Campaign {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new RangeError('SHA-256 must be 64 lowercase hex characters');
  return updateDelivery(c, deliveryId, (d) => ({ ...d, render: { artifactSha256: sha256, fileName, attachedAt: at, attachedBy: by } }));
}

/**
 * Record a human approval. Refused unless the delivery has no hold or open review and its render
 * is verified against the current timeline. The approval binds the exact digests the reviewer saw.
 * `expectedDigest` protects against approving a campaign that changed after the reviewer opened it.
 */
export function approve(c: Campaign, deliveryId: string, reviewer: Person, scope: ApprovalScope, at: string, expectedDigest?: string): Campaign {
  const a = analyzeCampaign(c);
  if (expectedDigest && expectedDigest !== a.campaignDigest) throw new Error('Stale approval: the campaign changed after you opened it. Reload and review again.');
  const d = a.deliveries.find((x) => x.delivery.id === deliveryId);
  if (!d) throw new Error(`Unknown delivery ${deliveryId}`);
  if (d.status === 'hold' || d.status === 'takedown-required' || d.status === 'review-required') throw new Error(`Cannot approve: ${d.label} (${d.headline})`);
  if (!d.verification.ok) throw new Error(`Cannot approve: ${d.verification.label}. ${d.verification.message}`);
  const ix = new CampaignIndex(c);
  const e = ix.edit(editKey(d.delivery.edit))!;
  const approval: Approval = {
    id: digestOf([deliveryId, scope, at, reviewer.name]).slice(0, 16),
    deliveryId,
    scope,
    subject: {
      editKey: editKey(d.delivery.edit),
      pictureDigest: pictureDigest(e),
      ...(d.delivery.render ? { artifactSha256: d.delivery.render.artifactSha256 } : {}),
      publishAt: d.delivery.publishAt,
      findingsDigest: d.findingsDigest,
    },
    reviewer,
    decision: 'approved',
    at,
  };
  return { ...c, approvals: [...c.approvals, approval] };
}

/** Lock or unlock a delivery so the planner cannot change it. */
export function setLocked(c: Campaign, deliveryId: string, locked: boolean): Campaign {
  return updateDelivery(c, deliveryId, (d) => ({ ...d, locked }));
}

/** A Jira link (from Teamwork Graph or a labeled manual mapping) brings a catalogued delivery into the analysis. */
export function linkDelivery(c: Campaign, deliveryId: string, issueKey: string, source: 'teamwork-graph' | 'jira-rest' | 'manual' | 'sample-fixture'): Campaign {
  const pending = c.pendingDeliveries?.find((d) => d.id === deliveryId);
  if (pending) {
    return { ...c, pendingDeliveries: c.pendingDeliveries!.filter((d) => d.id !== deliveryId), deliveries: [...c.deliveries, { ...pending, jira: { key: issueKey, source } }] };
  }
  return updateDelivery(c, deliveryId, (d) => ({ ...d, jira: { key: issueKey, source } }));
}

/** A link disappeared. The delivery stays in the analysis and requires reconciliation; it is never cleared silently. */
export function markLinkRemoved(c: Campaign, issueKey: string): Campaign {
  return { ...c, deliveries: c.deliveries.map((d) => (d.jira?.key === issueKey ? { ...d, jira: { ...d.jira, removed: true } } : d)) };
}