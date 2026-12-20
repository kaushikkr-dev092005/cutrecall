# Implementation and verification record

20 December 2026 · Jira Cloud development candidate

The source for the combined baseline was the incremental Git bundle at `71afed2`. Both parent commits and the tree were verified. Its baseline passed 110 engine, 67 integration, 19 offline and 25 browser checks. This revision preserves the redesigned workbench and release features.

## Feature checklist

“Present” describes code exercised locally or inspected in the combined tree. “Awaiting live verification” indicates that the implementation exists and requires a real installation for acceptance. The test doubles supply platform responses. CutRecall computes the decisions.

| ID | Feature | Status | Evidence or remaining check |
|---|---|---|---|
| F01 | Installation and connection checks | Awaiting live verification | Manifest schema passed. Check separate storage, user and Graph grants. |
| F02 | Campaign mapping | Awaiting live verification | Simulated pending mapping blocks publication. Reviewed corrections compare the prior delivery. |
| F03 | Linked and child issues | Awaiting live verification | Mock Graph pages test deduplication, cursor bounds, missing status, conflicting IDs and partial reads. |
| F04 | Reconciliation | Awaiting live verification | Restoring a link preserves approval requirements. A hidden historical key is withheld. |
| F05 | Completed Jira work with a hold | Awaiting live verification | The simulated bridge shows category, decision, rule revision, schedule, frame ranges and next owner. |
| F06 | Repair replay | Present | The original edit misses 12 teaser frames. The new plan costs 5 instead of 3 relative units. |
| F07 | Rovo recheck | Awaiting live verification | The same reference detects a reopened issue without lifting the hold. Check the real chat action twice. |
| F08 | Preview and save | Awaiting live verification | Simulated save rejects a changed link, status, viewer, digest, edited payload and incomplete graph. |
| F09 | Publication gate | Awaiting live verification | Simulated validator refuses held and incomplete mappings and allows the control. Configure Published separately from Done. |
| F10 | Release clearance | Awaiting live verification | Mock field discovery, grouping and permission paths passed. Check JQL on the test board. |
| F11 | Jira work creation | Awaiting live verification | Tested double submission, delayed indexing, timeout recovery, permission changes and assignee checks. |
| F12 | Issue panel | Awaiting live verification | Verified the delivery lookup across campaigns and a narrow simulated panel. |
| F13 | Intake and drafts | Awaiting live verification | Local parser and mocked comment intake passed. Check Rovo CREATE on Jira. |
| F14 | Still recall | Present | Screenshot, render-to-source trace and flat-image controls. |
| F15 | Crop matching | Present | Centered crops matched. The 20% off-center miss remains documented below. |
| F16 | Margins | Present | A one-frame extension includes bumper output 24. |
| F17 | Publication clock | Present | Simulated takedown and planning modes remain separate. |
| F18 | OTIO exports | Present | The official reader opened all 13 exported timelines. |
| F19 | Project library | Present | Project switching, undo, reset and revision conflicts. |
| F20 | OTIO import | Present | New and invalid timelines, unresolved media and explicit identity choices. |
| F21 | Exact frame tracing | Present | Engine oracle tests and independent kit boundaries. |
| F22 | Release policy | Present | Time and territory policy, ambiguous local times and exclusive lift. |
| F23 | Board and inspector | Present | Frame stepping, source and output views, and 390 px layout. |
| F24 | Repair solver | Present | Exact and bounded searches with locked and infeasible cases. |
| F25 | Delay and repair simulation | Present | Reversible sandbox, exports and outstanding reviews. |
| F26 | Render verification | Present | Stale render refusal and exact decoded matches for launch and teaser. |
| F27 | Human approval | Present | Picture approval stays tied to the replacement. Other cuts retain independent holds. |
| F28 | Generational recall | Present | Harbour Lights exposes five affected descendants and a trimmed control. |
| F29 | Revision history and evidence | Awaiting live verification | Storage and authorization tests passed with fakes. Verify KVS, audit and downloads on a site. |
| F30 | Editable challenges | Present | Manual link, boundary, unfamiliar edit and stale-file challenges run offline. |

## Regression results

