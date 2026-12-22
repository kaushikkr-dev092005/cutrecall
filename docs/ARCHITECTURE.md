# Architecture

## Components

```text
Jira global page / issue panel (Custom UI, React)
   │  engine runs in the browser for instant, non-mutating simulation
   │  @forge/bridge invoke
   ▼
Forge functions (backend/, bundled to src/index.js)
   ├─ service.ts   storage, concurrency, Jira coordination, graph reconciliation, evidence
   ├─ rovo.ts      five GET actions and one draft CREATE action
   └─ forge.ts     ports: KVS, Jira REST (asUser), Teamwork Graph (asUser)
   ▼
packages/engine (pure TypeScript, no platform APIs)
   rational · interval · otio · graph · exposure · policy · verify · analysis
   solver · repair · coordination · evidence · fingerprint · timecode · hash

Local, optional: tools/media-helper (FFmpeg decode → cutrecall.mediareport/1)
```

The same engine code runs in the browser, in Forge functions, in tests and in the benchmark. The server recomputes every consequential result from the stored revision and never trusts a client-supplied analysis.

## Time math

- Frames are zero-based integers. Intervals are half-open `[start, end)`. UI labels are inclusive.
- Each placement maps its local frame `i` (0 ≤ i < length) to a child frame:
  - linear: `floor(s0 + i·r)` with exact rationals `s0`, `r > 0` (forward 1× is `s0` integer, `r = 1`; a rate change is `r = mediaRate / editRate`; a constant retime multiplies `r`)
  - reverse 1×: `end − 1 − i`
  - freeze: a constant frame
  - unknown: any frame in an optional child range (forces **uncertain**)
- Inverse mapping for a child interval `[a, b)` under linear sampling: `i ∈ [ceil((a − s0)/r), ceil((b − s0)/r)) ∩ [0, len)`. For reverse: `i ∈ [end − b, end − a)`. This is exact for every rational `r`, so 23.976, 29.97 and half-speed clips need no rounding.
- Exposure is traced recursively through nested edits and re-imported renders. Every hit keeps its full placement path, so one shot used twice produces two findings. Spans are unioned per delivery for frame counts.
- Occlusion: frames of a hit covered by any enabled clip on a higher video track become **occluded**. Transition blend frames are **uncertain**. Both require review; neither is clean.
- Independent check: `tests/oracle/enumerate.ts` enumerates every output frame with BigInt arithmetic and shares no mapping code. 500 seeded random nested compositions must give identical frame sets.

## Status model

Each delivery answers four separate questions: exposure, policy, verification and approval. The resulting status, in precedence order:

| Status | When |
|---|---|
| Hold | An exact exposure under an applicable restriction |
| Review required | Uncertain or occluded exposure, unresolved identity, broken lineage, removed Jira link |
| Replacement awaiting verification | No render, unmatched file, or **stale export** (file rendered from another timeline revision) |
| Awaiting approval | Verified, but no current approval for the exact reviewed subject |
| No matching restriction / Ready under checked rules | Everything above is satisfied; the "checked" list says what was checked |

Policies apply strictly before `before`: a publication exactly at the lift instant is outside the embargo.

Approvals bind the timeline revision, picture digest (video tracks only), render SHA-256, publication instant and a digest of the findings. A change to any of these expires the approval with a stated reason. Because findings propagate through render lineage, a restriction found in generation 0 expires approvals in exactly those descendants that still carry the frames. A descendant that trims them away keeps its approval.

## Generational Recall

Each rendered file has a `cutrecall.provenance/1` manifest: SHA-256, frames, rate, the edit revision and canonical timeline digest it was rendered from, and its parents (artifact SHA-256 plus parent manifest digest). A clip whose media resolves by SHA-256 to a manifest becomes an edge into the edit that produced the file. Resolution fails closed:

| Problem | Result |
|---|---|
| No manifest for a re-imported file | `lineage-missing` → Review required for that branch only |
| Manifest timeline digest ≠ loaded edit | `lineage-digest-mismatch` |
| Recorded parent manifest digest ≠ actual | `lineage-parent-mismatch` |
| Composition cycle | `lineage-cycle` |

The hash chain is an integrity check, not a signature.

## Repair planning

Requirements are the violation findings. Candidates come from the actual paths: substitute an approved equal-duration alternate (per placement, or once for an explicitly linked shared block), re-conform a derived cut to a newer clean render of its parent, slip within handles, trim at a clip edge, or reschedule within an allowed window (separate category, only in "Allow rescheduling" mode). Each candidate lists covered requirements, edit cost, the distinct deliveries and intermediate renders that need a fresh export, and the placements it touches (overlapping candidates conflict).

Objective: `Σ edit cost + w_export · |∪ re-exports| + w_review · |∪ reviews|`, so shared downstream work counts once. The solver runs exact branch-and-bound (most-constrained requirement first, admissible bound = current cost + the largest minimum edit cost among uncovered requirements) up to 60 candidates, otherwise deterministic weighted greedy with redundancy removal. A node or time limit yields **Best found** with the bound; **Proven optimal** is only reported when the search completes. The chosen plan is applied to an immutable copy (`applyChanges` creates derived revisions up the ancestor chain and drops the now-stale render bindings) and fully re-analyzed to confirm zero remaining and zero new violations.

## Trust boundaries and validation

