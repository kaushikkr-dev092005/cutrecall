# Evidence

Every number here was produced by a command in this repository on the machine below. Nothing is estimated. Results are grouped as **verified locally**, **verified in Atlassian**, **failed** and **unverified**.

## Environment

| Item | Value |
|---|---|
| Date | 2026-12-18 (IST) for local regression, original benchmarks from 2026-12-15 |
| Machine | 12th Gen Intel Core i5-12450H, 12 logical cores, 32 GB, Windows (win32 10.0.26300) |
| Node / npm | v26.14.0 / 11.21.3 |
| Python / OTIO | 3.12.10 / opentimelineio 0.18.1 |
| FFmpeg | 9.0.2 essentials build (gyan.dev), from the `imageio-ffmpeg` wheel, copied to `.tools/` |
| Forge CLI | @forge/cli 16.1.0 (warns: supports Node 22.x or 24.x) |
| Manifest schema | @forge/manifest 13.10.0 |
| Forge runtime in manifest | nodejs26.x (listed as recommended in the manifest reference on 2026-12-15) |

## Verified locally

| Check | Command | Result |
|---|---|---|
| Kit reference checker | `cd kit && python verify_kit.py --otio --media` | PASS: 7 timelines, 8 cases, 24 end boundaries, file hashes; OTIO reader passed; **960** decoded frame comparisons passed |
| Type safety | `npm run check` | 0 errors (strict, `noUncheckedIndexedAccess`) |
| Engine and integration tests | `npm run test` | **103 passed**, 0 failed (7 files), including 9 regression tests from the adversarial review, 11 Forge adapter contract tests and 2 graph-outage service tests |
| Offline verification | `npm run verify:offline` | **19 PASS**, 0 FAIL: all 8 kit cases, both minimum edit costs (3 and 4, proven optimal), 24 boundaries, 7 Harbour Lights deliveries against pixel labels, 11 renders exact decoded match |
| Media re-decode | `npm run verify:media` | **22 files PASS**, 4,454 decoded frames re-hashed equal to the bundled media reports |
| Browser tests | `npm run test:e2e` | **15 passed** in Chromium, including local project switching, a full three-export repair, saved revision recovery, browser download checks, the publication clock, all tabs at 390 px and the simulated Forge panel at 320 px |
| Manifest | `npm run validate:manifest` | passes the @forge/manifest 13.10.0 JSON schema (globalPage, issuePanel, rovo:agent, 4 actions, 5 functions) |
| First finding | e2e timer | 1.392 s in the 18 December run from clicking **Load sample launch** to the first Hold card, including the sample fetch (local preview, not Jira) |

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

Query: dHash of Cam A frames 300–323. Default threshold 8 bits (chosen from this table).

| Case | Truth frames | Found (≤8) | False positives | False negatives |
|---|---|---|---|---|
| Trailer, lossless | 24 | 24 | 0 | 0 |
| Trailer, lossy re-encode CRF 32 | 24 | 24 | 0 | 0 |
| Trailer, 10% crop and rescale | 24 | 0 | 0 | **24** |
| Trailer, one frame inserted at 20 | 24 | 24 | 0 | 0 |
| Short, reversed | 12 | 12 | 0 | 0 |
| Sponsor, freeze frame | 24 | 24 | 0 | 0 |
| Controls: regional, doc-v2, clean alternate, black | 0 | 0 | 0 | 0 |

At ≤4 bits the lossy re-encode is missed entirely; at ≤12 bits false positives appear in controls (12 in doc-v2). Cropping defeats this hash, so a negative search is never treated as clearance. Full results: `docs/measurements/fingerprint.json`.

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
- When `pageInfo.hasNextPage` is true, the run is marked `truncated`. No removals are inferred, and the baseline keeps the earlier keys. The UI says so.
- Tests: three adapter tests in `tests/integration/forge-adapters.test.ts` and two service tests in `tests/integration/service.test.ts`. These use mocks and fakes, so the live error shapes are still unverified.

## Verified in Atlassian

Run on 2026-12-16 from this machine (Forge CLI 16.1.0, Node 26.14.0, which the CLI warns is outside its supported 22/24 range):

| Check | Command | Result |
|---|---|---|
| Lint | `forge lint` | No issues found |
| Deploy | `forge deploy -e development --non-interactive` | Deployed, app version 2.0.0 |
| Install | `forge install -e development --site kaushiksworkspace-50acae93.atlassian.net --product jira` | Install in Jira complete; scopes storage:app, read:jira-work, write:jira-work, read:jira-user, read:graph:issue:jira |
| Install state | `forge install list` | development, Jira, version 2, Up-to-date |

Not yet run on the site: Platform check (KVS, Jira `/myself`, Teamwork Graph echo), the Teamwork Graph link change, Jira work creation and the Rovo agent.

## Failed

None of the checks above currently fail.

## Unverified (implemented, contract-tested only)

The adapter tests in `tests/integration/forge-adapters.test.ts` mock `@forge/api` and `@forge/kvs`. They check request paths, bodies, JQL escaping, GraphQL variables, response parsing and error mapping, not live acceptance.

- Jira REST calls in `backend/forge.ts` (project search, create metadata, create, link, JQL search via `/rest/api/3/search/jql`).
- Teamwork Graph curated query `jiraWorkItemHierarchy` field selection (`id key summary status { name }`) on a live site.
- `kvs.set` with `keyPolicy: 'FAIL_IF_EXISTS'` error shape on conflict.
- Rovo agent and actions.
- Issue panel icon path `resource:workbench;icon.svg`.
- Judging installation link from a second site.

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
