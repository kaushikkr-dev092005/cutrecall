# Devpost draft

> Fill every `<placeholder>` only with real, working links. Do not submit claims marked unverified in docs/EVIDENCE.md. All sample media, people and policies are synthetic. No independent editor study has been run, so this text makes no time-saving or impact claim and none may be added. Atlassian features below are contract-tested with simulated transport. Only those listed under "Live observations" in docs/EVIDENCE.md have been seen on a live Jira site.

**Name:** CutRecall
**Tagline:** Jira says the teaser is done. CutRecall shows the twelve frames that still cannot ship.
**Category:** Apps for Specialized Industries
**Bonus categories:** Best Teamwork Graph Integration (the live before and after was seen on 22 December; claim it once the capture is recorded). Best Rovo Agent (a correct live reply was seen on 22 December for one status change; claim it once that reply is recorded).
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
- Uses Jira as the operational home. The first part has run on live Jira sites with synthetic items. The others are contract-tested against simulated responses unless noted (see docs/EVIDENCE.md):
  - A Teamwork Graph read of the work items linked to the campaign. Live, a linked teaser joined the analysis, and reopening it in Jira cleared the completion warning while its frames stayed on hold.
  - Creation of confirmed recall, repair, export and review work, once, even across retries. The tests simulate double clicks, concurrent commits and a timeout after a successful create.
  - A Rovo coordinator that rechecks linked deliveries from a reference and explains the frames the original repair missed. On a live site, after an item was moved to Done in Jira, it reported the move and that the delivery was still on hold with 12 restricted frames. That is one observed case. A separate action drafts restrictions for producer review.
  - An optional validator that refuses a configured Jira transition while a mapped delivery still needs work.

## How we built it

Forge (Custom UI, resolvers, KVS, Rovo agent and actions), React, a pure TypeScript engine shared by browser and backend, Vitest with fast-check, Playwright, and Python with the official OTIO library and FFmpeg for an independently authored test project and its renders.

## Challenges

- Making "one frame" exact under rational rates and retimes: an inverse mapping with exact `ceil` arithmetic, checked against an independent frame enumerator.
- Checking the engine wasn't fitted to the sample: a second project authored and rendered by separate code, labeled by tracing decoded pixels, matched with one generic engine change made while authoring it, before its first analysis run (unresolved references on audio tracks no longer raise picture reviews). No mapping code was changed to fit its results.
- Retry-safe Jira writes: idempotency keys, a set-if-absent ledger lock and token search to reconcile a timeout after a successful create. Verified against a fake Jira only.

## Accomplishments (measured, see docs/EVIDENCE.md)

- 0 false holds and 0 misses on both labeled projects (synthetic, 4 and 7 deliveries). A source-only baseline gave 1 false hold on the racing set and 2 on Harbour Lights. A source-plus-time baseline gave 0 false holds on the racing set and 2 on Harbour Lights.
- 960 kit frames and the bundled sample renders re-decoded with FFmpeg and matched (`npm run verify:media`, `python3 kit/verify_kit.py --media`). Current counts are in BUILD_STATUS.md.
- Engine, integration and browser suites, a 500-case oracle comparison, 400-case solver property tests, and 11 defects found and fixed by an adversarial review run in a clean context.

## What's next

Run the independent editor study with permission-cleared footage; until then the results above show the mechanism on synthetic data and say nothing about time saved or real-world accuracy. Turn on and verify Confluence policy pages as rule evidence. Improve matching for off-center crops. Evaluate controls at the actual point of publishing.

## Honest limits

Live verification is partial. Deployment, one page of linked work and one correct Rovo recheck of a status change were observed with synthetic items. Jira work creation, a refused workflow transition, the Release clearance field, the other Rovo actions, larger graphs, refused access and an install from the sharing link are not. The link has been opened while signed in, but not used to install the app. The validator applies only to configured Jira transitions. CutRecall never controls an external video outlet. Pixel verification requires a local media report. Inside Forge, render identity is checked by hash. A shifted crop can defeat perceptual search. Sample data is synthetic.
