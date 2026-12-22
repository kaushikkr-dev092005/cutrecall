# Evidence

The [current build status](../BUILD_STATUS.md) records the combined branch tests and the latest local re-run. [IMPLEMENTATION.md](IMPLEMENTATION.md) is the authoritative per-feature status. The tables below preserve the earlier release branch measurements (15 to 18 December) and development install history, so their counts are historical and lower than the current ones. The December 16 and 18 installations below predate the Rovo recheck and the graph status permission. Everything is synthetic data, and no editor study has been run.

## Live observations, 22 December 2026

These results come from two builds of the `feature/graph-rovo-handoff` line. Version 2.1.0 is commit `09d79c7`, with the graph fix. Version 2.2.0 is commit `34ebc77`, which adds the Rovo recheck fix. **The other hardening changes on this branch have not run on a site.** Deployments, versions and logs were read with the Forge CLI. Screen results were reported by the tester from the app, Jira and Rovo, using synthetic items. No recording is kept in this repository. Times are UTC.

| What | Where | Result |
|---|---|---|
| Deployment | Forge CLI | Production 2.0.0 at 08:28, 2.1.0 at 09:56 and 2.2.0 at 10:26, installed on one Forge demo site. Development 4.5.0 at 09:42, installed on one test site. |
| Graph read with a `kinds` filter | Development 4.1.0 and 4.3.0 logs | Refused with `OperationNotSupported` in all five filtered forms tried. The same request without the filter was answered. The app now omits it and uses Jira to tell links and children from parents and blockers. |
| Linked work read | Development 4.5.0 | One page. The related item appeared with its Jira status, matching Jira, and no partial warning. A sub-task appeared as unmapped. |
| Item blocked by the campaign item | Development 4.5.0 | Not shown, as intended. The test does not tell whether the app left it out or the graph had not indexed it. |
| Reopening a completed item | Development 4.5.0 | Done to To Do in Jira. After a new read the completion warning cleared and the footage stayed on Hold. |
| Linked work read | Production 2.1.0 | One page, one item, In Progress and Hold. |
| Rovo recheck, before the fix | Production 2.1.0 | Rovo answered with the new Jira status, the unchanged Hold, 4 and 5 deliveries, 2 and 3 holds, effort 3 and 5, and a simulated replacement. **Its account of what had changed was wrong**: it called an existing link new, presented the saved-plan gap as a change and did not mention the status change. This is not counted as a pass. |
| Rovo recheck, after the fix | Production 2.2.0 | **Passed for one change.** Linked work was read at 10:29:21 with the item In Progress. The item was moved to Done in Jira, and Rovo was asked at 10:29:42 with the same reference and no new read. It reported the move from In Progress to Done, the delivery still on Hold with 12 restricted frames, no linked item added or removed, and totals still at 5 deliveries, 3 holds and 5 effort units. It gave the source and output frames, the rule and the owner, and described the repairs separately as a simulation that needs human approval. |
| Sharing link | Atlassian's app page | The generated link opened the CutRecall for Jira page for a signed-in user, and the page said the app was installed on at least one site. **Get app** was not selected and nothing was installed. This does not show that the link can install the app, or that it opens for someone who is signed out or in another organization. |
| Rovo on the development site | Development 4.5.0 | Jira reported Rovo as disabled, and the app said so. |

The recheck fault was in the data the app sent. It was fixed in `ba01f95` and `34ebc77` and deployed as 2.2.0. The live pass is one case: one status change on one linked item, with both reads complete and on one page. An added or removed link, a changed hold, an unchanged recheck and an incomplete read are covered only by simulated tests in `tests/integration/handoff.test.ts`. Rovo words its own answers, so another reply may differ.

Not observed on a site: more than one page of linked work, refused or withdrawn access, children of an epic, applying a graph preview, creating Jira work, the release gate on a transition, the Release clearance field, the issue panel, and installing from the sharing link.

Simulated only, on the same day: 21 paging and access cases ran the graph reader against an executable copy of the schema the live site publishes, with invented data. They cover 0 to 101 linked items, repeated and stuck pages, and refusals from the graph and from Jira.

## Linked work comparison

