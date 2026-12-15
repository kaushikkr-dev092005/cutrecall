import {
  assetKey,
  editKey,
  type AssetRevision,
  type Campaign,
  type ChildRef,
  type EditRevision,
  type ProvenanceManifest,
} from './model.ts';
import { digestOf } from './hash.ts';

export type NodeKey = string; // 'asset:cam07@1' | 'edit:launch@2'

export const assetNode = (a: { id: string; revision: number }): NodeKey => `asset:${assetKey(a)}`;
export const editNode = (e: { id: string; revision: number }): NodeKey => `edit:${editKey(e)}`;

export type LineageCode =
  | 'lineage-missing'
  | 'lineage-edit-missing'
  | 'lineage-digest-mismatch'
  | 'lineage-parent-mismatch'
  | 'lineage-cycle'
  | 'identity-unresolved'
  | 'asset-missing'
  | 'edit-missing';

export interface LineageIssue {
  readonly code: LineageCode;
  readonly message: string;
  readonly subject: string;
}

export type Resolved =
  | { readonly kind: 'asset'; readonly node: NodeKey; readonly asset: AssetRevision }
  | { readonly kind: 'edit'; readonly node: NodeKey; readonly edit: EditRevision; readonly viaArtifact?: ProvenanceManifest }
  | { readonly kind: 'missing'; readonly issue: LineageIssue };

/** Content digest of an edit revision. Labels and warnings are excluded so renaming never changes identity. */
const digestMemo = new WeakMap<EditRevision, string>();
export function editDigest(e: EditRevision): string {
  const hit = digestMemo.get(e);
  if (hit) return hit;
  const d = digestOf({ id: e.id, revision: e.revision, rate: e.rate, duration: e.duration, placements: e.placements.map(stripLabel) });
  digestMemo.set(e, d);
  return d;
}

/** Digest of picture-affecting content only. Audio-only changes keep it stable. */
export function pictureDigest(e: EditRevision): string {
  return digestOf({
    rate: e.rate,
    duration: e.duration,
    placements: e.placements.filter((p) => p.track.kind === 'video').map(stripLabel),
  });
}

function stripLabel(p: EditRevision['placements'][number]) {
  const { label: _l, note: _n, ...rest } = p;
  return rest;
}

export const manifestDigest = (m: ProvenanceManifest): string => digestOf(m);

export class CampaignIndex {
  readonly edits = new Map<string, EditRevision>();
  readonly assets = new Map<string, AssetRevision>();
  readonly manifestsBySha = new Map<string, ProvenanceManifest>();
  /** Reverse index: child node -> parent edit keys that place it. */
  readonly parents = new Map<NodeKey, Set<string>>();
  readonly lineageIssues: LineageIssue[] = [];
  readonly cycles: string[][] = [];
  private readonly digestCache = new Map<string, string>();
  readonly campaign: Campaign;

  constructor(campaign: Campaign) {
    this.campaign = campaign;
    for (const a of campaign.assets) this.assets.set(assetKey(a), a);
    for (const e of campaign.edits) {
      const k = editKey(e);
      if (this.edits.has(k)) throw new Error(`Duplicate edit revision ${k}`);
      const seen = new Set<string>();
      for (const p of e.placements) {
        if (seen.has(p.occurrenceId)) throw new Error(`Duplicate occurrence ${p.occurrenceId} in ${k}`);
        seen.add(p.occurrenceId);
      }
      this.edits.set(k, e);
    }
    for (const m of campaign.manifests) this.manifestsBySha.set(m.sha256, m);
    for (const e of campaign.edits) {
      for (const p of e.placements) {
        const r = this.resolve(p.child);
        if (r.kind === 'missing') continue;
        const set = this.parents.get(r.node) ?? new Set<string>();
        set.add(editKey(e));
        this.parents.set(r.node, set);
      }
    }
    this.checkManifests();
    this.findCycles();
  }

  edit(key: string): EditRevision | undefined {
    return this.edits.get(key);
  }

  digest(e: EditRevision): string {
    const k = editKey(e);
    let d = this.digestCache.get(k);
    if (!d) this.digestCache.set(k, (d = editDigest(e)));
    return d;
  }

