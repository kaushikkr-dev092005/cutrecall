# Judge walkthrough

About 8 minutes. Everything below works with sample data only. No external accounts, API keys, uploads or paid services. Loading a sample writes nothing to Jira.

## 0. Install (site admin required)

Use the installation link from the submission. Approve the scopes listed in the README. Then open **Apps → CutRecall**.

If you only want to try the analysis, the same UI runs as a local preview: `npm ci && npm run build && npm run preview --workspace @cutrecall/workbench`. Atlassian integrations then show as disconnected.

## 1. The one-frame decision

1. Click **Load sample launch**. Expected within a few seconds:
   - Launch film: **Hold**, 12 frames at output 204–215.
   - Vertical short: **Hold**, output 60–71.
   - Sponsor bumper: **Ready under checked rules**. It uses source 252–299, adjacent to the restriction 240–251.
   - Behind the scenes: **Ready under checked rules**. It uses 240–251 at output 108–119, but publishes at 18:15 IST, after the 18:00 lift.
2. Click **+1 frame**. The restriction becomes 240–252. The bumper turns into a **Hold** at output 24. The inspector shows camera frame 252 and bumper output frame 24 side by side, both marked restricted. The path reads camera → bumper timeline → delivery → Jira.
3. Click **+1 frame** again: 2 frames at output 24–25. It recomputes; it does not toggle. Click **−1 frame** to return to 240–252.

## 2. The cheapest fix

Open **Repair plan**. At 240–252 the minimum edit cost is **4, proven optimal**: one shared-block substitution for the launch film and short (cost 3) plus a one-frame bumper slip (cost 1). It needs 3 fresh exports. The runner-up (individual substitutions, 5) is explained. **Edit versus delay** shows that the launch film has a fixed time and cannot be delayed. **Preview after repair** shows the board with zero holds and labels it "not applied". Lock the Vertical short and the plan becomes infeasible, with the reason.

## 3. The stale export trap

1. Select the Launch film. Open **Verify & approve**. Choose `launch-v2.otio` under Timeline.
2. The render still attached is `launch-v1.mp4`. Expected: **Stale export**. The decoded pixels of that file still show cam07 frames 240–252 at output 204–216. **Approve picture** is refused.
3. Choose `launch-v2.mp4` under Render. Expected: **Exact decoded match**, then **Awaiting approval**. Approve. The launch film becomes clear.
4. **Evidence** shows the same story and marks the report incomplete while other holds remain.

## 4. Atlassian changes the decision

On a Jira site:

0. Click **Reload sample** to return to the opening state (240–251).
1. Create a test project with three work items: a campaign item (for example LIV-1), a teaser item (LIV-5), and an unrelated control item (LIV-9).
2. In **Jira & Teamwork Graph**, run **Run live check**. Each line says verified or failed, with the reason.
3. Map LIV-5 to **Teaser (not yet in campaign)** and save the mapping.
4. In Jira, link LIV-5 to LIV-1 ("relates to"). Back in CutRecall, enter LIV-1 and click **Read linked work**. This runs the Teamwork Graph curated query `jiraWorkItemHierarchy` as you. The teaser joins the analysis as a Hold at output 40–51, its editor Ravi Iyer becomes the next owner, and the minimum repair cost rises from 3 to 5.
5. Remove the link in Jira and read again. The teaser stays, marked **Review required: link removed; reconcile**. It is never cleared silently.
6. **Create Jira work**: run **Server dry run**, choose your test project and issue type, and confirm. Click again to see every item reported as **skipped**: no duplicates. Open a created work item and its **CutRecall** issue panel.

In the local preview, step 4 has a labeled manual fallback (**Link manually**). It is not a Teamwork Graph result.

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
- **Release gate (site admin).** Link a delivery's work item (Teamwork Graph or a mapping). Edit the space's workflow in the **new workflow editor**: the gate is a function validator, and Jira only lets you add those there (team-managed spaces always use it; company-managed projects must switch to it). Add the rule **CutRecall release gate** under *Validate details* on the transition into Done or Published, and add the **Release clearance** field to the work type. Try to move the held launch film's item to Done: Jira refuses with the exact frames and the lift time. Search with JQL `"Release clearance" = Hold`.

## Troubleshooting

| Symptom | Cause |
|---|---|
| Teamwork Graph returns nothing | Missing `read:graph:issue:jira` grant or no permission on the linked items. Empty means "empty or not permitted". |
| "Campaign changed" on save or create | Someone saved a newer revision. Reload, review, retry. |
| Create work refuses an issue type | The type requires fields CutRecall does not fill. Choose a plain Task type. |
| Rovo agent missing | Rovo must be enabled on the site. The analysis does not depend on it. |
| "CutRecall release gate" not offered as a rule | Function validators appear only in the new workflow editor; switch a company-managed project's workflow to it. If it is still missing, upgrade the installation (`forge install --upgrade`) so version 3 with the validator is installed, then reopen the editor. |
| Release clearance stays empty | The field is written when a campaign is saved or on **Update Release clearance in Jira**, and only for work items linked to a delivery. Add the field to the work type to see it. |
| Every transition is refused with "could not check" | The gate fails closed when it cannot read the saved campaign. Open CutRecall, reload, save once, and retry. |