| Boundary | Defense |
|---|---|
| Imported OTIO | Size, depth and item limits; schema checks with field paths; exact rate parsing; referenced paths are never fetched; unresolved media is Review required |
| Campaign saved from the browser | Schema and ID validation, full analysis must succeed, optimistic revision check |
| Rovo inputs | Treat values as untrusted hints. GET actions read evidence. CREATE stores drafts. Identity comes from the invocation or a user-scoped Jira read. |
| Jira writes | Only after an explicit confirmation of a server dry run whose `incidentRevision` must match; project and issue type re-read from the site; required fields checked |
| Local media | Hashed in the browser or by the local helper; never uploaded |

## Storage (Forge KVS)

| Key | Value |
|---|---|
| `selection:{viewer}` | authenticated viewer’s last open project |
| `drafts:{id}:{viewer}` | private drafts, checked against current Jira comment access |
| `destination:{id}:{incidentRevision}` | project and type bound to an incident retry |
| `campaign:{id}:head` | revision, digest, chunk count, report hashes |
| `campaign:{id}:r{n}:c{i}` | immutable campaign JSON chunks (≤ 180 KB each) |
| `campaign:{id}:r{n}:lock` | set-if-absent guard, so two writers cannot both commit revision n |
| `report:{sha}` | media report, stored once per file |
| `ledger:{key}` / `ledger:{key}:lock` | idempotency ledger entry and its write lock |
| `issue:{key}`, `link:{a}:{b}` | created work items and links |
| `audit:{id}:{seq}` | hash-chained audit events |
| `mappings:{id}`, `mapped-campaign:{key}` | delivery mappings and project lookup for release checks |
| `graph:{id}:{issue}:{viewer}`, `graphrun:{id}:{viewer}`, `handoff:{viewer}` | per-viewer history, short evidence record and latest comparison reference |

Large video never enters Forge storage. Viewing proxies are JPEG sprites in the Custom UI bundle, labeled as proxies and never compared with original hashes.

## Jira coordination and retries

Each proposed item has an idempotency key `sha256(installation, campaign, incidentRevision, action, subject)` and a short token placed in the summary and labels. On commit, per item:

1. A ledger entry in state `created` means skip.
2. A `set-if-absent` lock serializes competing commits.
3. If an earlier attempt left the entry `pending` (for example a timeout after the request was sent), search Jira for the token, retrying while the index catches up, and adopt the found item instead of writing again. More than one match goes to manual reconciliation.
4. If the token is still absent after an uncertain request, stop for reconciliation. A subsequent retry can adopt the original issue once it appears. Confirmed Jira rejections can be retried. A changed project or work type cannot redirect the original incident.

Links are written once per pair. Contract tests cover double commits, concurrent commits, a timeout after a successful create with a lagging search index, a real failure followed by retry, a stale dry run, and a denied project.

## Teamwork Graph and Rovo

The workbench reads the root issue as the current user, then calls `api.asUser().requestTeamworkGraph` with `jiraWorkItemHierarchy` and the root issue ARI. The live graph refuses the `kinds` filter, so the app reads the root's parent, sub-tasks, links and children from Jira as the same user and keeps linked and child items. An item Jira cannot confirm makes the read partial. It requests the issue ID, key, status and status category using the issue and issue-status scopes. It follows up to four pages of 25 nodes. A failed read leaves prior state alone. Partial reads cannot imply a removal or be applied. A missing visible link to a saved delivery requires reconciliation.

`compareHandoff` runs the original plan against the expanded set of deliveries and solves again using saved weights and fixed launch times. Each mapped Jira status is compared to the engine result. The graph supplies related Jira work, while CutRecall traces the frames. The browser offers a preview after a server-side recheck and requires a separate save. At confirmation, the server repeats the read, checks the viewer, reference, age, revision and decision digest, and reconstructs the projection. It rejects other changes to the proposed revision. Later edits on the board remain unsaved. Jira and Forge KVS do not share a transaction.

The reference in the Rovo prompt points to the viewer's most recent workbench check. The GET action uses the saved campaign ID, revision, digest and site context and reads Jira and Teamwork Graph again. The reference expires after 15 minutes. Each check stores the keys, Jira statuses, delivery decisions and totals it showed. The recheck compares them in code and gives the agent a finished summary, apart from the comparison with the saved plan. Links and totals are compared only between complete reads, and an item missing from an incomplete read is never named. A changed read is reported and invalidates preview. The other four GET actions and the CREATE draft action require the campaign ID and saved revision. The workbench also sends the expected digest. The viewer’s selection is used only to resume the workbench. Signed-in users can share sample campaigns inside an installation. Saved Jira links and referenced comments require current visibility. A real project without a root is restricted to the saved author. An old shared draft list is filtered by creator before migration. Recheck saved comments on access and withhold a changed or hidden instruction. An old mapping without a reverse binding needs review and reconfirmation.

The workflow validator loads saved data for the mapped issue. For older mappings without a reverse lookup, save the mapping again to bind the project. The Jira custom field is a best-effort display of saved state. The validator evaluates the saved project directly.

## Privacy

No secrets in the bundle or fixtures. No media leaves the device. Tenant data lives in Forge storage scoped to the installation. Jira work items and graph reads run as the user. Field discovery and field updates run as the app. Stored campaigns and confirmed mappings are shared within the installation. Use a test installation and synthetic data. Chat rechecks omit raw Jira issue text and hidden item keys.
