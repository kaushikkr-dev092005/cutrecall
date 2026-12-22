# Judge walkthrough

## Start locally

Run `npm ci` once, then `npm run demo`. Open [CutRecall](http://localhost:4173). The local walkthrough needs no login and makes no Jira writes. Allow about five minutes. The optional live Atlassian checks in section 4 require a separately installed build, and only the linked-work read and one Rovo recheck have [been observed on a live site](EVIDENCE.md#live-observations-22-december-2026).

All media, people and policies in the samples are synthetic. The results below show the mechanism on small labeled projects. No independent editor study has been run, so this walkthrough makes no claim about time saved or accuracy on real productions.

To restart from an existing project, use **Reload sample**. Switching projects restores the last saved revision. If you have unsaved changes, confirm whether to discard them.

## 1. The one-frame decision

1. Click **Load sample launch**. Expected within a few seconds:
   - Launch film: **Hold**, 12 frames at output 204–215.
   - Vertical short: **Hold**, output 60–71.
   - Sponsor bumper: **Ready under checked rules**. It uses source 252–299, adjacent to the restriction 240–251.
   - Behind the scenes: **Ready under checked rules**. It uses 240–251 at output 108–119, but publishes at 18:15 IST, after the 18:00 lift.
2. Click **+1 frame**. The restriction becomes 240–252. The bumper turns into a **Hold** at output 24. The inspector shows camera frame 252 and bumper output frame 24 side by side, both marked restricted. The frame path follows the camera through the bumper edit to its delivery. An unmapped delivery shows **No Jira work linked**. Step with the arrow keys to compare the neighboring frame.
3. Click **+1 frame** again: 2 frames at output 24–25. It recomputes; it does not toggle. Click **−1 frame** to return to 240–252.

## 2. The cheapest fix

Open **Repair plan**. At 240–252 the minimum edit cost is **4, proven optimal**: one shared-block substitution for the launch film and short (cost 3) plus a one-frame bumper slip (cost 1). It needs 3 fresh exports. The runner-up (individual substitutions, 5) is explained. **Edit versus delay** shows that the launch film has a fixed time and cannot be delayed. **Preview after repair** shows the board with zero holds and labels it "not applied". Lock the Vertical short and the plan becomes infeasible, with the reason.

## 3. The stale export trap

1. Select the Launch film. Open **Verify & approve**. Choose `launch-v2.otio` under Timeline.
2. The render still attached is `launch-v1.mp4`. Expected: **Stale export**. The decoded pixels of that file still show cam07 frames 240–252 at output 204–216. **Approve picture** is refused.
3. Choose `launch-v2.mp4` under Render. Expected: **Exact decoded match**, then **Awaiting approval**. Approve. The launch film becomes clear.
4. **Evidence** shows the same story and marks the report incomplete while other holds remain. The exported JSON and Markdown distinguish unsaved simulations from saved revisions.
5. Repeat with `short-v2.otio` and `short-v2.mp4`, then `bumper-v2.otio` and `bumper-v2.mp4`. Approve each verified replacement. Expect **4 ready** and **0 on hold**. Use **Save changes…** and **Confirm save**. Reload the page to verify that all four decisions persist. The offline report still lists disconnected integrations.

## 4. Can a completed Jira task still be blocked?

Follow the [live Jira and Rovo test](LIVE_HANDOFF.md) for admin setup, a new link, a second read after a status change, the review step and a release attempt.

For the offline version, start with the original four deliveries. Open **Jira & Teamwork Graph**, enter `LIV-5` under **Map a work item to a delivery**, choose the teaser and click **Link manually (fallback)**. The manual simulation replays the old plan. It misses teaser output 40–51 and the proposed effort rises from 3 to 5. The local preview has no connection to Jira or Rovo.

On the installed build, use **Create Jira work** separately if desired. Choose a test project and issue type. Run **Server dry run** and review the proposed work before confirming. Retrying the same confirmed work should skip duplicates. Open the CutRecall issue panel on a created work item.

## 5. Generational Recall

Switch to **Harbour Lights documentary**. This is an independent project: 23.976 fps, nested sequences, a dissolve, reverse, half-speed and freeze effects, with real renders made by a separate Python renderer using the official OTIO library.

A bystander in Cam A frames 300–323 withdrew consent. The documentary was re-cut (doc-v2, clear). But the trailer, short and reel were cut from the old documentary render, and the Instagram ad and sponsor campaign were cut from the trailer. Expected: **5 holds**. The regional campaign trims the frames away and keeps its approval. Open **Generational Recall** for the lineage tree and the per-generation frame path, for example Instagram ad output 8 → trailer output 8 → doc-v1 output 108 → Cam A frame 300.

## 6. Your own challenge

In **Judge challenge**:

- Change any publication time. DST gaps and overlaps are refused or require choosing an offset.
- Use **Adjacent-range control**, **Stale-export trap**, **No-overlap case**, or **BTS at 12:29:59 UTC** (BTS becomes a Hold at 108–119 that the shared repair cannot fix).
- Import any OpenTimelineIO file. Unknown media shows **Review required** until you map it to an asset. Then its exposure is computed like any other cut.

**Return to saved** discards every simulation. Nothing in the challenge tab writes to Jira.

## 7. Enforce it in Jira, and recall from what legal actually sends

Reload the race-car sample first.

- **Safety margin.** Before touching anything, the Sponsor bumper card reads **0 frames of margin (next: source 252)**. That is why +1 frame holds it.
- **Recall from a still.** Click **Recall from a still…** and paste any screenshot (Ctrl+V) or click **Screenshot from legal**. It is hashed in the browser and matched to Camera 07 frames 240–249; **Grab from a vertical short** matches through a 9:16 crop region. **Trace this restriction** shows every affected delivery and descendant. A match is a lead to confirm, not proof.
- **Embargo intake.** In **Release gate & intake**, type `hold Cam 07 frames 240-252 until 6 pm IST` and click **Draft restriction**. The review lists the assumptions (inclusive end, no date given) and what changes (the bumper becomes a Hold at output 24). Confirm, then **Save changes…**. On a Jira site, put the same sentence in a work item comment and ask the Rovo agent to "draft a restriction from the latest comment on KAN-4"; the draft waits in the same list.
- **Already published.** Set **As of** to 20 Dec 17:50 (Asia/Kolkata). The launch film and vertical short are live inside the embargo: **Published: takedown required**. Clear it with **Planning mode**.
- **Corrected timeline.** After +1 frame, **Repair plan → Corrected timelines → Sponsor bumper (.otio)** downloads the repaired cut as OpenTimelineIO.
- **Release gate.** Use the [test workflow](LIVE_HANDOFF.md) and the transition into Published. Check the field with JQL `"Release clearance" = Hold`.

## Troubleshooting

| Symptom | Cause |
|---|---|
| Teamwork Graph returns nothing | Check both graph grants and visibility of the linked items. Empty means "empty or not permitted". |
| "Campaign changed" on save or create | Someone saved a newer revision. Reload, review, retry. |
| Create work refuses an issue type | The type requires fields CutRecall does not fill. Choose a plain Task type. |
| Rovo agent missing, or "Rovo is disabled on this site" | Rovo must be enabled on the site. Atlassian does not enable it for an organization registered with a generic email domain such as gmail.com ([Atlassian's note](https://support.atlassian.com/rovo/docs/rovo-usage-limits/)). The analysis does not depend on it. |
