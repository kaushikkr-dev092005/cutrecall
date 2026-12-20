# CutRecall build status

20 December 2026 · `feature/graph-rovo-handoff`

**Local checks passed. Live Atlassian verification is pending.** The starting code matches candidate `71afed2` at tree `8b2e2b94f1249a6a9e0fd4737b116175cfb5d673`. The GitHub merge recreates that tree from `7be3a32` and `4267c8d`. The next commit adds the reviewed save, scoped operations and verified teaser replacement.

## What changed

- Confirming a Graph preview reads Jira and Graph again. An obsolete or partial comparison leaves the saved revision and clearance field untouched. The saved event records the final read time.
- Campaign IDs and revisions travel with incident, draft, Rovo and evidence requests. Users review a mapping before changing it. Uncertain Jira creates wait for reconciliation when the token is still missing.
- An 84-frame replacement for the same teaser uses the clean alternate. Older saved samples can import its manifest and media report while keeping their existing links.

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

See the [feature checklist, failures and reproduction steps](docs/IMPLEMENTATION.md) and the [installed-site walkthrough](docs/LIVE_HANDOFF.md). The 18 December development installation predates these changes. The new build still needs Forge lint, deployment, installation, a populated Graph read, Rovo replies, workflow and field checks, and a separate-site install. There is no live deployment or impact claim for this revision.
