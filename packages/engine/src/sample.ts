import { importOtio, type ImportResult } from './otio.ts';
import { editDigest, pictureDigest } from './graph.ts';
import { DEFAULT_COSTS, editKey, type Alternate, type Approval, type AssetRevision, type Campaign, type CostModel, type Delivery, type EditRevision, type MediaReport, type Person, type ProvenanceManifest, type Restriction } from './model.ts';
import { rat } from './rational.ts';
import { addEdits, EMPTY_FINDINGS_DIGEST, setDeliveryEdit } from './ops.ts';
import { digestOf } from './hash.ts';

/**
 * cutrecall.sample/1: a self-contained, labeled sample with raw OTIO text, render hashes and
 * locally generated media reports. Produced by tools/build-samples.mts. Contains no expected results.
 */
export interface SampleBundle {
  readonly schema: 'cutrecall.sample/1';
  readonly id: string;
  readonly label: string;
  readonly synthetic: boolean;
  readonly provenance: string;
  readonly zone: string;
  readonly createdAt: string;
  readonly assets: readonly { id: string; revision: number; label: string; sha256: string; frames: number; rate: [number, number]; preview?: string }[];
  readonly timelines: readonly { file: string; sha256: string; editId: string; revision: number; label: string; text: string }[];
  readonly deliveries: readonly {
    id: string;
    label: string;
    timeline: string;
    publishAt: string;
    region: string;
    outlet: string;
    editor?: Person;
    owner?: Person;
    jiraKey?: string;
    latestPublishAt?: string;
    render?: string;
    approvedBy?: Person;
  }[];
  /** Deliveries that join the analysis only after a Jira link connects them to the campaign. */
  readonly pendingDeliveries?: SampleBundle['deliveries'];
  readonly renders: readonly { file: string; sha256: string; frames: number; timeline: string; preview?: string; parents?: readonly string[]; renderedBy?: string }[];
  readonly restrictions: readonly Restriction[];
  readonly alternates: readonly Alternate[];
  readonly costModel?: Partial<CostModel>;
  readonly mediaReports: readonly MediaReport[];
  /** Timeline files offered for import later in the demo, not loaded initially. */
  readonly availableImports: readonly string[];
  readonly notes?: readonly string[];
  /** Optional: renders whose manifests are deliberately withheld to demonstrate missing lineage. */
  readonly withholdManifests?: readonly string[];
}

export interface LoadedSample {
  readonly campaign: Campaign;
  readonly imports: Readonly<Record<string, ImportResult>>;
  readonly bundle: SampleBundle;
}

/** Import one bundled timeline with a resolver that knows bundled assets and renders by hash. */
export function importBundledTimeline(bundle: SampleBundle, file: string, revision?: number): ImportResult {
  const t = bundle.timelines.find((x) => x.file === file);
  if (!t) throw new Error(`No bundled timeline ${file}`);
  return importOtio(t.text, {
    editId: t.editId,
    revision: revision ?? t.revision,
    label: t.label,
    resolve: (ref) => {
      const sha = typeof ref.metadata['sha256'] === 'string' ? (ref.metadata['sha256'] as string) : undefined;
      if (sha) {
        const a = bundle.assets.find((x) => x.sha256 === sha);
        if (a) return { kind: 'asset', id: a.id, revision: a.revision };
        if (bundle.renders.some((r) => r.sha256 === sha)) return { kind: 'artifact', sha256: sha };
      }
      return null;
    },
  });
}

