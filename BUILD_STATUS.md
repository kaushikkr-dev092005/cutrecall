# BUILD_STATUS

Updated 2026-12-16 (IST). Keep this short: checkpoint, last passing commands, blockers, next step.

## Current checkpoint

Phase 1 to 3 implemented locally. Phase 4 in progress. **Deployed to the development environment and installed on kaushiksworkspace-50acae93.atlassian.net (Jira)** on 2026-12-16, app ID 763e43cb-5801-41e1-8481-19b42c84bb46, Forge CLI 16.1.0 on Node 26. The live in-app checks have not been run yet.

| Area | State |
|---|---|
| Kit verification | Passed, including OTIO 0.18.1 reader and 960 decoded frames |
| Engine (frame mapping, policy, verification, solver, lineage) | Done, tested |
| Independent second project (Harbour Lights, 24000/1001, real renders across 3 generations) | Done, tested against decoded-pixel labels |
| Generational Recall | Done, tested |
| Forge backend (KVS storage, Jira writes with idempotency ledger, Teamwork Graph curated query, Rovo actions) | Done; contract-tested with fakes only |
| Custom UI workbench and issue panel | Done; browser-tested in local preview |
| `forge lint` / deploy / install | Done on development: lint "No issues found", deploy succeeded (version 2), `forge install list` shows Up-to-date |
| Live Jira, Teamwork Graph and Rovo | **Unverified**: needs Platform check and the JUDGE walkthrough run in the browser |

## Last passing commands (2026-12-16)

```
python kit/verify_kit.py --otio --media     # PASS, 960 decoded frames (FFmpeg on PATH)
npm run check                               # 0 errors
npm run test                                # 97 passed (68 engine, 29 integration)
npm run verify:offline                      # 19 PASS, 0 FAIL
npm run verify:media                        # 22 files, 4,454 frames PASS
npm run build                               # backend bundle + Custom UI
npm run test:e2e                            # 7 passed (Chromium, local preview)
npm run validate:manifest                   # passes @forge/manifest 13.10.0 schema
npm run benchmark                           # docs/measurements/benchmark.json
```

## Blockers needing the owner

0. **Node version for the Forge CLI.** This machine has Node 26; @forge/cli 16.1.0 warns that it supports Node 22 or 24. Use Node 24 LTS for `forge` commands if anything misbehaves.
1. **Forge login.** Run `npx forge login` (or set `FORGE_EMAIL` and `FORGE_API_TOKEN` from https://id.atlassian.com/manage-profile/security/api-tokens).
2. **App registration.** Run `npx forge register` in the repo root. It replaces the placeholder `app.id` in manifest.yml. Commit that change.
3. **A Jira Cloud test site** (done: kaushiksworkspace-50acae93.atlassian.net, space "My Kanban Space") where you are an admin, with Rovo enabled for the Rovo agent. A free developer site from https://go.atlassian.com/cloud-dev works.
4. **Sharing for judges.** After a production deploy, enable sharing in the developer console and generate the installation link. This needs your explicit approval because it changes distribution.

## Next executable step

```
npx forge login
npx forge register
npm run build
npx forge lint
npx forge deploy -e development
npx forge install -e development --site kaushiksworkspace-50acae93.atlassian.net --product jira
```

Then: open Apps → CutRecall → Load sample launch, run **Jira & Teamwork Graph → Run live check**, and record the result in docs/EVIDENCE.md.