  resolve(ref: ChildRef): Resolved {
    switch (ref.kind) {
      case 'asset': {
        const a = this.assets.get(assetKey(ref));
        if (!a) return { kind: 'missing', issue: { code: 'asset-missing', subject: assetKey(ref), message: `Asset ${assetKey(ref)} is not registered` } };
        return { kind: 'asset', node: assetNode(ref), asset: a };
      }
      case 'edit': {
        const e = this.edits.get(editKey(ref));
        if (!e) return { kind: 'missing', issue: { code: 'edit-missing', subject: editKey(ref), message: `Nested edit ${editKey(ref)} is not loaded` } };
        return { kind: 'edit', node: editNode(ref), edit: e };
      }
      case 'artifact': {
        const m = this.manifestsBySha.get(ref.sha256);
        if (!m)
          return {
            kind: 'missing',
            issue: { code: 'lineage-missing', subject: ref.sha256, message: `Re-imported file ${ref.sha256.slice(0, 12)} has no provenance manifest` },
          };
        const e = this.edits.get(editKey(m.edit));
        if (!e)
          return {
            kind: 'missing',
            issue: { code: 'lineage-edit-missing', subject: m.artifactId, message: `${m.artifactId} was rendered from ${editKey(m.edit)}, which is not loaded` },
          };
        if (this.digest(e) !== m.edit.digest)
          return {
            kind: 'missing',
            issue: {
              code: 'lineage-digest-mismatch',
              subject: m.artifactId,
              message: `${m.artifactId} claims timeline digest ${m.edit.digest.slice(0, 12)} but ${editKey(m.edit)} is ${this.digest(e).slice(0, 12)}`,
            },
          };
        const broken = this.parentProblem(m);
        if (broken) return { kind: 'missing', issue: broken };
        return { kind: 'edit', node: editNode(m.edit), edit: e, viaArtifact: m };
      }
      case 'unresolved':
        return {
          kind: 'missing',
          issue: { code: 'identity-unresolved', subject: ref.ref, message: `Media reference ${ref.ref} has no verified identity` },
        };
    }
  }

  /** Verify each declared parent hash against the parent manifest, so a broken chain is caught offline. */
  private parentProblem(m: ProvenanceManifest): LineageIssue | null {
    for (const parent of m.parents) {
      const pm = this.manifestsBySha.get(parent.sha256);
      if (!pm) return { code: 'lineage-missing', subject: m.artifactId, message: `${m.artifactId} names parent ${parent.artifactId} with no manifest` };
      if (manifestDigest(pm) !== parent.manifestDigest)
        return {
          code: 'lineage-parent-mismatch',
          subject: m.artifactId,
          message: `${m.artifactId} records parent ${parent.artifactId} manifest ${parent.manifestDigest.slice(0, 12)}, found ${manifestDigest(pm).slice(0, 12)}`,
        };
    }
    return null;
  }

  private checkManifests(): void {
    for (const m of this.campaign.manifests) {
      const e = this.edits.get(editKey(m.edit));
      if (!e) continue;
      const used = new Set(e.placements.filter((p) => p.child.kind === 'artifact').map((p) => (p.child as { sha256: string }).sha256));
      const declared = new Set(m.parents.map((p) => p.sha256));
      for (const sha of used)
        if (!declared.has(sha))
          this.lineageIssues.push({
            code: 'lineage-parent-mismatch',
            subject: m.artifactId,
            message: `${m.artifactId} uses ${sha.slice(0, 12)} but its manifest does not list it as a parent`,
          });
      const p = this.parentProblem(m);
      if (p) this.lineageIssues.push(p);
    }
  }

  /** Children of an edit as edit keys, following artifact lineage. */
  childEdits(e: EditRevision): string[] {
    const out: string[] = [];
    for (const p of e.placements) {
      const r = this.resolve(p.child);
      if (r.kind === 'edit') out.push(editKey(r.edit));
    }
    return out;
  }

  private findCycles(): void {
    const state = new Map<string, 1 | 2>();
    const stack: string[] = [];
    const visit = (k: string): void => {
      state.set(k, 1);
      stack.push(k);
      const e = this.edits.get(k);
      if (e)
        for (const c of this.childEdits(e)) {
          const s = state.get(c);
          if (s === 1) this.cycles.push([...stack.slice(stack.indexOf(c)), c]);
          else if (!s) visit(c);
        }
      stack.pop();
      state.set(k, 2);
    };
    for (const k of this.edits.keys()) if (!state.has(k)) visit(k);
    for (const c of this.cycles)
      this.lineageIssues.push({ code: 'lineage-cycle', subject: c[0]!, message: `Composition cycle: ${c.join(' → ')}` });
  }

  isCyclic(k: string): boolean {
    return this.cycles.some((c) => c.includes(k));
  }

  /** Every edit key that transitively contains `node` (reverse index walk). */
  ancestors(node: NodeKey): Set<string> {
    const out = new Set<string>();
    const queue = [node];
    while (queue.length) {
      const n = queue.pop()!;
      for (const parent of this.parents.get(n) ?? []) {
        if (out.has(parent)) continue;
        out.add(parent);
        queue.push(`edit:${parent}`);
      }
    }
    return out;
  }

  /** Content digest of an edit including all descendants. Unchanged branches keep the same deep digest. */
  private readonly deepCache = new Map<string, string>();
  deepDigest(k: string, seen = new Set<string>()): string {
    const hit = this.deepCache.get(k);
    if (hit) return hit;
    const e = this.edits.get(k);
    if (!e || seen.has(k)) return `missing:${k}`;
    seen.add(k);
    const kids = e.placements.map((p) => {
      const r = this.resolve(p.child);
      if (r.kind === 'edit') return this.deepDigest(editKey(r.edit), seen);
      if (r.kind === 'asset') return r.node;
      return `missing:${r.issue.code}:${r.issue.subject}`;
    });
    seen.delete(k);
    const d = digestOf([this.digest(e), kids]);
    this.deepCache.set(k, d);
    return d;
  }
}