`tests/integration/handoff.test.ts` covers a completed teaser with 12 restricted frames, original plan replay, missing links, pending approvals, stale references, project changes and a refused release. `tests/integration/forge-adapters.test.ts` exercises the real resolver and Rovo handler with simulated Forge APIs. `e2e/handoff.spec.ts` checks the question sent to chat, manual preview, blocked partial graph and disabled Rovo using a simulated bridge. [Repeat the test on Jira](LIVE_HANDOFF.md) before reporting a live result.

## Environment

| Item | Value |
|---|---|
| Date | 2026-12-15 (IST) |
| Machine | 12th Gen Intel Core i5-12450H, 12 logical cores, 32 GB, Windows (win32 10.0.26300) |
| Node / npm | v26.14.0 / 11.21.3 |
| Python / OTIO | 3.12.10 / opentimelineio 0.18.1 |
| FFmpeg | 9.0.2 essentials build (gyan.dev), from the `imageio-ffmpeg` wheel, copied to `.tools/` |
| Forge CLI | @forge/cli 16.1.0 (warns: supports Node 22.x or 24.x) |
| Manifest schema | @forge/manifest 13.10.0 |
| Forge runtime in manifest | nodejs26.x (listed as recommended in the manifest reference on 2026-12-15) |

## Verified locally (release branch, 15 December, historical counts)

| Check | Command | Result |
|---|---|---|
| Kit reference checker | `cd kit && python verify_kit.py --otio --media` | PASS: 7 timelines, 8 cases, 24 end boundaries, file hashes; OTIO reader passed; **960** decoded frame comparisons passed |
| Type safety | `npm run check` | 0 errors (strict, `noUncheckedIndexedAccess`) |
| Engine and integration tests | `npm run test` | **157 passed**, 0 failed (16 files: 110 engine, 47 integration), including 9 regression tests from the adversarial review |
| Offline verification | `npm run verify:offline` | **19 PASS**, 0 FAIL: all 8 kit cases, both minimum edit costs (3 and 4, proven optimal), 24 boundaries, 7 Harbour Lights deliveries against pixel labels, 11 renders exact decoded match |
| Media re-decode | `npm run verify:media` | **22 files PASS**, 4,454 decoded frames re-hashed equal to the bundled media reports |
| Browser tests | `npm run test:e2e` | **15 passed** (14 desktop at 1440 px, 1 at 390 px), real Chromium, local preview |
| OTIO export | `npm run verify:otio-export` | The official OpenTimelineIO 0.18.1 reader loads all **12** exported files (11 sample delivery timelines and the repaired bumper) |
| Manifest | `npm run validate:manifest` | passes the @forge/manifest 13.10.0 JSON schema (globalPage, issuePanel, rovo:agent, 5 actions, workflowValidator, customField, 7 functions) |
| First finding | e2e timer | 1.2 to 1.3 s from clicking **Load sample launch** to the first Hold card, including the sample fetch (local preview, not Jira) |

### What the tests establish

- **One-frame boundary.** Extending the restriction from `[240,252)` to `[240,253)` turns the bumper into a Hold at output 24 showing camera frame 252, reproduced from the OTIO files, for every end from 241 to 264.
- **Independent oracle.** 500 seeded random nested compositions (forward, reverse, freeze, ×1/2, ×2, ×3/2, ×1001/1000, three layers, disabled items) give identical frame sets from the engine and from `tests/oracle/enumerate.ts` (seed 424242).
- **Solver.** Exact search equals brute force on 400 seeded random instances with conflicts and shared export weights (seed 20261215). The brief's counterexample gives greedy 9 and exact 8. Interrupted searches report `best-found`.
- **Stale export.** `launch-v2.otio` with `launch-v1.mp4` is refused. The decoded frames of that file are traced to cam07 240–251 at output 204–215. With `launch-v2.mp4` the result is an exact decoded match.
- **Coordination contract** (fakes, not the live platform). Zero duplicate work items after a repeated commit, two concurrent commits, a timeout after a successful create with a lagging search index, and a failure followed by a retry.

## Independent second project (Harbour Lights)

Authored by `tools/make_documentary.py` with the official OpenTimelineIO library, not by the CutRecall engine. It shares no IDs, names, rates or layout with the racing kit: 24000/1001 fps, a nested montage stack, a V2 overlay track, an audio track with a missing reference, a dissolve, reverse, half-speed and freeze effects, and a 01:00:00:00 start time. Media identity uses generic `sha256` metadata only.

