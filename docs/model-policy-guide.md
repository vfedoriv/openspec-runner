# Model policy and planning

The dedicated dashboard Planning & Models page exposes Rules, Models, Access,
Profiles & mappings, and Task & role assignments before any change exists.
Select the local, Store shared or Store component project. Shared/component
policies and defaults are independent. See the [keyboard workflow](dashboard-guide.md#planning--models)
and [checked inputs](examples/model-policy-inputs.mjs).

The project keeps `openspec/model-policy.yaml` (schema version 1),
`openspec/runner.yaml` (version 2), and change execution.yaml (version 2).
Store components use `components/ID/openspec/`. Missing policy is unrestricted;
malformed present policy blocks new approval/launch. Open access permits selectors
except deny; allowlist requires exact allow membership, and deny wins. Policy
constrains runner requests, not arbitrary sessions or undisclosed provider routing.
It grants no provider access and does not stop active approved work.

```sh
openspec-runner model-policy --json
openspec-runner planning-rules --agent codex --json
openspec-runner models --agent codex --catalog --json
openspec-runner recommend-models CHANGE --json
openspec-runner model-policy --change CHANGE --check --json
openspec-runner model-policy --file PATCH.json --dry-run --json
openspec-runner model-policy --file PATCH.json --confirm TOKEN --json
```

PATCH uses `{"changes":[{"path":["harnesses","codex","access"],"value":{"mode":"open","deny":[]}}]}`.
Use the token from the exact preview; stale inputs/head require a new preview.
Append `--store CHECKOUT [--component ID]` for canonical Store settings.
Imported inspection additionally requires `--feature FEATURE --component ID
--assignment ID --change CHANGE`; recommend-models takes CHANGE positionally.
Pinned inspection is read-only and retains the approved assignment's policy.

Catalog entries distinguish discovered/configured/saved/example provenance,
provider/policy labels, efforts, declared/discovered capacity and runtime override
capability. Missing discovery permits explicit manual choices with unverified
evidence, not invented capability proof. Never translate model selectors between
harnesses or treat aliases/examples as entitlements. Real approval/launch still
requires fresh provider preflight. No automatic tuple or harness fallback occurs.

Profiles are complete `(model, effort, contextWindowTokens)` tuples. Applying one
clears omitted effort/context to intentional harness defaults. In execution patches,
null clears to the harness default; removing an override restores inheritance.
Codex tasks/roles resolve explicit supported effort. Claude may intentionally omit
effort. Numeric Claude context overrides currently reject. Declared capacity is
metadata and a ceiling, not a runtime override or observed context. Codex numeric
context is a per-process request; effective provider capacity may remain unknown.

Explicitly classify unfinished tasks with declared taskTypes when typed rules
exist. All matching allowedProfiles intersect. Typed recommendation precedes
role-wide recommendation then role default. Blocked recommendations remain blocked
with alternatives, never automatic substitution. Explain requested/effective tuples,
field sources, rule/profile IDs, capability status and rationale. Planning-role
recommendations are advice only and never switch the current session. Materialize
complete task and role tuples before approval.

Guidance content and activation are separate reviewed saves. Preview
`planning-supplement --agent codex --create --file CONTENT.json --dry-run --json`
with `{"content":"Project advice"}`, confirm that token, then separately preview
`planning-supplement --agent codex --pointer openspec/planning-rules/codex.md
--dry-run --json`. `--remove-pointer` restores bundled guidance and retains content.
Existing content edits use typed SettingsPatch; advice never overrides policy.

Saving never commits, approves or launches. Local Feature role edits remain scoped
unsaved future drafts across refresh; **Review plan approval separately** hands
them to the existing approval flow. Current approved roles remain visible.
Store roles save canonical Feature manifest settings; commit/reapproval is separate.
To edit a previously approved plan, review new tuples/classifications/rationale,
commit planning changes, reconcile existing execution state and obtain fresh
approval. Existing attempts/imports never re-resolve against changed defaults.

This is a breaking current-v2 contract: use effort, never reasoningEffort.
Unsupported prior runner/execution/Store and persisted contracts require regeneration
and renewed approval; retain old evidence without automatic deletion. Current
snapshots explicitly pin modelPolicy (snapshot or null) and satisfiedTasks.
Never hand-edit/omit pins to bypass validation. Completed exemptions use pinned
authoritative evidence rather than live defaults.

## Execution templates

Use `openspec-runner execution-profile preview demo --profile careful --dry-run --json` to inspect a project template. The output includes `"canApply": false` when project changes are pending. Preview never executes checks. A separate `runner-settings --file project.json --dry-run --json` reviews the local project patch.

In a disposable Git project, use the policy and execution files from [the example generator](examples/model-policy-inputs.mjs) with your catalog-checked selectors. The sample expects task `1.1` classified as `routine`. Save this as `openspec/execution-profiles.yaml`.

```yaml
version: 1
profiles:
  careful:
    maxFixRounds: 3
    requireIndependentReview: true
    roles:
      implementation: { harness: codex, modelProfile: routine }
      review: { harness: codex, modelProfile: routine }
      repair: { harness: codex, modelProfile: routine }
```

Commit the planning files. Adopt an existing unmanaged demo once. Keep the JSON files outside the project.

```sh
openspec-runner feature adopt demo --json
openspec-runner execution-profile preview demo --profile careful --dry-run --json > ../preview.json
jq -e 'select(.canApply) | .settings' ../preview.json > ../settings.json
openspec-runner feature approve demo --file ../settings.json --dry-run --json
openspec-runner feature approve demo --file ../settings.json --confirm REVIEWED_TOKEN --json
```

The sample expands to `"maxFixRounds": 3`. Review every task and role before substituting the approval token. Explicit task settings win over role choices supplied by `--file`, then template references, then saved values. Supply missing roles explicitly. Managed review always uses a fresh session and repeats after repairs. The provider may be the same. Setting `requireIndependentReview` to false is invalid.

Optional `maxParallel: 2` affects every change sharing the project. Optional `requiredChecks: [[pnpm, test]]` proposes appending a missing command to existing checks. Inspect `projectImpact`, extract the entire `.projectPatch` as project.json, review its dry run and use `runner-settings --file project.json --confirm TOKEN --json` to save. Review and commit runner.yaml before selecting again.

For Store previews add `--store PATH --feature FEATURE --component COMPONENT` and for linked v1 also `--map MAP.json`. Use the returned project selection for `store-settings --store PATH --component PROJECT --kind runner` in v2. Use the mapped project for local runner edits in v1. Review a nonempty `.manifestPatch` with `store-settings --store PATH --feature FEATURE --kind coordination --file manifest-patch.json --dry-run --json` (include the map for v1). Replace `--dry-run` with `--confirm TOKEN` only after review. Commit, renew coordination approval and issue new assignments separately.

Discard the JSON to cancel. Reselect after a catalog or planning edit. Approved settings and imported assignments retain their concrete values.
