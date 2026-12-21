# CutRecall

CutRecall is an Atlassian Forge app for Jira that answers four questions when a footage restriction changes close to release:

1. Which exact output frames of which deliveries show the restricted source frames, under the policy that applies at each delivery's publication time?
2. What is the cheapest coordinated fix across shared edits and derived exports?
3. Which approvals does that change invalidate, including in exports that were cut from other exports?
4. Does the file being shipped actually contain the fix?

Category: **Apps for Specialized Industries** (film, sports broadcasting, post-production). Codegeist 2026.

> **Can a Done ticket still have a hold?** [Try the Jira and Rovo walkthrough](docs/LIVE_HANDOFF.md). In the racing sample the original fix misses all 12 embargoed frames in the newly linked teaser. The comparison shows the old and revised plans side by side. This build has local and simulated integration coverage. [Live verification is pending](BUILD_STATUS.md).

## Quick start (local preview, no Atlassian account)

Requires Node 22.18 or later. Node 24 LTS is recommended, because the Forge CLI warns on Node 26.

```sh
npm ci
npm run demo   # builds both bundles and opens a server at http://localhost:4173
```

Open [the workbench](http://localhost:4173) and click **Load sample launch**. Press **+1 frame** to see camera frame 252 put the sponsor bumper on hold at output 24. Open **Repair plan** and preview the change. The preview is reversible. **Verify & approve** checks the replacement files.

Your saved projects stay in this browser. Use the CutRecall logo to return to the project library or use the project selector to switch. **Reload sample** restores the original scenario as a simulation. Saving a revision requires confirmation. Local Jira, Teamwork Graph and Rovo integrations remain disconnected.

To test the teaser without Jira, start on the original rule. In **Jira & Teamwork Graph**, use **Link manually (fallback)** for the pending teaser. Select the teaser, open **Verify & approve**, and load `teaser-v2.otio`. The old movie fails verification. Attach `teaser-v2.mp4`, check all 84 frames, and approve the picture. The launch film and short keep their own holds.

[Implementation and verification record](docs/IMPLEMENTATION.md) covers the feature checklist, known limitations and commands.

PowerShell users with script execution disabled can use `npm.cmd` for each command. See the [judge walkthrough](docs/JUDGE.md) for a full demo.

### Portable demo

After the build, run `python tools/package-demo.py`. Extract `dist/CutRecall-local.zip` and run `python start.py` with Python 3.10 or later. The launcher serves only the built workbench on [127.0.0.1:4187](http://127.0.0.1:4187). It needs no npm packages or Atlassian account.

## Install in Jira

For the existing CutRecall development site, use the [Forge launcher](tools/forge-dev/README.md). It fetches the tested app revision in a temporary directory. Run `node tools/forge-dev/deploy.mjs --preflight` to check the build without signing in or deploying.

The [installation and test guide](docs/LIVE_HANDOFF.md) covers a new installation, an upgrade, admin permissions for the graph, Rovo and the optional workflow validator. This app is already registered. Contributors deploying an independent copy need their own Forge app ID.

Open **Apps → CutRecall**. The issue panel appears in a work item's ••• menu as **CutRecall**. The Rovo agent **CutRecall coordinator** appears in Rovo chat when Rovo is enabled on the site.

### Scopes

| Scope | Why |
|---|---|
| `storage:app` | Campaign revisions, idempotency ledger, audit chain, graph snapshots (Forge KVS) |
| `read:jira-work` | Read work items, projects, create metadata, search for earlier writes |
| `write:jira-work` | Create the confirmed recall, repair, export and review work items and their links |
| `read:jira-user` | Resolve assignable users for proposed owners |
| `read:graph:issue:jira` | Teamwork Graph curated query `jiraWorkItemHierarchy` for work items linked to the campaign |
| `read:graph:issue-status:jira` | Read status and status category for visible Jira work items |
| `write:app-data:jira` | Update the app-owned Release clearance field |

Jira work item reads, confirmed work creation and Teamwork Graph queries run as the signed-in user. The app discovers and writes its own custom field as the app.

## What is in the box

| Path | Contents |
|---|---|
| `packages/engine` | Pure TypeScript analysis: rational time, OTIO import, exposure tracing, policy, verification, lineage, solver, repair sandbox, evidence. No Forge, DOM or Node APIs. |
| `backend` | Forge resolvers, KVS storage with optimistic concurrency, idempotent Jira writes, Teamwork Graph reconciliation, Rovo actions |
| `static/workbench` | React Custom UI for the global page and issue panel, plus labeled sample bundles and JPEG viewing proxies |
| `tools` | Sample builder, local media helper (FFmpeg), benchmark, offline verifier, fingerprint evaluation, independent project generators (Python + official OTIO) |
| `kit` | The supplied agent kit, unchanged. `kit/fixtures/expected.json` is read only by tests and `verify:offline`, never by the app. |
| `fixtures` | Independently authored second project (Harbour Lights) and the teaser, with real lossless renders |
| `tests`, `e2e` | Contract tests with fakes, independent oracle, Playwright browser tests |

## Commands

Install the test browser once with `npx playwright install chromium`. Local verification needs no Atlassian credentials.

```sh
npm run verify:local       # type check, unit and integration tests, offline verification, build, manifest and Chromium
npm run check              # strict TypeScript (engine, backend, tools, UI)
npm run test               # engine + integration tests (vitest, fast-check)
npm run verify:offline     # recompute reference outcomes and compare with independent answers (Node only)
npm run test:e2e           # Playwright, real Chromium, local preview
npm run benchmark          # writes docs/measurements/benchmark.json
npm run validate:manifest  # manifest against the @forge/manifest JSON schema (offline)
npm run verify:media       # re-decode sample media with FFmpeg and compare frame hashes (optional)
npm run verify:kit         # the kit's own Python checker
npm run verify:otio-export # check 13 exported files with Python and OpenTimelineIO
npx forge lint             # needs forge login
```

## Supported media semantics

- Zero-based integer frames, half-open intervals internally; inclusive labels in the UI.
- Rates are exact rationals (23.976 is 24000/1001). Unknown fractional rates are rejected.
- OTIO Timeline, Stack, Track, Clip (1 and 2), Gap, Transition, ExternalReference, MissingReference, GeneratorReference. Nested stacks, track trims, non-zero source origins, disabled items.
- Time effects: forward, reverse 1×, freeze, constant positive retime (`floor(s0 + i·r)`). Any other time effect makes the clip **uncertain**, which forces review.
- Transitions: blended frames are flagged uncertain. Lower video layers under another clip are flagged **occluded**. Neither is ever reported clean.
- Identity: explicit metadata, SHA-256 match against registered assets or render manifests, or a user-confirmed mapping. Filenames are never an identity. Unresolved media produces **Review required**.
- Re-imported renders follow `cutrecall.provenance/1` manifests through any number of generations.

## Limitations

- Pixel-level verification needs a locally generated media report (FFmpeg on the operator's machine). Inside Forge, a render is verified by hash binding to its manifest, labeled as such.
- Perceptual search found the tested centered crops but missed a vertical cut shifted 20% off center. Treat matches as leads and require evidence for clearance.
- The live Jira, Teamwork Graph and Rovo paths are implemented against current documentation and contract-tested with fakes, but have not run on a real site yet.
- Confluence policy evidence is not implemented. Policies are structured records with a source reference.
- The optional Jira validator blocks configured transitions for mapped deliveries. CutRecall never publishes, deletes, mutes or takes down content.

## Docs

[Judge walkthrough](docs/JUDGE.md) · [Architecture](docs/ARCHITECTURE.md) · [Evidence](docs/EVIDENCE.md) · [Demo script](docs/DEMO.md) · [Devpost draft](docs/DEVPOST.md) · [Master build prompt rev 2](docs/MASTER_BUILD_PROMPT.md)
