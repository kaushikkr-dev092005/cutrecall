# BUILD_STATUS

Updated 2026-12-18 (IST). Keep this short: checkpoint, last passing commands, blockers, next step.

## Current checkpoint

Branch `feature/release-gate-and-recall` adds the release gate, embargo intake, recall from a still, already-published recall, safety margins, corrected OTIO export and crop-robust matching. It is **deployed to development (app version 3.0.0) and installed on kaushiksworkspace-50acae93.atlassian.net (Jira)**, app ID 763e43cb-5801-41e1-8481-19b42c84bb46. The branch is not merged into `master` yet; a UI redesign is in progress there in parallel. No live in-app check has run yet (`forge logs` is empty).

| Area | State |
|---|---|
| Kit verification | Passed, including OTIO 0.18.1 reader and 960 decoded frames |
| Engine (frame mapping, policy, verification, solver, lineage) | Done, tested |
| Independent second project (Harbour Lights, 24000/1001, real renders across 3 generations) | Done, tested against decoded-pixel labels |
| Generational Recall | Done, tested |
| Release gate validator and Release clearance field | Done; engine and contract tests; **unverified on the site** |
| Embargo intake (parser, Rovo CREATE action, drafts, review) | Done; engine, service and handler tests; **Rovo unverified on the site** |
| Recall from a still, crop-robust matching | Done; measured (docs/EVIDENCE.md) |
| Already-published recall (as-of clock, takedown status) | Done, tested |
| Safety margin | Done, tested |
| Corrected timeline export (OTIO) | Done; round trip tested; official OTIO 0.18.1 reads every exported file |
| Forge backend (KVS storage, Jira writes with idempotency ledger, Teamwork Graph curated query, Rovo actions) | Done; contract-tested with fakes only |
| Custom UI workbench and issue panel | Done; browser-tested in local preview |
| `forge lint` / deploy / install | Done on development: lint clean, version 3 deployed with the `write:app-data:jira` scope, installation upgraded, Up-to-date |
| Live Jira, Teamwork Graph, Rovo, gate | **Unverified**: needs the owner in the browser (docs/JUDGE.md sections 4 and 7) |

## Last passing commands (2026-12-18, on the branch)

```
npm run check                               # 0 errors
npm run test                                # 157 passed (110 engine, 47 integration)
npm run verify:offline                      # 19 PASS, 0 FAIL
npm run verify:media                        # 22 files PASS (FFmpeg)
npm run verify:otio-export                  # OTIO 0.18.1 reads 12 exported files (Python)
npm run eval:fingerprint                    # docs/measurements/fingerprint.json
npm run build                               # backend bundle + Custom UI
npx playwright test                         # 15 passed (Chromium, local preview)
npm run validate:manifest                   # passes @forge/manifest 13.10.0 schema
```

## Blockers needing the owner

0. **Node version for the Forge CLI.** This machine has Node 26; @forge/cli 16.1.0 warns that it supports Node 22 or 24. Deploy and install worked anyway.
1. **Live checks.** Only a signed-in user can run them: Platform check, the Teamwork Graph link change, Jira work creation, the Rovo agent, and the release gate on a real transition.
2. **Workflow rule.** Adding the "CutRecall release gate" rule to a transition and the "Release clearance" field to the work type needs a space admin in the Jira UI.
3. **Merge.** `feature/release-gate-and-recall` must be merged with the parallel UI redesign on `master` before the next deploy from `master`, or the deployed app loses these features.
4. **Sharing for judges.** After a production deploy, enable sharing in the developer console and generate the installation link. This needs your explicit approval because it changes distribution.

## Next executable step

In Jira: Apps → CutRecall → Load sample launch → **Jira & Teamwork Graph → Run live check**. Then follow docs/JUDGE.md section 7 to switch on the release gate and try moving the launch film's work item to Done. Record each result in docs/EVIDENCE.md.
