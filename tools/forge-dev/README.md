# Deploy the tested CutRecall app to Jira development

This launcher is for maintainers of the registered CutRecall app and its existing Jira test site. It builds [the reviewed application commit](https://github.com/kaushikkr-dev092005/cutrecall/commit/e99b5630202af03d124390734cd524297f267d49) in a fresh temporary directory. Changes to the feature branch or your working copy do not change the app it deploys.

## Run

Use Git and Node.js 24 with npm. From this directory, open `Launch.cmd` on Windows or run `node deploy.mjs` in a terminal. Keep the launcher files together.

1. The launcher fetches the pinned revision, checks the app ID, installs locked dependencies, builds both bundles and validates the manifest.
2. If Forge is signed out, use the official CLI prompt. Create a short-lived [Atlassian API token](https://id.atlassian.com/manage-profile/security/api-tokens) with scopes for **Forge** if needed. Enter it only at the CLI token prompt. Keep credentials out of logs and commits.
3. Check the signed-in account, development site and revision. After Forge lint passes, enter `DEPLOY` to continue. Press Enter without typing anything to stop. The launcher refuses an unexpected or shared installation.
4. Review any permissions requested for the Jira installation or upgrade, including the two Teamwork Graph scopes. The launcher checks deployment history and the installed major version before printing `DEV READY`.

If deployment succeeds but the installation check fails, inspect `npx forge deploy list -e development` and `npx forge install list -e development` in the printed checkout before retrying.

The launcher leaves the temporary checkout available for the synthetic media in `fixtures/racing-extra`. Follow the [live walkthrough](../../docs/LIVE_HANDOFF.md) to test Graph, Rovo and the release gate. The launcher makes no changes to Jira issues or workflows.

## Check without deploying

```sh
node deploy.mjs --preflight
node --test check.test.mjs
```

The preflight downloads the pinned app and builds it without calling Forge. The tests use a local Git repository and simulated CLI responses. They also run as part of `npm test` in the repository root.
