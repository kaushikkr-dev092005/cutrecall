# CutRecall

CutRecall is an Atlassian Forge app for Jira that answers four questions when a footage restriction changes close to release:

1. Which exact output frames of which deliveries show the restricted source frames, under the policy that applies at each delivery's publication time?
2. What is the cheapest coordinated fix across shared edits and derived exports?
3. Which approvals does that change invalidate, including in exports that were cut from other exports?
4. Does the file being shipped actually contain the fix?

Category: **Apps for Specialized Industries** (film, sports broadcasting, post-production). Codegeist 2026.

> **Can a Done ticket still have a hold?** [Try the Jira and Rovo walkthrough](docs/LIVE_HANDOFF.md). In the racing sample the original fix misses all 12 embargoed frames in the newly linked teaser. The comparison shows the old and revised plans side by side. A linked-work read and a Rovo recheck ran on live Jira sites on 22 December 2026 with synthetic items. [What was and was not observed](docs/EVIDENCE.md#live-observations-22-december-2026) is listed by build, and [the status table](docs/IMPLEMENTATION.md) says which items are verified and which are not. All sample data is synthetic and no editor study has been run, so there is no claim about time saved.

## Quick start (local preview, no Atlassian account)

`package.json` allows Node 22.18 or later. What has actually been run: this revision on Node 26.3.0 with npm 12.2.0 (macOS), `npm ci` also with npm 11, and an earlier build on Node 26.14.0 with npm 11.21.3 (Windows). CI uses Node 24. The Forge CLI warns about Node 26 below 26.12.1. Node 22 has not been run. The npm scripts that need Python (`verify:kit`, `verify:otio-export`) start it through `tools/run-python.mts`, which tries `$CUTRECALL_PYTHON`, then `python3`, then `python`, so a machine with only `python3` works.

```sh
npm ci
npm run demo   # builds both bundles and serves http://localhost:4173 (set CUTRECALL_PORT to change the port)
```

Open [the workbench](http://localhost:4173) and click **Load sample launch**. Press **+1 frame** to see camera frame 252 put the sponsor bumper on hold at output 24. Open **Repair plan** and preview the change. The preview is reversible. **Verify & approve** checks the replacement files.

Your saved projects stay in this browser. Use the CutRecall logo to return to the project library or use the project selector to switch. **Reload sample** restores the original scenario as a simulation. Saving a revision requires confirmation. Local Jira, Teamwork Graph and Rovo integrations remain disconnected.

To test the teaser without Jira, start on the original rule. In **Jira & Teamwork Graph**, use **Link manually (fallback)** for the pending teaser. Select the teaser, open **Verify & approve**, and load `teaser-v2.otio`. The old movie fails verification. Attach `teaser-v2.mp4`, check all 84 frames, and approve the picture. The launch film and short keep their own holds.

[Implementation status](docs/IMPLEMENTATION.md) lists every feature with its status, evidence, known limitations and commands.

PowerShell users with script execution disabled can use `npm.cmd` for each command. See the [judge walkthrough](docs/JUDGE.md) for a full demo.

### Portable demo

After the build, run `python3 tools/package-demo.py` (`python` on Windows). Extract `dist/CutRecall-local.zip` and run `python3 start.py` with Python 3.10 or later. The launcher serves only the built workbench on [127.0.0.1:4187](http://127.0.0.1:4187). It needs no npm packages or Atlassian account.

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
| `tools` | Sample builder, local media helper (FFmpeg), benchmark, offline verifier, fingerprint evaluation, Python launcher, preview launcher, independent project generators (Python + official OTIO) |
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
npm run test:e2e           # Playwright, real Chromium, local preview (CUTRECALL_PORT sets the port; a stale server is never reused when CI is set)
npm run benchmark          # writes docs/measurements/benchmark.json
npm run validate:manifest  # manifest against the @forge/manifest JSON schema (offline)
npm run verify:media       # re-decode sample media with FFmpeg and compare frame hashes; a missing original fails (needs FFmpeg)
npm run verify:kit         # the kit's own Python checker; add `-- --media` to decode with FFmpeg
npm run verify:otio-export # export 13 timelines and read them with Python and opentimelineio (pip install opentimelineio==0.18.1)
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
- Live coverage is narrow. One page of linked work, a reopened item and one correct Rovo recheck of a status change have been seen on real sites. Work creation, the release gate, the Release clearance field, larger graphs and refused access are contract-tested with fakes only. See [the live observations](docs/EVIDENCE.md#live-observations-22-december-2026).
- The samples are synthetic and no independent editor has labeled a production edit. Nothing here measures time saved or accuracy on real footage.
- Confluence policy evidence is built but switched off: the manifest does not request the Confluence scope, and it has not run on a site. See [the setup note](docs/CONFLUENCE_POLICY.md).
- The optional Jira validator blocks configured transitions for mapped deliveries. CutRecall never publishes, deletes, mutes or takes down content.

## Docs

[Judge walkthrough](docs/JUDGE.md) · [Implementation status](docs/IMPLEMENTATION.md) · [Architecture](docs/ARCHITECTURE.md) · [Evidence](docs/EVIDENCE.md) · [Demo script](docs/DEMO.md) · [Devpost draft](docs/DEVPOST.md) · [Privacy policy](PRIVACY.md) · [Master build prompt rev 2](docs/MASTER_BUILD_PROMPT.md)

## Contributors

- [Kaushik Kumar](https://github.com/kaushikkr-dev092005) (repository owner)
- [Praveen Kumar Pranjal](https://github.com/praveenkumarpranjal)
