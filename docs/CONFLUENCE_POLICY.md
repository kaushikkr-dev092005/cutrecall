# Policy sources bound to Confluence revisions (R04)

**Status: contract-tested with fakes, unverified on a live site.** Every behaviour below is exercised against an in-memory Confluence (`tests/integration/fake-confluence.ts`) and a mocked `@forge/api` (`tests/integration/confluence-adapter.test.ts`). Nobody has run it against a real Confluence site, a real scope grant or a cross-product installation. Do not describe the integration as working until the live checklist at the end has been completed and recorded.

The shipped `manifest.yml` does **not** request any Confluence scope or module. The Jira-only installation is unchanged. Without the scope, every Confluence read reports "Confluence not connected", which the workbench shows as a labelled state rather than an error.

## What it does

1. **Bind.** In *Release gate & intake → Policy source in Confluence*, a producer chooses a restriction, enters a page ID (or pastes the page link) and pastes the passage the rule comes from. The backend (`bindPolicySource`) re-reads the page **as that user**. It requires the passage to appear exactly once on the current version and returns a proposal: page ID, reviewed version, passage and web link. The confirm step shows exactly what will be stored. The structured rule (frames, *restricted before*, *restricted from*) is pre-filled with the **current** rule, and the producer confirms or edits it by hand. Nothing is parsed out of page text, and no automated summary is involved. Confirming applies `bindPolicyEvidence` to the working copy. The producer then saves as usual, which creates a new campaign revision.
2. **Check.** `checkPolicySources` re-reads every bound page as the current user and classifies each binding:
   - `current`: same version, passage present.
   - `version-changed`: newer version, passage still present word for word. Returns a review diff.
   - `passage-missing`: the passage was edited or removed, for example because a lift time moved. Returns a review diff of the surrounding text.
   - `not-accessible`: the user cannot read the page. Returns no page text at all.
   - `unverified`: not connected, Confluence unavailable, or malformed evidence.

   The old side of the diff is read live from the reviewed version (`?version=N`), as the same user. If that version cannot be read, the old side is the stored passage.
3. **Dependent decisions only.** `policyDependents` (engine, pure) returns the deliveries whose findings use a restriction that needs review. That includes findings *outside* the restriction window, because a moved lift time can bring them inside. Deliveries that never show the restricted frames are untouched.
4. **Release decisions.** `policyReviewFor` (backend) reads the text-free review record and treats a binding as needing review in these cases:
   - its latest check was not `current`;
   - it has never been checked;
   - its last check is older than 24 hours (configurable).

   `withPolicyReview` (engine, pure) turns those dependents into gate refusals. The text reads "policy source changed — review". A campaign with no Confluence binding reads nothing and changes nothing.

## Enabling it on a site (not done in this repository)

Add one scope line under `permissions.scopes` in `manifest.yml`:

```yaml
    - read:page:confluence
```

To let a Jira-first app also install into Confluence, Forge's manifest schema has an `app.compatibility` block:

```yaml
app:
  compatibility:
    jira:
      required: true
    confluence:
      required: false
```

Then run `forge deploy` and `forge install --upgrade`. Site admins must accept the new scope.

### How the names were verified

- **Function and route.** `api.asUser().requestConfluence(route\`...\`)` comes from the installed `@forge/api` 8.6.0 typings. In `node_modules/@forge/api/out/index.d.ts`, `RequestProductMethods.requestConfluence: RequestProductMethod` takes a `Route`, and `out/safeUrl.d.ts` exports `route`. `out/api/fetch.js` wires `requestConfluence` for `asUser`.
- **REST path and response shape.** These come from Atlassian's published Confluence REST v2 OpenAPI document (`https://dac-static.atlassian.com/cloud/confluence/openapi-v2.v3.json`, downloaded during this work):
  - `GET /pages/{id}` is served under `https://{your-domain}/wiki/api/v2`.
  - The `body-format` enum includes `atlas_doc_format`. The `version` query parameter "allows you to retrieve a previously published version".
  - The response has `version.number`, `version.createdAt`, `body.atlas_doc_format.value` (a string) and `_links.webui`/`_links.base`.
  - The documented responses are 200, 400, 401 and 404.
