# Devpost draft

> Fill every `<placeholder>` only with real, working links. Do not submit claims marked unverified in docs/EVIDENCE.md.

**Name:** CutRecall
**Tagline:** Jira says the teaser is done. CutRecall shows the twelve frames that still cannot ship.
**Category:** Apps for Specialized Industries
**Bonus categories:** Best apps with Teamwork Graph integration (claim only after a live before/after capture). Best Agents (claim only if the Rovo agent runs on the site).
**Installation link:** `<installation link from the developer console>`
**Video:** `<public YouTube link, under 5 minutes>`
**Repository:** `<repository link>`

## Inspiration

Post-production teams cut one shoot into many versions: a launch film, social cuts, sponsor bumpers, trailers cut from the finished film. When a source owner changes an embargo or withdraws consent minutes before release, the question "which ones are affected?" is answered by people scrubbing timelines. A single frame decides it. Existing tools can list where a clip is used, and clearance trackers record rights. Neither tells you which exact frames are restricted at a given publication time, what the least disruptive coordinated fix is, which approvals that fix voids, or whether the file being shipped is the corrected render.

## What it does

- Reads ordinary OpenTimelineIO timelines and maps a restricted source interval to exact output frames, through nested sequences, retimes, reverses, freezes, layers and transitions, with exact rational frame rates.
- Applies time, region and outlet rules per delivery and distinguishes holds, reviews, pending verification or approval, ready cuts and already published deliveries. The publication clock flags simulated takedown needs. Every negative result lists what was checked.
- Computes the minimum-cost repair (proven optimal by branch-and-bound on normal campaigns), contrasts it with delaying release, and previews it on a sandbox copy without changing anything.
- **Generational Recall:** follows a frame through renders that were re-imported into other edits, using provenance manifests with a parent hash chain. Missing or broken lineage forces review instead of a clean result.
- Rejects a stale export: a corrected timeline paired with the old file is refused, and decoded frames show the restricted pixels are still there.
- Uses Jira as the operational home. Teamwork Graph tells it which delivery work items are linked to the campaign, and a new link changes the analysis, the named editor and the plan. Confirmed recall, repair, export and review work is created once, even across retries. The Rovo coordinator can recheck linked deliveries from a reference and explain the frames missed by the original repair. A separate action drafts restrictions for producer review. An optional validator can stop a configured Jira transition while a mapped delivery still needs work.

## How we built it

Forge (Custom UI, resolvers, KVS, Rovo agent and actions), React, a pure TypeScript engine shared by browser and backend, Vitest with fast-check, Playwright, and Python with the official OTIO library and FFmpeg for an independently authored test project and its renders.

## Challenges

- Making "one frame" exact under rational rates and retimes: an inverse mapping with exact `ceil` arithmetic, checked against an independent frame enumerator.
- Proving the engine wasn't fitted to the sample: a second project authored and rendered by separate code, labeled by tracing decoded pixels, matched with no engine changes.
- Retry-safe Jira writes: idempotency keys, a set-if-absent ledger lock and token search to reconcile a timeout after a successful create.

## Accomplishments (measured, see docs/EVIDENCE.md)

- 0 false holds and 0 misses on both labeled projects, against 1 and 2 false holds for a source-only baseline.
- 960 kit frames and 4,454 frames across both projects re-decoded and matched.
- 177 engine and integration tests, 25 browser tests, 500-case oracle and 400-case solver property tests, and 11 defects found and fixed by an independent adversarial review.

## What's next

Run the editor study with permission-cleared footage. Confluence policy pages as rule evidence. Improve matching for off-center crops. Evaluate controls at the actual point of publishing.

## Honest limits

The validator applies only to configured Jira transitions. CutRecall never controls an external video outlet. Pixel verification requires a local media report. Inside Forge, render identity is checked by hash. A shifted crop can defeat perceptual search. Sample data is synthetic.