Renders were produced by a separate Python renderer that reads the OTIO files through the official library. Ground-truth labels were then made by tracing decoded pixels of every render back to the restricted Cam A frames 300–323, with no timeline math.

| Delivery | Generation | Pixel labels | Engine |
|---|---|---|---|
| Documentary v2 (re-cut) | 1 | none | none |
| Official trailer | 2 (from doc-v1 render) | 8–31 | 8–31 |
| YouTube Short (reversed) | 2 | 8–19 | 8–19 |
| Behind-the-scenes reel (half speed) | 2 | 24–47 | 24–47 |
| Instagram ad | 3 (from trailer render) | 8–31 | 8–31 |
| Regional campaign | 3 | none | none |
| Sponsor campaign (freeze) | 3 | 10–33 | 10–33 |

Mismatches: none. One generic engine change was made while authoring this project, before its first analysis run: unresolved references on **audio** tracks no longer raise picture reviews (the project has an audio track with a missing reference). No mapping code was changed to fit its results.

Lineage failure modes (tests): withholding the trailer manifest turns exactly the trailer's descendants into Review required (`lineage-missing`) while the other branch stays a Hold; corrupting a parent digest yields `lineage-parent-mismatch`.

Limitation: this second project is synthetic. Permission-cleared real footage (for example The Tangent Theory) and a blind labeling by an independent editor are still needed. Use [VALIDATION_FORM.md](VALIDATION_FORM.md).

## Baselines versus CutRecall (`npm run benchmark`)

| Project | Truth holds | Source-only baseline | Source + time baseline | CutRecall |
|---|---|---|---|---|
| Racing at 240–252 (4 deliveries) | 3 | 4 holds, 1 false | 3 holds, 0 false | 3 holds, 0 false, 0 missed |
| Harbour Lights (7 deliveries) | 5 | 7 holds, 2 false | 7 holds, 2 false | 5 holds, 0 false, 0 missed |

Repair: racing 4 (2 edits, 3 distinct re-exports, runner-up 5). Harbour Lights 9 with one export unit per distinct re-export (root fix of the documentary edit plus 7 re-exports; runner-up of per-cut re-conforms 11).

These are tiny labeled sets. They show the mechanism; they do not measure real-world accuracy or time saved. No user timing study has been run.

## Scale (seeded synthetic campaigns, same machine)

Latest run after the adversarial-review fixes. Median of 7 runs for analysis, 3 for planning. "Cold" uses fresh object copies so no memoized digest is reused. "Re-analysis after one edit" shares unchanged edit objects, as the UI does.

| Deliveries | Placements | Holds | Full analysis, cold (median / p95) | Re-analysis after one edit (median) | Plan (median) | Plan result |
|---|---|---|---|---|---|---|
| 50 | 2,200 | 4 | 36 ms / 44 ms | 18 ms | 43 ms | optimal, branch-and-bound, 12 candidates |
| 200 | 12,800 | 22 | 206 ms / 227 ms | 102 ms | 445 ms | optimal, branch-and-bound, 43 candidates |
| 500 | 41,600 | 35 | 2,111 ms / 2,452 ms | 1,066 ms | 3,580 ms | best found, greedy, 81 candidates |

The incremental path agreed with a full rebuild in every case. Memoizing per-edit digests halved re-analysis after a small change.

Timing on this laptop varies between sessions: an earlier run measured the 500-delivery cold analysis at 732 ms. A same-session A/B run of the previous commit and the current engine on the 500-delivery campaign took 7.20 s and 7.25 s for three runs, so the review fixes did not slow the engine. Treat these as order-of-magnitude figures for this hardware. Forge invocation latency and Jira API latency are not included and have not been measured.

## Perceptual search (`npm run eval:fingerprint`)

Query: dHash of Cam A frames 300–323, run in two modes: the whole-frame hash only, and the whole-frame hash plus 20 crop-region hashes per source frame (centre 90%, centre 80%, centre square and seventeen 9:16 windows across the width). Region hashes must match within 5 bits, the whole frame within 8. Both limits were chosen from this table.

