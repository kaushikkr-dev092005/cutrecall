# Demo script (target 3:40, hard cap 5:00)

**Recommended for this branch** — [Record the two-minute Jira and Rovo test](LIVE_HANDOFF.md). The longer walkthrough below covers additional features. Reading linked work has run on live sites. The Rovo recheck has answered correctly once on production, for a single status change, and needs a build that contains `34ebc77`. The Jira work creation segment has not been run on a site. Record a live segment only if it behaves as written, and omit it otherwise.

For a local recording, run `npm run demo` and open [the workbench](http://localhost:4173). Start in the project library. Use the manual link fallback for the teaser, label it as local and omit the Jira writes and Rovo segments. Use the live script below only after checking the installed build. Keep the one-frame interaction and the stale-file rejection uncut. Show sample media as sample media and say the data is synthetic. Do not state or imply time saved: no editor study has been run. Do not show tokens, real project names or private messages.

| Time | Shot | Say |
|---|---|---|
| 0:00–0:18 | Jira board with four "Ready" work items. Open Apps → CutRecall → **Load sample launch**. | "The team cleared four videos. Then the embargo changed by one frame. Which one just lost clearance?" |
| 0:18–0:49 | Decision board. Point at the two Holds, the adjacent bumper, and Behind the scenes after 18:00. Hover the ruler. | "Camera 07 frames 240 to 251 are embargoed until six. Launch film and short show them. The bumper starts at 252. Behind the scenes uses them but publishes after the lift." |
| 0:49–1:12 | Click **+1 frame**. Bumper turns red. Inspector: camera 252 next to bumper output 24. Pause. | "One more frame. Camera frame 252 is output frame 24 of the sponsor bumper, five minutes before the lift." |
| 1:12–1:46 | Click **Return to saved** to restore 240–251. Open **Jira & Teamwork Graph**. Link the teaser to the campaign in Jira, then **Read linked work**. Show the mapped teaser in the comparison, the original plan missing output 40–51 and the cost rising from 3 to 5. Ask Rovo to recheck before saving. | "The teaser was never in our spreadsheet. Teamwork Graph shows it's linked to the campaign, so it joins the analysis, with its editor." |
| 1:46–2:15 | Return to the saved four-delivery project. Click **+1 frame**, then **Repair plan**. Show shared edit plus one-frame slip, proven optimal, 3 exports and the runner-up. **Preview after repair**. Exit preview, save the reviewed revision, choose the project and issue type, run the server dry run, confirm, open a created work item and its CutRecall panel. Click again: all skipped. | "One shared edit fixes two cuts, a one-frame slip fixes the bumper. This is a preview, not an edit. Confirm, and the work is in Jira. Clicking again creates nothing new." |
| 2:15–2:51 | **Verify & approve**: load `launch-v2.otio` with the old movie. **Stale export**, decoded pixels still show 240–252. Approve is refused. Attach `launch-v2.mp4`: exact decoded match, approve. | "Here's the trap: a corrected timeline with last night's export. CutRecall decoded the file and the restricted frames are still in it." |
| 2:51–3:17 | Switch to **Harbour Lights**. **Generational Recall**: five derived campaigns still hold the withdrawn frames, regional keeps its approval. If verified on the site, ask Rovo "Which deliveries still contain the withdrawn frames?" and show its cited answer. | "This frame was removed from the documentary. It still exists in five exports cut from the old render. CutRecall found every documented occurrence." |
| 3:17–3:40 | **Evidence**: download the report. Show the baseline table (on Harbour Lights: 0 false holds against 2 for both baselines; on the racing set the source-plus-time baseline also has 0) and one limitation (an off-center vertical crop can defeat perceptual search). | "One frame changed. Now the team knows exactly what to fix." |

## Capture list

1. Board before and after +1 frame (same zoom).
2. Inspector with both frame numbers readable.
3. Jira link added in the native Jira UI, then the graph result in CutRecall.
4. Dry-run table, confirm, created work item with its CutRecall issue panel, second run "skipped".
5. Stale export banner with decoded frames, refused approval, then exact decoded match.
6. Generational Recall lineage tree.
7. Rovo answer with its source, only if the live agent works. Otherwise omit; do not mock it.
8. Evidence report header showing "Sample data" and any "Incomplete" label.

Music, footage and branding must be original or permitted.