export function loadSample(bundle: SampleBundle): LoadedSample {
  if (bundle.schema !== 'cutrecall.sample/1') throw new Error('Unsupported sample schema');
  const imports: Record<string, ImportResult> = {};
  const edits: EditRevision[] = [];
  const keyByFile = new Map<string, string>();
  const needed = new Set([...bundle.deliveries.map((d) => d.timeline), ...(bundle.pendingDeliveries ?? []).map((d) => d.timeline), ...bundle.renders.map((r) => r.timeline)]);
  for (const t of bundle.timelines) {
    if (!needed.has(t.file)) continue;
    const res = importBundledTimeline(bundle, t.file);
    imports[t.file] = res;
    if (!res.ok) throw new Error(`Sample timeline ${t.file} failed to import: ${res.errors.map((e) => e.message).join('; ')}`);
    edits.push(...res.edits);
    keyByFile.set(t.file, editKey(res.root));
  }
  const byKey = new Map(edits.map((e) => [editKey(e), e]));
  // Build provenance manifests in dependency order so each child records its parent's manifest digest.
  const manifests: ProvenanceManifest[] = [];
  const pending = bundle.renders.filter((r) => !(bundle.withholdManifests ?? []).includes(r.file));
  const done = new Map<string, ProvenanceManifest>();
  for (let guard = 0; pending.length && guard < 100; guard++) {
    for (let i = 0; i < pending.length; i++) {
      const r = pending[i]!;
      const parents = r.parents ?? [];
      if (!parents.every((p) => done.has(p) || (bundle.withholdManifests ?? []).includes(p))) continue;
      const e = byKey.get(keyByFile.get(r.timeline)!)!;
      const sources = new Map<string, { id: string; revision: number }>();
      for (const { child } of e.placements) {
        if (child.kind === 'asset') sources.set(`${child.id}@${child.revision}`, { id: child.id, revision: child.revision });
      }
      const m: ProvenanceManifest = {
        schema: 'cutrecall.provenance/1',
        artifactId: r.file.replace(/\.[^.]+$/, ''),
        sha256: r.sha256,
        frames: r.frames,
        rate: e.rate,
        edit: { id: e.id, revision: e.revision, digest: editDigest(e) },
        renderedAt: bundle.createdAt,
        renderedBy: r.renderedBy ?? 'sample fixture pairing',
        parents: parents.filter((p) => done.has(p)).map((p) => {
          const pm = done.get(p)!;
          return { artifactId: pm.artifactId, sha256: pm.sha256, manifestDigest: digestOf(pm) };
        }),
        sources: [...sources.values()],
        fileName: r.file,
      };
      done.set(r.file, m);
      manifests.push(m);
      pending.splice(i--, 1);
    }
  }
  const assets: AssetRevision[] = bundle.assets.map((a) => ({
    kind: 'asset',
    id: a.id,
    revision: a.revision,
    label: a.label,
    rate: rat(a.rate[0], a.rate[1]),
    available: { start: 0, end: a.frames },
    sha256: a.sha256,
    identity: 'verified-hash',
  }));
  const approvals: Approval[] = [];
  const toDelivery = (d: SampleBundle['deliveries'][number], withApproval: boolean): Delivery => {
    const k = keyByFile.get(d.timeline);
    if (!k) throw new Error(`Delivery ${d.id} references unknown timeline ${d.timeline}`);
    const e = byKey.get(k)!;
    const render = d.render ? bundle.renders.find((r) => r.file === d.render) : undefined;
    if (withApproval && d.approvedBy && render) {
      // The reviewer approved this exact picture and render before the restriction was known.
      approvals.push({
        id: `sample-${d.id}`,
        deliveryId: d.id,
        scope: 'picture',
        subject: { editKey: k, pictureDigest: pictureDigest(e), artifactSha256: render.sha256, publishAt: d.publishAt, findingsDigest: EMPTY_FINDINGS_DIGEST },
        reviewer: d.approvedBy,
        decision: 'approved',
        at: bundle.createdAt,
      });
    }
    return {
      id: d.id,
      label: d.label,
      edit: { id: e.id, revision: e.revision },
      publishAt: d.publishAt,
      zone: bundle.zone,
      region: d.region,
      outlet: d.outlet,
      ...(d.owner ? { owner: d.owner } : {}),
      ...(d.editor ? { editor: d.editor } : {}),
      ...(d.jiraKey ? { jira: { key: d.jiraKey } } : {}),
      ...(d.latestPublishAt ? { latestPublishAt: d.latestPublishAt } : {}),
      ...(render ? { render: { artifactSha256: render.sha256, fileName: render.file, attachedAt: bundle.createdAt, attachedBy: 'sample' } } : {}),
    };
  };
  const deliveries = bundle.deliveries.map((d) => toDelivery(d, true));
  const pendingDeliveries = (bundle.pendingDeliveries ?? []).map((d) => toDelivery(d, false));
  const campaign: Campaign = {
    schema: 'cutrecall.campaign/1',
    id: bundle.id,
    label: bundle.label,
    synthetic: bundle.synthetic,
    zone: bundle.zone,
    assets,
    edits,
    deliveries,
    restrictions: bundle.restrictions,
    alternates: bundle.alternates,
    manifests,
    mediaReports: bundle.mediaReports,
    approvals,
    costModel: { ...DEFAULT_COSTS, ...bundle.costModel },
    ...(pendingDeliveries.length ? { pendingDeliveries } : {}),
    ...(bundle.notes ? { notes: bundle.notes } : {}),
  };
  return { campaign, imports, bundle };
}

/** Load new sample evidence into an older saved project without resetting any producer decisions. */
export function importSampleRevision(c: Campaign, bundle: SampleBundle, file: string, deliveryId: string): Campaign {
  if (!c.synthetic || !bundle.synthetic || c.id !== bundle.id) throw new Error('Choose a revision from this sample.');
  const sample = loadSample(bundle);
  const imported = sample.imports[file];
  if (!imported?.ok) throw new Error('No valid sample timeline for this file.');
  const next = addEdits(c, imported.edits);
  const hashes = new Set(bundle.renders.filter(r => r.timeline === file).map(r => r.sha256));
  const manifests = sample.campaign.manifests.filter(m => hashes.has(m.sha256) && !c.manifests.some(old => old.sha256 === m.sha256));
  const reports = bundle.mediaReports.filter(r => hashes.has(r.sha256) && !c.mediaReports.some(old => old.sha256 === r.sha256));
  return setDeliveryEdit({
    ...next,
    manifests: [...c.manifests, ...manifests],
    mediaReports: [...c.mediaReports, ...reports],
  }, deliveryId, imported.root);
}