| Case | Truth frames | Whole frame only: found / FP / FN | With crop regions: found / FP / FN |
|---|---|---|---|
| Trailer, lossless | 24 | 24 / 0 / 0 | 24 / 0 / 0 |
| Trailer, lossy re-encode CRF 32 | 24 | 24 / 0 / 0 | 24 / 0 / 0 |
| Trailer, 10% crop and rescale | 24 | 0 / 0 / **24** | 24 / 0 / 0 |
| Trailer, 9:16 vertical crop (centre) | 24 | 0 / 0 / **24** | 24 / 0 / 0 |
| Trailer, 9:16 vertical crop (off centre, 20%) | 24 | 0 / 0 / **24** | 0 / 0 / **24** |
| Trailer, one frame inserted at 20 | 24 | 24 / 0 / 0 | 24 / 0 / 0 |
| Short, reversed | 12 | 12 / 0 / 0 | 12 / 0 / 0 |
| Sponsor, freeze frame | 24 | 24 / 0 / 0 | 24 / 0 / 0 |
| Controls: regional, doc-v2, clean alternate, black | 0 | 0 / 0 / 0 | 0 / 0 / 0 |

Crop regions close the 10% crop and the centred vertical cut with no new false positives in the controls. A vertical window 20% off centre is still missed, and a region limit of 6 bits added 66 false positives on the clean alternate take, so the limit stays at 5. A negative search is never treated as clearance. Region hashes are stored only for source media; the largest report (`ferry_a`, 480 frames) is 203 KB, under the 240 KiB Forge KVS value limit. Full results: `docs/measurements/fingerprint.json`.

## Adversarial review (Phase 4)

An independent reviewer in a clean context tried to break the engine with scratch inputs and confirmed **11 defects**. All were fixed, and each now has a regression test in `packages/engine/test/review.test.ts`:

| # | Defect | Severity | Fix |
|---|---|---|---|
| 1 | A nested OTIO `Track` with its own `source_range` was trimmed twice, **missing a real exposure** | High | Apply the nested Track trim once |
| 2 | Transitions at a track's start or end produced placements outside the edit | Medium | Clip handles to the track extent |
| 3 | Generic `Effect.1` time effects (for example `TimeRemap`) were treated as picture-only | High | Read `effect_name` for generic effects; unknown time effects force review |
| 4 | A transparent region of an upper nested edit hid lower tracks, downgrading a visible Hold to Review | High | Occlusion uses the rendered coverage of nested edits; `resolveFrame` falls through gaps |
| 5 | Above 60 candidates, a stuck greedy cover was reported as found; a node-limited search reported "infeasible" | High | New status `no-plan-found`; infeasible only when proven |
| 6 | Trims inside nested edits did not propagate to parents | Medium | Trims are offered only on delivery timelines that nothing nests |
| 7 | Trims dropped trailing gaps from the duration | Low | Duration shrinks by the trimmed frames |
| 8 | Slips and trims left transition handles on old frames | Medium | Slips move their handles; trims are not offered on tracks with handles |
| 9 | Reschedule could land before a lift with milliseconds | Low | Round up to a whole second |
| 10 | Reschedule ignored another restriction's `notBefore` window | Medium | Check every restriction touching the footage at the new time; new violations are now detected per finding, not per delivery |
| 11 | `parseInstant` accepted 30 February, month 13, 24:00, 60 seconds and +25:00 | Medium | Reject invalid calendar values and offsets |

The reviewer also confirmed as correct: 3,000 random three-level campaigns against the oracle and `resolveFrame`; 100,000 random branch-and-bound instances against brute force with export and review weights; rate conversions (25 in 50, with ×2 warp); non-zero source origins; and DST handling in Europe/London, Australia/Sydney and Lord Howe.

Open suspicions, not fixed: an audio restriction inside a nested edit placed on a video track is skipped (no sample uses audio restrictions); `pendingDeliveries` are not repointed by a repair preview (previews are never applied to the saved campaign); the OTIO meaning of `time_scalar = -1` is not precisely specified, so reverse handling should be confirmed against the adapters in use.

### Graph outage (challenge: "make the graph temporarily unavailable")

Found by code reading during the challenge pass and fixed. Before the fix, `forgeGraph.hierarchy` did not check the HTTP status, and it treated a GraphQL response with `data: null` as an empty result. A transient outage or a permission error therefore reported **every** previously linked delivery as a removed link, so the workbench marked them all for reconciliation. It also replaced the stored baseline with an empty list, so the next good run reported every link as newly joined. Links beyond the first page of 25 were reported as removed in the same way.

