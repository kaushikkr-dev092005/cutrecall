import type { Rational } from './rational.ts';
import type { Span } from './interval.ts';

/** How sure the engine is that restricted pixels can reach an output frame. */
export type Certainty = 'exact' | 'occluded' | 'uncertain';

export interface AssetRevision {
  readonly kind: 'asset';
  readonly id: string;
  readonly revision: number;
  readonly label: string;
  readonly rate: Rational;
  /** Frames that physically exist in the media, half-open. */
  readonly available: Span;
  readonly sha256?: string;
  /** How identity was established. Filenames are never an identity. */
  readonly identity: 'verified-hash' | 'declared' | 'confirmed-mapping';
}

export type ChildRef =
  | { readonly kind: 'asset'; readonly id: string; readonly revision: number }
  | { readonly kind: 'edit'; readonly id: string; readonly revision: number }
  /** A previously rendered file re-imported into this edit (Generational Recall). */
  | { readonly kind: 'artifact'; readonly sha256: string }
  | { readonly kind: 'unresolved'; readonly ref: string; readonly hint?: string };

/**
 * Sampling contract from a placement's local frame i (0 <= i < length of parentSpan) to a child frame.
 * linear:  child = floor(s0 + i * r), r > 0 (1x forward is s0 integer, r = 1)
 * reverse: child = end - 1 - i (1x only)
 * freeze:  child = frame for every i
 * unknown: any child frame inside `childRange` (or anywhere if absent) may be visible
 */
export type Mapping =
  | { readonly kind: 'linear'; readonly s0: Rational; readonly r: Rational }
  | { readonly kind: 'reverse'; readonly end: number }
  | { readonly kind: 'freeze'; readonly frame: number }
  | { readonly kind: 'unknown'; readonly reason: string; readonly childRange?: Span };

export interface TrackRef {
  readonly index: number;
  readonly name: string;
  readonly kind: 'video' | 'audio';
}

export interface Placement {
  /** Unique within its parent edit revision. */
  readonly occurrenceId: string;
  readonly label: string;
  readonly child: ChildRef;
  readonly parentSpan: Span;
  readonly mapping: Mapping;
  readonly track: TrackRef;
  readonly enabled: boolean;
  /** Explicitly linked shared editable block. Matching pixels or names never set this. */
  readonly sharedEditId?: string;
  /** Baseline certainty, e.g. 'uncertain' for transition overlaps. */
  readonly certainty: Certainty;
  readonly note?: string;
}

export interface ImportWarning {
  readonly code: string;
  readonly message: string;
  readonly path: string;
  readonly severity: 'info' | 'review' | 'error';
}

export interface EditRevision {
  readonly id: string;
  readonly revision: number;
  readonly label: string;
  readonly rate: Rational;
  readonly duration: number;
  readonly placements: readonly Placement[];
  readonly warnings: readonly ImportWarning[];
  /** SHA-256 of the imported source document bytes or canonical JSON. */
  readonly sourceDigest: string;
  readonly origin: 'otio' | 'cutrecall-json' | 'nested' | 'derived';
  /** For derived revisions created by a repair preview: what was changed. */
  readonly derivedFrom?: { readonly id: string; readonly revision: number; readonly change: string };
}

export interface Person {
  readonly name: string;
  readonly accountId?: string;
  readonly role?: string;
}

export interface RenderBinding {
  readonly artifactSha256: string;
  readonly fileName?: string;
  readonly attachedAt: string;
  readonly attachedBy: string;
}

export interface Delivery {
  readonly id: string;
  readonly label: string;
  readonly edit: { readonly id: string; readonly revision: number };
  /** Absolute instant, ISO 8601 with offset. */
  readonly publishAt: string;
  /** IANA zone used for display. */
  readonly zone: string;
  readonly region: string;
  readonly outlet: string;
  readonly owner?: Person;
  readonly editor?: Person;
  readonly jira?: { readonly key: string; readonly id?: string; readonly source?: WorkLink['source']; readonly removed?: boolean };
  readonly render?: RenderBinding;
  /** Latest instant a reschedule may move to. Absent means the time is fixed. */
  readonly latestPublishAt?: string;
  readonly locked?: boolean;
}

export interface PolicyEvidence {
  readonly kind: 'confluence' | 'document' | 'sample';
  readonly ref: string;
  readonly revision?: string;
  readonly excerpt?: string;
  /** Web link to the source, e.g. the Confluence page the passage was confirmed from. */
  readonly link?: string;
}

export interface Restriction {
  readonly id: string;
  readonly revision: number;
  readonly label: string;
  readonly asset: { readonly id: string; readonly revision: number };
  /** Half-open source frames. */
  readonly span: Span;
  /** The restriction applies to publications strictly before this instant. */
  readonly before?: string;
  /** The restriction applies to publications at or after this instant. */
  readonly notBefore?: string;
  /** Empty or absent means every territory. */
  readonly territories?: readonly string[];
  readonly outlets?: readonly string[];
  readonly media?: 'picture' | 'audio' | 'any';
  readonly reason: string;
  readonly authority: string;
  readonly evidence?: PolicyEvidence;
  readonly confirmedBy?: string;
}