| Area | Failure reproduced before the fix | Result after the fix |
|---|---|---|
| R01 | A reference could be omitted or forged. Changing a Jira relationship between preview and save still created a revision. | The server rebuilds only the reviewed projection. Another edit stays unsaved on the board. A failed save offers an unsaved JSON copy. |
| R02 | A second viewer opening another project redirected a draft at the same revision number. A mapping could be overwritten without reviewing its old value. | Requests are pinned to the campaign. The workbench supplies a digest. Saved Rovo actions require the ID and revision. Comment access is checked again before returning a draft or saved evidence. |
| R03 | The second teaser timeline was absent. Older saved campaigns reported an unmatched file after the new sample was added. | The matching manifest identifies Alt 02. The old file fails, the new one matches all 84 frames and the gate continues to refuse it until picture approval. Other holds remain. This sequence used simulated Jira. |
| F03, F05 | Conflicting IDs and missing categories appeared complete. The panel omitted the rule revision and publishing instant. | Incomplete reads block preview. The handoff shows the rule revision and schedule. |
| F09, F11 | A reverse lookup without its mapping passed. A timed-out issue could be duplicated while hidden from search. | The gate fails closed. A pending write with no match requires reconciliation. An unassignable selection stops the commit before writes. |

Jira and Forge storage cannot commit atomically. The final Graph read time is recorded for review. A producer can correct an existing mapping when it is not already part of a saved Graph link. Saved graph relationships remain protected. Use a test installation with synthetic footage. Existing unbound mappings should be reviewed and confirmed again before relying on multi-project lookups.

## Reproduction

Use Node 24. The media and kit checks also use FFmpeg, Python and OpenTimelineIO 0.18.1.

```sh
npm ci
npx playwright install chromium
npm run verify:local
npm run verify:media
npm run verify:otio-export
npm run eval:fingerprint
(cd kit && python verify_kit.py --otio --media)
```

The Playwright download endpoint was unavailable during this run. The suite ran with Chromium 158.0.8127.0 supplied outside the repository. A dynamic import in the older-sample browser check failed under the complete suite. A static import resolved it. The [build record](../BUILD_STATUS.md) lists final counts. The fingerprint evaluation ran in an isolated copy to preserve the tracked benchmark. At distance 8 with crop regions, the centered vertical case matched 24 of 24 frames and the clean alternate had zero false positives. The 20% off-center test missed all 24 frames and the single inserted frame test missed one. A negative perceptual match cannot establish clearance.

The new sample was generated with `python tools/make_teaser.py --revision 2` and the sample builder in `tools/build-samples.mts`. The builder was run in an isolated output directory to preserve unrelated fixture bytes. Regenerate the complete sample set with `npm run build:samples`. Local FFmpeg versions may produce different encoded hashes.

## Changed code and tests

- Backend and contracts cover `backend/{access,forge,index,ports,service}.ts` and `manifest.yml`.
- The engine changes are in `packages/engine/src/{coordination,sample}.ts` and `packages/engine/test/gate.test.ts`.
- The workbench changes are in `static/workbench/src/{App,HandoffPanel,features,panels}.tsx` and `static/workbench/src/{backend,state}.ts`.
- The teaser files are in `fixtures/racing-extra/teaser-v2.{otio,mp4}`, `static/workbench/public/samples/racing.json` and `static/workbench/public/samples/racing/teaser-v2.jpg`. The generator, sample builder, OTIO exporter and demo packager are under `tools/`.
- Regression coverage is in `tests/integration/`, `e2e/handoff.spec.ts` and `e2e/workbench.spec.ts`. The Git diff from the combined merge commit lists each changed path.

## External checks and remaining proposals

`forge whoami` and `forge lint` both reported no signed-in Forge user. No deployment, workflow change, live Jira work creation, field update or Rovo answer was verified. Use the [live walkthrough](LIVE_HANDOFF.md) on an authorized test site before claiming those results.

R04 remains proposed. A Confluence policy source needs cross-product permissions, version checks and a reviewed diff after the Jira-only installation works. R05 remains unmeasured. A permission-cleared production edit and independent editor labels are required for the [validation form](VALIDATION_FORM.md). The synthetic tests provide no estimate of time saved in production.
