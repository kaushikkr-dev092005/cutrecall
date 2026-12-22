# A finished Jira item can still contain embargoed footage

A producer is about to release a racing campaign. An editor has already closed the teaser in Jira. The producer needs to know whether the repair agreed for the launch film covers the teaser too.

**The decisive test** is to reopen the teaser in Jira and ask Rovo to check the same reference again. The completed-item warning should disappear while the same 12 frames remain on hold. Only a fresh read can explain both results.

This guide gives expected results on synthetic footage. They are expectations, not a record. Reading linked work, reopening the item and one Rovo recheck were run on 22 December 2026; [the observations](EVIDENCE.md#live-observations-22-december-2026) say what matched. The workflow and approval steps have not been run on a site. Rovo's summary of what changed needs a build that contains `34ebc77`, which production has. It has been right in one live case, a single status change. Record the actual Jira and Rovo results on the installed build, and report a step you could not reproduce as failed. See [build status](../BUILD_STATUS.md) and [implementation status](IMPLEMENTATION.md) for the current evidence.

## Prepare a test site

1. Use a separate Jira Cloud test project with issue linking and Rovo enabled. Have an organization admin approve the Teamwork Graph scopes. Keep real footage and internal issue content out of the demo. The developer installing this app needs access to its registered Forge app.
2. Use Node 24 in the repository root. The app already has an ID. Keep it when upgrading the owner's installation. Replace `YOUR-SITE` below with the test site. Authenticate in a private terminal.

   ```sh
   npm ci
   npm run build
   npx forge login
   npx forge lint
   npx forge deploy -e development
   npx forge install --upgrade -e development --site YOUR-SITE.atlassian.net --product jira
   npx forge install list
   ```

   On a new installation omit `--upgrade`. Review both `read:graph:issue:jira` and `read:graph:issue-status:jira`. The app uses `write:app-data:jira` for its own **Release clearance** field.
3. Create a campaign task, a teaser task and an unrelated task. This example uses **LIV-1**, **LIV-5** and **LIV-9**. Substitute the keys from your site. Keep the teaser unlinked initially and put it in a status in Jira's **Done** category.
4. In **Apps → CutRecall**, load the sample launch and use its original saved state. Confirm four deliveries, Camera 07 frames 240–251 and planning mode. If needed, **Reload sample → Save changes… → Confirm save** in the test project. Use a fresh campaign or reuse its existing mapping. Each delivery maps to one work item.
5. In **Jira & Teamwork Graph**, run **Run live check**. An echo confirms connectivity only. Under **Map a work item to a delivery**, map LIV-5 to **Teaser (not yet in campaign)** and click **Review mapping**. Check the previous and proposed delivery, then choose **Confirm mapping**. This identifies the cut represented by the Jira issue. Membership comes from the Jira relationship.
6. For the optional release test, use the new workflow editor on a test workflow. Under **Validate details**, add **CutRecall release gate** on the transition into **Published**. Keep **Done** separate. Make the transition accessible from the test statuses. Add **Release clearance** to the relevant work type and publish the workflow changes. The graph and Rovo test can run without this configuration.

## Record the result in about two minutes

| Time | What to show | What would convince a reviewer |
|---|---|---|
| 0–15 s | Open the Done teaser in Jira. Ask whether the current release plan misses any frames. | Show a concrete decision a post-production supervisor owns. |
| 15–35 s | In CutRecall enter LIV-1 and choose **Read linked work**. In Jira link LIV-5 to LIV-1 with *relates to*. Read linked work again. | The new relationship changes the repair. Show the Jira key, query, revision and read time. Allow time for indexing. |
| 35–55 s | Point to **Original plan misses** and the status next to the teaser. | The engine actually applies the old edits in a sandbox. Twelve frames survive in the teaser. |
| 55–80 s | Open **Question for Rovo**, then **Ask Rovo to recheck**. Send the prompt if needed. | The question carries a short reference with no answer. Show the coordinator's fresh result and match it to the inspector. |
| 80–105 s | Move LIV-5 from Done to In Progress in Jira. Keep the workbench unchanged. Ask the coordinator to run **Check handoff** again with the same reference. | The completed-item count falls from one to zero. The footage still violates the rule. If the index lags, wait and recheck. |
| 105–130 s | Read linked work again, then **Preview on board → Inspect affected frames**. Review and confirm the save. Try moving the teaser to Published if the gate is configured. | The inspector opens at output 40. Jira should refuse the transition with the restricted interval and lift time. A separate unmapped control should pass this validator. |
| 130–155 s | Stay on the same teaser. In **Verify & approve** load `teaser-v2.otio` while retaining `teaser-v1.mp4`. Try approval, then attach `teaser-v2.mp4`. | The old export fails. The replacement matches all 84 decoded frames and needs picture approval. Save this revision and check Published is still refused. |
| 155–180 s | Review the replacement, choose **Approve picture**, confirm the save and retry the configured transition. | Only this mapped teaser should pass. Check that launch and short remain held. Record the real Jira result. |

### Expected evidence

| Measurement | Saved campaign | With linked teaser |
|---|---:|---:|
| Deliveries | 4 | 5 |
| Holds | 2 | 3 |
| Relative edit effort | 3 | 5 |
| Fresh exports in the plan | 2 | 3 |

Camera 07 frames **240–251** appear at teaser output **40–51**, inclusive. The teaser is scheduled for **17:40 IST** before the **18:00 IST** lift. Ravi Iyer is the sample's assigned editor. The work item status comes from Teamwork Graph. The campaign supplies the owner, media and policy. Effort uses the sample's relative weights and fixed launch times. No time or cost savings have been measured.

The action runs a fresh permission-filtered read of linked and child items. A handoff reference belongs to the checking user and site, expires after 15 minutes and is superseded by a new workbench read. A different saved revision requires a new check. Both preview and final confirmation recheck the decision. Before confirming, remove a link or reopen the issue in Jira. After indexing, the save should fail and the revision should stay unchanged. Keep a copy of any unsaved edits and return to the saved cut. Repeat **Read linked work → Preview on board**. On success, record the final graph read time. Jira can change again after the read. Later editorial changes remain in the working copy for separate review. Saving and publishing are separate decisions. The gate evaluates saved CutRecall data on a configured Jira transition. It cannot stop an upload to an external video service.

## Challenge the result

- For saved-only Rovo tools and drafts, supply the exact campaign ID and revision shown under **Jira & Teamwork Graph**. The live **Check handoff** action still needs only the reference.
- Link only the unmapped control. It must go to triage. The control should add zero footage holds.
- After saving the teaser, unlink it in Jira and reread. An absent key can reflect lost access. The saved delivery stays in scope for reconciliation. Restoring a link alone cannot approve a picture.
- A partial graph, including pagination beyond four pages of 25, must disable the preview. An empty result cannot establish clearance. The UI and Rovo should disclose limited evidence.
- Try a different viewer or a replaced reference. Expect a request for a new check. For a disabled Rovo site use the comparison directly and report Rovo as unverified.
- For an extra proof of repair, use the launch film. Pair `launch-v2.otio` with `launch-v1.mp4` to demonstrate stale-export rejection, then attach `launch-v2.mp4` and review the verified file. Other deliveries keep their own holds.

**Download comparison** saves the workbench evidence as JSON. It contains issue keys and sample production details. Keep it private until reviewed. It excludes the agent response. Capture the actual Rovo interaction separately. A local manual link, a successful echo or an opened chat window cannot establish that this test passed.

## Submission check

Use [Forge sharing](https://developer.atlassian.com/platform/forge/distribute-your-apps/#start-sharing-your-app) after the authorized owner validates the development build and deploys the tested revision to production. In the developer console enable distribution for Jira, copy the installation link and verify another organization can install it. Include the setup steps and separate optional validator configuration. Check the [Codegeist rules](https://codegeist2026.devpost.com/rules) and show a public YouTube demo under five minutes. Claim only the integrations reproduced on the installed build.

## Platform references

[Teamwork Graph queries](https://developer.atlassian.com/platform/teamwork-graph/curated-queries/) · [Graph scopes](https://developer.atlassian.com/platform/teamwork-graph/scopes/) · [Graph installation requirements](https://developer.atlassian.com/platform/teamwork-graph/limitations-and-considerations/) · [Rovo bridge](https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/rovo/) · [Jira validators](https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-workflow-validator/)