Now:
- An HTTP failure, a network error, a non-JSON body or a GraphQL response without a hierarchy raises `GraphUnavailableError`. The resolver returns `code: 'unavailable'` with "Nothing was changed". The stored baseline is untouched.
- The combined branch follows up to four pages of 25 nodes. A partial response suppresses removals, retains older keys and disables preview. The UI says so.
- Tests: three adapter tests in `tests/integration/forge-adapters.test.ts` and two service tests in `tests/integration/service.test.ts`. These use mocks and fakes, so the live error shapes are still unverified.

## Release features (branch `feature/release-gate-and-recall`)

Built after the review "a strong engine with a weak Atlassian story". Each feature is tested locally; the Jira-side behaviour is contract-tested only until it is run on the site.

| Feature | What it does | Evidence |
|---|---|---|
| Release Gate | `jira:workflowValidator` (`projectTypes`: company- and team-managed). Refuses the move to Published while a linked delivery is on Hold, needs a takedown or review, has a stale or missing export, or awaits approval. Also refuses publishing *early* when that instant is still inside an embargo. Fails closed if the check cannot run. Refusals go to the audit trail. A read-only `Release clearance` custom field carries the status for boards and JQL, written on every save. | `packages/engine/test/gate.test.ts` (7), `tests/integration/gate.test.ts` (5), validator handler and field adapter in `tests/integration/forge-gate.test.ts` (5) |
| Recall from a still | A pasted image is hashed in the browser (BT.601 luma dHash, same grid as the media helper) and matched against source media and renders. Render matches are traced through the timeline to the camera frame. The proposed span is the run of source frames within 2 bits of the best match. | `packages/engine/test/still.test.ts`: a 1280×720 lossy screenshot of cam07 frame 245 matches cam07 240–251; a bumper frame traces to cam07 252; a 9:16 grab matches through a crop region; the clean alt take matches alt02; flat stills are refused |
| Embargo intake | Deterministic parser for messages such as "hold Cam 07 through 10:12 until 6 pm IST": source by name, inclusive frame ranges or timecode (SS:FF to HH:MM:SS:FF), clock times with zones, dates, "no lift", consent withdrawn "from". Every assumption is listed; anything unreadable becomes a blocking question, including DST gaps and repeats. Rovo action `cutrecall-draft-restriction` (CREATE) reads a work item's newest comments; the user comes from the invocation context, never from LLM input. Drafts are stored; the producer confirms on a diff with the impact on every delivery, then saves. | `packages/engine/test/intake.test.ts` (9), `tests/integration/intake.test.ts` (4), Rovo handler in `forge-gate.test.ts` |
| Already-published recall | As-of clock on the campaign. A delivery whose publish time has passed is evaluated at the as-of instant, because the file is still public. New statuses: "Published: takedown required" and "Published" (with a breach note if it went out inside a window that has since ended). Reschedules are never offered for published deliveries. | `packages/engine/test/published.test.ts` (6), including consent withdrawn after release |
| Safety margin | For each clear delivery: frames the restriction can grow before it is hit (exact, by binary search over the real exposure trace) and minutes outside the time window. The bumper reads "0 frames of margin (next: source 252)" before +1 frame. | `packages/engine/test/margin.test.ts` (5): growing by margin + 1 always creates an overlap |
| Corrected timeline export | OTIO writer for any edit revision, including repaired ones: nested Stacks, transitions rebuilt from handles, reverse, freeze, retime, identities in `metadata.cutrecall`. What OTIO cannot carry is listed and kept flagged (an unsupported mapping becomes a `TimeEffect`). | `packages/engine/test/otio-export.test.ts` (7): every sample delivery re-imports frame for frame with identical exposure against the oracle; OTIO 0.18.1 reads all 12 files |
| Crop-robust matching | 20 crop-region hashes per source frame; see the perceptual search table above. | `npm run eval:fingerprint` |

## Prior development installations

Run on 2026-12-16 from this machine (Forge CLI 16.1.0, Node 26.14.0, which the CLI warns is outside its supported 22/24 range):

