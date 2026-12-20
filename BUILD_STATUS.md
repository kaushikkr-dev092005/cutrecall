# CutRecall build status

Updated 20 December 2026 IST for `feature/graph-rovo-handoff`.

The comparison combines the redesigned workbench from `master` with the release features from `feature/release-gate-and-recall`. It adds a fresh Jira and Teamwork Graph read from Rovo, replay of the original edit plan, a reviewable comparison and project-specific lookup for newly mapped release checks.

## Local verification

Checked with Node 24 on Linux. The Atlassian API tests use simulated responses. Browser tests run in Chromium.

| Check | Result |
|---|---|
| `npm run verify:local` | Passed, including TypeScript, the production build and the following checks |
| `npm test` | 110 engine tests and 67 integration tests passed |
| `npm run verify:offline` | 19 checks passed |
| `npm run validate:manifest` | Schema passed with 6 actions, 1 agent, 1 validator and 1 custom field |
| `npm run test:e2e` | 25 passed, including the narrow view and a simulated Forge bridge |
| `npm run verify:media` | All 22 files matched, with 4,454 decoded frames |
| `npm run verify:otio-export` | OpenTimelineIO 0.18.1 read all 12 exports |
| `cd kit && python verify_kit.py --otio --media` | 7 timelines, 8 cases, 24 end boundaries and 960 decoded frame comparisons passed |

The clean-take still was regenerated from the kit video with FFmpeg 9.0.2 and verified against the original Git blob before the final test run. Its bytes are unchanged.

## What remains unverified

The earlier release branch records a version 3 development installation on 18 December. That build predates this comparison. This combined branch has no verified Forge lint, deployment, live app test or judge installation link. The new issue-status scope requires an installation upgrade on an existing site.

Follow the [installed Jira and Rovo walkthrough](docs/LIVE_HANDOFF.md). Capture an actual relationship change, the Rovo action rereading the same reference after a status change, the Jira transition result and a separate-site installation. Keep the sample media labeled in the recording.

[More test evidence](docs/EVIDENCE.md) · [Local walkthrough](docs/JUDGE.md)
