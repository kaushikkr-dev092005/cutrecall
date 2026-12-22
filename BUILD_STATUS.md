# CutRecall build status

22 December 2026 · `feature/production-hardening`. Earlier records: 20 December on `feature/graph-rovo-handoff`, 21 December on this branch

**Local checks passed. Live verification is partial.** Production runs commit `34ebc77` (version 2.2.0), which is part of this branch and includes the graph and Rovo recheck fixes. The other hardening changes on this branch are not deployed. The starting code matches candidate `71afed2` at tree `8b2e2b94f1249a6a9e0fd4737b116175cfb5d673`. The GitHub merge recreates that tree from `7be3a32` and `4267c8d`. The next commit adds the reviewed save, scoped operations and verified teaser replacement.

## What changed

- Confirming a Graph preview reads Jira and Graph again. An obsolete or partial comparison leaves the saved revision and clearance field untouched. The saved event records the final read time.
- Campaign IDs and revisions travel with incident, draft, Rovo and evidence requests. Users review a mapping before changing it. Uncertain Jira creates wait for reconciliation when the token is still missing.
- An 84-frame replacement for the same teaser uses the clean alternate. Older saved samples can import its manifest and media report while keeping their existing links.

## Live status

- Seen on live sites on 22 December, on `09d79c7`: a linked-work read, a sub-task, and a reopened item whose footage stayed on Hold. Details and limits are in [the evidence](docs/EVIDENCE.md#live-observations-22-december-2026).
- Rovo first misreported what had changed since the previous check. After the fix (`ba01f95`, `34ebc77`) it reported one Jira status change correctly on production. That is one case; the others are tested against simulated data only.
- Not seen: Jira work creation, a refused transition, the Release clearance field, larger graphs, refused access, and an install from the sharing link. The link opened the app page for a signed-in user; nothing was installed from it.

## Verification

| Check | Result |
|---|---|
| TypeScript, production builds, offline manifest | Passed. Six actions, one agent, one validator and one custom field |
| Engine | 111 passed |
| Integration with simulated Atlassian transport | 87 passed |
| Playwright, including mobile and a simulated Forge bridge | 28 passed |
| Offline reference checks | 19 passed |
| FFmpeg | 23 files, 4,538 decoded frames matched, none skipped |
| OpenTimelineIO 0.18.1 | 13 exports read, including the repaired teaser |
| Independent kit | 7 timelines, 8 cases, 24 boundaries, 960 decoded-frame comparisons passed |

Latest run, 22 December 2026, on this branch (macOS, Node 24.24.0, npm 11.21.3): type check, build and manifest validation passed; engine 303 passed, integration 221 passed, launcher 8 passed, offline 19 passed, 54 browser tests passed; `verify:media` matched 23 files and 4,538 decoded frames; the kit checker passed 960 decoded-frame comparisons. `npm ci` itself was last run on 21 December, with npm 12 and npm 11. The OpenTimelineIO reader was not run on that machine, because the Python package is not installed there. [CI for pull request 1](https://github.com/kaushikkr-dev092005/cutrecall/actions/runs/51033910878) passed every step at `d4c788e` on Node 24, including `npm ci` and the reader, which opened 13 exports. What changed since the table above, with the failing case behind each change, is in [the implementation status](docs/IMPLEMENTATION.md).

The samples are synthetic and no editor study has been run. This repository makes no time-saving claim.

See the [feature status table, known limitations and reproduction steps](docs/IMPLEMENTATION.md) and the [installed-site walkthrough](docs/LIVE_HANDOFF.md). There is no live deployment or impact claim for this branch as a whole.