| Check | Command | Result |
|---|---|---|
| Lint | `forge lint` | No issues found |
| Deploy | `forge deploy -e development --non-interactive` | Deployed, app version 2.0.0 |
| Install | `forge install -e development --site kaushiksworkspace-50acae93.atlassian.net --product jira` | Install in Jira complete; scopes storage:app, read:jira-work, write:jira-work, read:jira-user, read:graph:issue:jira |
| Install state | `forge install list` | development, Jira, version 2, Up-to-date |

On 2026-12-18 the branch `feature/release-gate-and-recall` was deployed to development (app version 3.0.0, a major version because of the new `write:app-data:jira` scope) and the installation was upgraded: `forge install list` shows version 3, Up-to-date. `forge logs` showed no invocations yet.

For later runs, and for what is still unobserved, see [Live observations](#live-observations-22-december-2026).

## Failed

None of the checks above currently fail.

## Unverified (implemented, contract-tested only)

The adapter tests in `tests/integration/forge-adapters.test.ts` mock `@forge/api` and `@forge/kvs`. They check request paths, bodies, JQL escaping, GraphQL variables, response parsing and error mapping, not live acceptance. The graph field selection and the Rovo recheck have since been answered on a live site, as listed above.

- Jira REST calls in `backend/forge.ts` (project search, create metadata, create, link, JQL search via `/rest/api/3/search/jql`).
- Teamwork Graph paging beyond one page, and refused access, on a live site.
- `kvs.set` with `keyPolicy: 'FAIL_IF_EXISTS'` error shape on conflict.
- The other five Rovo actions, and recheck cases other than a single status change.
- `jira:workflowValidator` lambda arguments (`issue.key`) and the refusal message display on a real transition, in a team-managed space.
- Release clearance field discovery (`schema.custom` ending in `release-clearance`) and `POST /rest/api/3/app/field/value` as the app.
- Rovo action context shape for the user's accountId (`principal.accountId` or `accountId`) and the viewed work item key.
- Issue panel icon path `resource:workbench;icon.svg`.
- Installing from the sharing link, on any site. The link has only been opened.

## Phase evaluations against the five criteria

### After Phase 1 (foundation)

| Criterion | Assessment | Weakest point and action |
|---|---|---|
| Technological implementation | Exact engine, oracle, OTIO import and stale-export detection all verified locally | No live Atlassian run. Action: the backend was finished against current docs, with contract tests and a runnable installation path |
| Design | No UI yet at that point | Built the workbench next |
| Potential impact | Baseline comparison showed false holds removed | Only the kit project. Action: built Harbour Lights |
| Innovation | Frame-exact plus policy plus repair | Generational Recall not yet built |
| Presentation | — | — |

### After Phase 2 (differentiation)

| Criterion | Assessment | Weakest point and action |
|---|---|---|
| Technological implementation | Generational Recall verified against real renders across three generations; idempotent coordination contract-tested | Still no live site |
| Design | Timeline-first workbench, inspector with source/output frames, issue panel | A first build crashed from a duplicated React copy pulled in by @forge/bridge. Fixed with `resolve.dedupe`, and caught only by the browser test. Kept the e2e suite in the loop |
| Potential impact | Two projects, 0 false holds and 0 misses on both | Synthetic only. Action: validation form for a real editor study |
| Innovation | Jira link changes the delivery set and the plan (3 → 5); root versus per-cut repair across generations | — |
| Presentation | Demo script written against real behavior | Needs a recording on a live site |

### After Phase 3 (advanced)

Perceptual search measured with explicit failures (cropping). Benchmarks recorded with honest incremental numbers. Weakest: the incremental re-index gain is small; documented rather than overstated.

### Phase 4 (readiness) status

The 18 December workbench is local only. The earlier development installation was confirmed with the CLI. Jira writes, the live Teamwork Graph result, Rovo and judge installation on a separate site still need platform verification. See [build status](../BUILD_STATUS.md).

## Data provenance

All sample media is synthetic. The racing media, timelines and policy come from the supplied kit (`kit/`, checksums in `kit/SHA256SUMS`). The teaser and Harbour Lights were authored and rendered by the scripts in `tools/`. People, brands and policies are fictional. Viewing proxies are JPEG sprites generated by FFmpeg and are never compared with original hashes.


Project picker illustrations are generated cover art. The [artwork record](COVER_ART.md) includes the prompt. No illustration is used for frame analysis or displayed as source or output evidence.
