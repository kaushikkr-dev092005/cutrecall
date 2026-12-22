# CutRecall privacy policy

Effective 21 December 2026 · Forge app for Jira · Codegeist evaluation

CutRecall helps teams locate restricted frames, review replacements and check release decisions in Jira. For a trial, use a dedicated test project and the supplied synthetic footage. Use only data you have permission to process.

## What CutRecall uses

- **Atlassian identities.** Account IDs, user and assignee display names, and reviewer names entered in the workbench can identify people. CutRecall uses these for access checks, assignments, drafts, approvals and audit records.
- **Jira and Teamwork Graph.** The app reads projects, work item types, links, keys, summaries, statuses, assignees and relevant comments, including author details. It uses these to connect edits to work items, detect changes and explain release decisions. Linked work is queried in the signed-in user's context.
- **Project and evidence data.** Imported project information, timeline metadata, restriction text, source references, excerpts, delivery mappings, media hashes, verification reports and revision history can include names or confidential material. The local file hash control reads the selected video in the browser. It does not upload that video to Forge.
- **Optional Rovo features.** Requests can provide context and references to Atlassian Rovo. Agent actions may return project information or store a draft for review. Rovo availability and processing depend on your Atlassian configuration.

## Where information goes

The Jira app uses Atlassian Forge storage scoped to the installation. Saved projects are shared within the installation, subject to app checks and Jira permissions. Use a dedicated site if your material is sensitive. The browser may keep interface preferences and session selections. The standalone offline demo saves projects in browser storage.

When users take the relevant actions, the app can create and link Jira work items, update its Release clearance field and evaluate a configured workflow transition. Other users may see Jira records according to Jira permissions. Review downloaded reports before sharing them. Forge diagnostic logs may include error details. The app does not configure an external analytics or advertising service.

## Retention and control

Saved project data, user identifiers and audit records can persist across sessions. Replacing a sample or undoing an edit does not erase historical records. A Rovo reference expires for use after 15 minutes or a newer check. This limit applies to use of the reference, not deletion of stored data.

Contact your Jira administrator to manage access and records. Uninstalling the app is subject to [Atlassian's Forge storage lifecycle](https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/). Jira issues, workflow history, downloaded reports and browser copies have their own lifecycles. Clear the offline demo's site data and remove downloads separately if needed.

## Support and privacy requests

Contact the CutRecall maintainer through [GitHub Issues](https://github.com/kaushikkr-dev092005/cutrecall/issues) for support or to arrange a private follow-up about access, corrections or deletion. Issues are public. Leave out names, private work item details, site URLs, credentials, media and reports. For organization-specific requests, start with your Atlassian administrator.