- **Scope.** The same operation declares `security: oAuthDefinitions: [read:page:confluence]` and `x-atlassian-oauth2-scopes: read:page:confluence (state: Current)`. The string `read:page:confluence` is also in the installed `@forge/manifest` 13.10.0 scope list (`out/scopes/shipyard-scopes.json`).
- **`app.compatibility`.** The schema (`confluence.required: true | false`) comes from `@forge/manifest` 13.10.0, `out/schema/manifest-schema.json`, `AppSchema.properties.compatibility`.

## Cross-product installation caveat

- Atlassian's Forge tutorials for calling Confluence from a Jira app install the app in **both** products.
- A public developer-community thread ("Codegeist 2026: Jira-required app gets 401 'scope does not match' calling Confluence as the app") reports 401 errors for a Jira-required, Confluence-optional app. It was unresolved when checked. CutRecall calls as the user, not as the app, but the same risk applies until it has been tested live.
- The adapter maps that 401 (body mentions "scope") and any call the runtime refuses to *not connected*, so the Jira-only workflow keeps working.
- **Consent prompts.** Forge can surface a consent prompt when a user has not yet granted a new scope. Resolver errors are wrapped, so whether that prompt appears from this resolver is unverified.

## Permissions and storage boundaries

| Where | What is kept | Page text? |
|---|---|---|
| Campaign revision (`campaign:<id>:r<n>:c*`) | Restriction `evidence`: `kind: confluence`, page ID, reviewed version, the **confirmed passage**, link | The passage the producer confirmed only |
| `policycheck:<campaign>:<sha256(account)>` | The viewer's own last check: restriction ID, page ID, versions, state | No |
| `policyreview:<campaign>` | Latest state per binding digest, used by the release gate | No |
| Audit (`policy.bind`, `policy.check`) | Restriction IDs, page ID, version, states | No |

- Review diffs, titles and current text are returned only in the live response. They go only to a user whose read just succeeded, and are never stored.
- A refusal (401, 403 or 404) is reported as *not accessible*. Response bodies are never returned or logged.
- A viewer can read only their own stored check (`lastPolicyCheck`).
- **Known gap.** The confirmed passage lives in the campaign's evidence, so anyone who can open the campaign can read it. This includes someone who cannot read the Confluence page. `requireSources` gates Jira comment evidence but has no Confluence equivalent yet. Until one is added, bind only passages that every campaign viewer may see.

## Live verification checklist

Record the site, date, person and result for each step in `docs/EVIDENCE.md` before claiming the integration.

1. On a test site with Jira and Confluence, add `read:page:confluence` (and optionally `app.compatibility`), then deploy and upgrade the installation. Note whether admin consent was requested in Jira, Confluence or both.
2. Confirm that the Jira-only installation (scope absent) still loads the racing sample, saves and runs the release gate. The policy panel must say "Confluence not connected" after a check.
3. Sign in as a user who has **not yet granted** the new Confluence scope, then *Read page and propose*. Record whether Forge shows a consent prompt. The adapter maps any call the runtime refuses to "not connected". If that hides the consent error, the resolver must let it through: report this instead of claiming the step passed.
4. Bind a restriction to a real page passage. Confirm that the stored evidence shows the right page ID, version and `https://` link.
5. Edit the page without touching the passage. *Check policy pages now* must show **New page version: review** with both versions' surroundings.
6. Change the lift time in the passage. The check must show **Passage changed: review** and list only the deliveries that use that restriction's frames.
7. Remove the checking user's access to the page, or restrict the page. The check must show **Not accessible: review**. Inspect the network response to confirm it contains no page title or text.
8. Wire `policyReviewFor` into the gate (see the integrator note in `backend/policy.ts`). Then confirm that a dependent delivery's transition is refused with "policy source changed — review", and that an unrelated delivery is not.
9. Re-bind to the new version and save. The refusal must clear.