/** An approved, equal-duration clean take that may substitute for restricted footage. */
export interface Alternate {
  readonly for: { readonly id: string; readonly revision: number };
  readonly asset: { readonly id: string; readonly revision: number };
  readonly note: string;
  readonly approvedBy: string;
}

export interface ProvenanceParent {
  readonly artifactId: string;
  readonly sha256: string;
  readonly manifestDigest: string;
}

/** cutrecall.provenance/1. Describes how one rendered file was produced. */
export interface ProvenanceManifest {
  readonly schema: 'cutrecall.provenance/1';
  readonly artifactId: string;
  readonly sha256: string;
  readonly frames: number;
  readonly rate: Rational;
  readonly edit: { readonly id: string; readonly revision: number; readonly digest: string };
  readonly renderedAt: string;
  readonly renderedBy: string;
  readonly parents: readonly ProvenanceParent[];
  readonly sources: readonly { readonly id: string; readonly revision: number }[];
  readonly fileName?: string;
}

/** cutrecall.mediareport/1. Produced locally by the media helper. Never computed inside Forge. */
export interface MediaReport {
  readonly schema: 'cutrecall.mediareport/1';
  readonly sha256: string;
  readonly fileName: string;
  readonly frames: number;
  readonly width: number;
  readonly height: number;
  readonly decodeContract: string;
  readonly tool: string;
  readonly generatedAt: string;
  /** Per-frame SHA-256 of decoded pixels, truncated to 16 hex characters. */
  readonly frameHashes: readonly string[];
  /** Per-frame 64-bit difference hash of luma, 16 hex characters. */
  readonly dhash?: readonly string[];
  /** Named sub-regions hashed for every frame, as fractions of width and height. Lets a cropped still (a 9:16 vertical cut, a 10% crop) match. */
  readonly regions?: readonly { readonly name: string; readonly x: number; readonly y: number; readonly w: number; readonly h: number }[];
  /** Per frame, one dHash per entry of `regions`, in the same order. */
  readonly regionDhash?: readonly (readonly string[])[];
  /** Hash of a black frame of the same raster under the same decode contract, used for gaps. */
  readonly blankFrameHash?: string;
}

export type ApprovalScope = 'picture' | 'localization' | 'release';

export interface Approval {
  readonly id: string;
  readonly deliveryId: string;
  readonly scope: ApprovalScope;
  /** Digests the reviewer actually saw. */
  readonly subject: {
    readonly editKey: string;
    readonly pictureDigest: string;
    readonly artifactSha256?: string;
    readonly publishAt?: string;
    /** Digest of the restriction findings the reviewer saw. A change expires the approval. */
    readonly findingsDigest?: string;
  };
  readonly reviewer: Person;
  readonly decision: 'approved' | 'rejected';
  readonly at: string;
}

export interface CostModel {
  readonly sharedEdit: number;
  readonly substitute: number;
  readonly slip: number;
  readonly trim: number;
  readonly reschedule: number;
  /** Weight per distinct re-export. 0 in "edit costs only" mode. */
  readonly reExport: number;
  /** Weight per distinct re-review. */
  readonly review: number;
  readonly maxSlipFrames: number;
}

export const DEFAULT_COSTS: CostModel = {
  sharedEdit: 3,
  substitute: 2,
  slip: 1,
  trim: 2,
  reschedule: 5,
  reExport: 0,
  review: 0,
  maxSlipFrames: 12,
};

/** A Jira work item mapped to a delivery, as discovered through Teamwork Graph or entered manually. */
export interface WorkLink {
  readonly issueKey: string;
  readonly deliveryId?: string;
  readonly source: 'teamwork-graph' | 'jira-rest' | 'manual' | 'sample-fixture';
}

export interface Campaign {
  readonly schema: 'cutrecall.campaign/1';
  readonly id: string;
  readonly label: string;
  readonly synthetic: boolean;
  readonly zone: string;
  readonly assets: readonly AssetRevision[];
  readonly edits: readonly EditRevision[];
  readonly deliveries: readonly Delivery[];
  readonly restrictions: readonly Restriction[];
  readonly alternates: readonly Alternate[];
  readonly manifests: readonly ProvenanceManifest[];
  readonly mediaReports: readonly MediaReport[];
  readonly approvals: readonly Approval[];
  readonly costModel: CostModel;
  readonly campaignIssueKey?: string;
  /** Catalogued deliveries that join the analysis only when a Jira link connects them to the campaign. */
  readonly pendingDeliveries?: readonly Delivery[];
  /**
   * As-of clock, ISO instant with offset. Deliveries whose publish time is at or before it are
   * treated as already public and evaluated at this instant. Absent means planning mode.
   */
  readonly asOf?: string;
  readonly notes?: readonly string[];
}

export const editKey = (e: { id: string; revision: number }): string => `${e.id}@${e.revision}`;
export const assetKey = (a: { id: string; revision: number }): string => `${a.id}@${a.revision}`;
