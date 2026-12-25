# Store-only multi-repository workflow

Use ordinary `init` and repository-local `openspec/` when one code repository owns the feature. For a feature spanning code repositories, use a separate Store and a version-2 manifest. Existing version-1 linked features retain their original code-local component plans.

## Layout and ownership

```text
Store/
  openspec/runner.yaml
  openspec/changes/FEATURE/             shared proposal, design, tasks and specs
  components/api/openspec/runner.yaml
  components/api/openspec/changes/API_CHANGE/
  components/web/openspec/changes/WEB_CHANGE/
  components/worker/openspec/changes/WORKER_CHANGE/
  runner/features/FEATURE/              portable coordination records
  .openspec-runner/SCOPE/               excluded snapshots, reports and worktrees
API/, WEB/, WORKER/                     implementation and tests only
```

Each component project has its own `runner.yaml`, `execution.yaml`, changes and canonical specs. A manifest component's `repository` identifies its code repository; `planning.repository` identifies the Store, with `planning.openspecRoot: components/COMPONENT/openspec`. Git revisions for the Store plan and code base are independent.

Runtime is partitioned by feature, component and code-clone Git identity. Linked worktrees share that scope; independent clones do not. Code Git metadata contains worktree registrations and an opaque Store ownership ref, without planning files or runner configuration. Retire all active bindings before assigning the same code clone to another Store checkout.

## Prepare the Store

Register repository identities in Git config (or use their existing matching identities), for example `git -C STORE config openspec-runner.repository contracts` and `git -C API config openspec-runner.repository api`. Register `web` and `worker` similarly. Machine maps contain explicit identity-to-checkout paths and stay machine-local.

Generate checked starter inputs outside the repositories:

```sh
node docs/examples/linked-feature-inputs.mjs --planning-mode store \
  --store STORE --api API --web WEB --worker WORKER --model MODEL \
  --delivery-branch main --coordination-branch main --out INPUTS
openspec-runner init --store STORE --file INPUTS/manifest.json --json
```

This creates configuration only in the shared and declared component Store projects, preserving existing files. The example makes Web depend on accepted API work; Worker is independent. Select a model and effort supported by the chosen harness and replace the example's empty verification lists with real checks.

Author the shared OpenSpec change in the Store root and component changes in their respective Store projects. Generate component execution metadata from any code checkout:

```sh
openspec-runner init-execution API_CHANGE --store STORE --component api --dry-run --json
openspec-runner init-execution API_CHANGE --store STORE --component api --json
openspec-runner validate API_CHANGE --store STORE --component api --json
openspec-runner doctor --store STORE --component api --json
```

`planning-rules`, `models`, and `execution-settings` also accept `--store` and `--component`. Omit `--component` to select the shared Store project. Settings edits still require a matching preview token; commit changed planning inputs and obtain renewed coordinator approval. Do not edit a frozen assignment through worker commands.

## Approve, assign and execute

Initialize and approve with the existing coordination protocol, using the version-2 manifest:

```sh
openspec-runner coordination init FEATURE --store STORE --map INPUTS/map.json \
  --file INPUTS/manifest.json --expected-head STORE_SHA --operation init --json
openspec-runner coordination approve FEATURE --store STORE --map INPUTS/map.json --dry-run --json
```

Real snapshot mutations require the preview's `--confirm TOKEN`, current `--expected-head SHA`, fresh `--id` and `--operation`, and explicit consent where requested. Assign each component with `coordination assign ... --component api --owner OWNER`. A dependent assignment becomes available only at its declared accepted/merged upstream milestone.

The component owner inspects and imports the exact assignment:

```sh
openspec-runner component inspect FEATURE --store STORE --repository api \
  --component api --assignment ASSIGNMENT --owner OWNER --json
openspec-runner component import FEATURE --store STORE --repository api \
  --component api --assignment ASSIGNMENT --owner OWNER \
  --expected-head INSPECTED_HISTORY --confirm TOKEN --json
```

Run these from the API checkout or add `--root API`. Import seals pinned planning snapshots in the Store, creates a code integration worktree under the Store runtime, and binds the code clone to the assignment. No code-local `init` or skill installation is required. Workers receive absolute bundled skill paths and immutable context locations.

Copilot CLI and VS Code Copilot Store workers create disposable, ignored hook files in their assigned linked worktrees. VS Code also uses an ignored per-attempt agent file to select the model. Existing tracked or conflicting runner hook files are rejected for inspection; user files are preserved. Hook callbacks carry explicit Store assignment selection and revalidate the imported binding before recording session evidence. Leases, accepted reports and recovery evidence use the component's Store runtime. Do not run code-local init to repair a Store worker; inspect its scoped assignment and diagnostic instead. VS Code exact chat resume remains unsupported. Native host verification is separate from simulated lifecycle tests; see the dated Copilot Store verification record.

On Windows, the editor and its integrated terminal must run as a standard user without backup/restore privileges; an Administrator editor can read context but is rejected by runner protection checks. Complete native trust/tool confirmations while the supervised attempt is still active. If the supervisor deadline expires, pending begin/report commands belong to that expired attempt; inspect its state and use a fresh approved retry rather than treating late commands as continuation. Current live CLI checks also found denied bundled skill paths outside the granted worktree/runtime. A completed task alone does not establish a fully verified review/repair lifecycle; see [Windows live findings](verification/2026-11-22-windows-live-store.md).

Execution commands use explicit scope:

```sh
openspec-runner status API_CHANGE --store STORE --feature FEATURE --component api --assignment ASSIGNMENT --json
openspec-runner launch API_CHANGE --tasks 1.1 --store STORE --feature FEATURE --component api --assignment ASSIGNMENT --dry-run --json
```

Retain these flags on launch, integration, recovery, cleanup, review and repair. Use the exact generated worker/begin/report commands. Callbacks require the assignment ID, so an old worker cannot report into its replacement. Implementers commit code and tests; integration records task evidence without editing `tasks.md` in code.

## Acceptance, delivery and archival

After integration and a successful supervised review without blocking findings, export with `component export FEATURE --store STORE --repository api --component api --change API_CHANGE --outcome completed ...`. Preview first with `--dry-run`; the real export requires the matching token, expected Store history, record IDs and a new receipt output path. Publish/retrieve code commits and receipt bytes explicitly.

Coordinator import preserves receipt bytes. Acceptance verifies the approved Store source, exact task coverage, baseline or worker/integration evidence, code ancestry and independent checks in a clean exact-code checkout. One Store commit records acceptance and updates that component's canonical task checkboxes. Local integration can be ahead of canonical acceptance. Checkbox-only progress and unrelated component edits do not invalidate approved fingerprints.

Execution checks current component inputs and the primary shared contract against approval before allowing work or callbacks. Custom artifact directory selections include newly committed files. Older v2 pins without selection roots retain their fingerprints, but additions anywhere in their component project require renewed approval. Task evidence requires distinct worker and integration commits with one attempt marker; planning and runtime artifacts are rejected throughout submitted and delivered code history, including files deleted before the final commit.

Use combined tuple review, component delivery evidence, final tuple review and explicit completion consent as in the [operator reference](team-workflow-reference.md). Normal, squash and rebase delivery retain the original accepted evidence; rewritten or changed delivered content still requires the existing exact-delivery review/check gates.

For v2 archive scope, `componentIds` selects component projects physically in the Store; `includeStore` selects the shared project. Always provide `storeDeliveryBranch` equal to the manifest's coordination branch, including component-only scopes. Archive consent binds Store bases separately from code delivery SHAs.

`archive-prepare` builds an ordered cumulative Store commit chain: sorted component IDs followed by the shared project. All receipts point to one prepared Store branch. Inspect the receipt and deliver its final commit/branch to the canonical Store branch once; that commit contains every earlier project's archive. Record archive delivery for each prepared event. Code branch heads stay unchanged. Interrupted commands retain their project checkouts for `archive-inspect` and explicit `archive-recover`; resume the original operation identity rather than rerunning an ambiguous command.

## Observe and migrate

`dashboard --store STORE --map INPUTS/map.json --once --json` discovers imported scopes for the mapped code clone. It reports Store planning and code execution separately, emits scoped actions and blocks visible planning drift. `summary API_CHANGE --store STORE --feature FEATURE --component api --assignment ASSIGNMENT --json` reads Store runtime evidence. Shared summaries reconstruct from synchronized Store records and retrieved code commits without worker runtime.

Keep version-1 active features on their original protocol. Migration requires idle execution, retirement of old bindings, moving planning/configuration into the chosen Store projects, a new v2 manifest/history and fresh approval/assignments. Do not rewrite historical records or reinterpret an active assignment in place.

## Coordinator runtime isolation and legacy journals

Version-2 coordinator journals and private checkouts live beneath the Store runtime at `coordination/features/<featureId>/<area>/<operationId>[/<componentId>]`. Journal names append `.json`. Acceptance, delivery checks, tuple reviews and archive preparation use this layout, including archive inspection and recovery. The Store-wide mutation lock still serializes canonical branch changes. Version-1 runtime paths remain unchanged.

A preexisting unscoped version-2 journal, such as `<Store runtime>/archive/<operationId>.json`, blocks a new scoped operation with a legacy-journal reconciliation diagnostic. This conservatively blocks even a different feature reusing that operation ID: an unscoped filename cannot prove ownership or whether an external command already ran. An existing scoped journal remains authoritative for its feature. Nothing is automatically adopted, moved, deleted or rerun.

To reconcile legacy state, stop the relevant coordinator operations and retain a backup of the journal and its recorded checkouts. Inspect the journal input, pinned preview, pending events, receipts and recorded checkout paths against the intended feature's committed Store records and Git objects. Establish ownership before explicitly relocating a journal into that feature's scoped area. Retain its recorded checkout paths and evidence consistently; archive receipts use those paths during inspection and recovery, while acceptance and review evidence must agree with the checkout paths selected by the coordinator. If checkout relocation is necessary, reconcile Git worktree registrations and all recorded paths explicitly before resuming. Preserve ambiguous command markers and use the existing inspection/attestation recovery procedure; relocating state does not authorize repeating an interrupted command. If ownership or command outcome cannot be established, retain the evidence and reconcile manually. Do not delete journals or rerun operations to clear the diagnostic.

## Edit Store runner defaults from the dashboard

Run `openspec-runner dashboard --store /absolute/Store`, press `g`, and choose
**Store settings**. Choose shared or a named component explicitly, edit typed
runner fields, then press `p` to preview and Enter to confirm. Each save changes
one Store runner file. No code-local initialization, Git commit, lifecycle
approval, map mutation, or setup-command execution occurs during settings save.

The preview lists affected features and commit/reapproval steps. Runner defaults
control future planning/execution settings; imported approvals and assignments
remain pinned read-only evidence. Edit mismatched runner/manifest checks in the
ordered steps shown by the service, commit both, then reapprove separately.
Active assignments and uncertain runtime evidence can block a save. Explicit scopes
also provide OpenSpec guidance, supplements, task execution, coordination drafts,
canonical remote and machine maps; `m` opens THIS MACHINE Store operations.
Structural identity and migration-only settings remain inspect-only.
See the [dashboard operator flow and terminal checklist](dashboard-guide.md#store-settings-phase-1).

## Canonical remote and machine-local checkout maps

In Store settings, **metadata** edits only the canonical `remote` in
`.openspec-store/store.yaml`; `version` and `id` are read-only. `d` removes the
remote. Preview and confirm one file at a time. Registry backend remote/branch,
Git remotes, machine defaults, approvals and assignment pins remain separate.
Saving performs no Git remote change, registration, fetch or pull.

Select a map explicitly when opening the dashboard:

```powershell
openspec-runner dashboard --store 'E:\planning\Team Store' --map 'E:\machine inputs\repositories.json'
```

The **machine-map** scope provides repository identity / checkout path rows.
Enter opens the rows; `n` adds a row, arrows choose identity/path cells, Enter
edits a cell, `x` removes a row, and `s` stages the rows. `p` previews both the
existing and candidate collector associations; Enter confirms the exact preview.
A missing explicitly selected `.json` file can be created in an existing parent.
Relative checkout paths resolve from the map directory. Untouched path spellings
survive saving. The entire candidate must resolve to repositories with matching
explicit repository identities or exact origins; unresolved rows are never guessed
from folder names. Maps stay local and are never copied into portable manifests.
Duplicate keys, prototype keys, invalid UTF-8, oversized files and symlinks block
reads/saves. Portable Store planning/runtime locations cannot be selected as map
write targets.

Saving refreshes observations. To restart collection using the selected saved
map, press `u` (**Use connection**) from its fields screen after clearing/saving
the draft. The service requires an existing saved map, rereads and validates every association, and requires an association for the current checkout before switching. Missing, empty or unrelated maps remain editable but cannot be used as connections. The owner
then waits for the old collector process to exit, discards pending actions, confirmations, model
catalogs and activity, and starts collection with no previous authority. A failed
new observation shows its failure and does not restore the old connection.
If the old collector does not exit within five seconds, replacement is blocked with a termination failure; no unsafe PID-based kill or overlapping replacement is attempted. Changing the machine default Store never automatically switches this dashboard.
To select a different Store or map file, reopen the dashboard with explicit options.

The corresponding CLI supports `store-settings --store STORE --kind metadata`
and `store-settings --store STORE --kind machine-map --map FILE --json`, with
`--file PATCH --dry-run` followed by `--file PATCH --confirm TOKEN` for edits.
Metadata patches allow only `["remote"]`; map patches address one repository
identity per path. Each target is re-resolved and sources, Store Git identity,
metadata/registration evidence and candidate repository identities are rechecked
under the Store mutation guard before publication. External editors do not share
that lock; refresh after external changes.

These observational edits do not change reviewed planning content or block map
repair merely because workers are active. Existing active-work restrictions still
apply to planning settings. Store ID renaming, moving a Store, changing Git
identity, destructive deletion and replacing an existing registry backend's branch
or remote remain explicit migration/administration operations outside these forms.

## Verify a settings change without launching workers

Keep the code checkout free of `openspec/` and `.openspec-runner/`. Start with
`store-settings --store STORE --kind runner --component COMPONENT --json`, write a
typed patch outside portable manifests, and review it with `--file PATCH --dry-run
--json`. Cancel by discarding the token. To save, repeat the same selection and
patch with `--confirm TOKEN`; only the selected file changes and Git HEAD stays
unchanged. Commit that file explicitly before running the separate approval check.

A component planning project reused by multiple features has one canonical settings
file and lists every locally discovered current feature reference. Review all
impacts before changing it. Current active assignments or pending operations block
portable planning publication. A manually edited dirty file also blocks import and
launch; commit/reapprove it through the normal lifecycle instead of bypassing the
check. Maps and canonical remotes are observational connections and have separate
eligibility rules.

A saved machine map does not select itself: choose **Use connection**, or reopen
with explicit `--store` and `--map`. The machine default is an upstream preference,
not authorization to reinterpret an existing dashboard selection. Keep maps and
registry configuration machine-local; manifests contain repository identities.


## Presets and instruction snapshot rollout

Upgrade every coordinator and worker runner before activating OpenSpec 2.4.0
presets. Existing records remain readable without optional instruction fields;
new preset declarations require a fresh coordinator approval. Do not use an older
runner to write active state containing instruction snapshots.

The coordinator resolves the selected change and records a version 1 instruction
snapshot for the shared scope and each affected component. Approval tokens bind
these snapshots. Assignments carry the component pin; import verifies it against
the approval and materializes guidance beneath the protected runtime snapshots.
Workers consume that approved data without resolving OpenSpec links or contacting
providers for planning inputs. Changed external inputs require fresh coordinator
validation, approval and replacement assignments.

Folder collections must be committed inside the selected planning project, using
relative links that resolve to the same content in temporary validation and archive
projects. External folders and redirected scratch links are blocked: commit a
contained collection or link pinned Git instead. Supply Git clones through the
explicit coordinator repository map, or use `--preset-map FILE` for local
inspection and feature approval. Machine paths never enter portable snapshots.

For rollback, pause new work, retain journals and Store branches, inspect or finish
active transactions with a capable runner, restore compatible configuration in a
reviewed commit, and renew affected approvals. Never remove snapshot evidence or
rewrite historical approval hashes to make an older binary accept active state.

## Dedicated planning checkouts

Use a separate Git planning project with OpenSpec 2.4.0. Leave Store-only code
clones free of planning files. A scalar pointer such as `store: team` uses the
registered checkout. A project requesting its own checkout declares this in
`openspec/config.yaml`:

```yaml
store:
  id: team
  checkout: dedicated
```

Keep the original registration. Prepare a separate clone or linked Git worktree
of that Store yourself. Use its physical absolute root and the physical planning
project directory in `bind.json`:

```json
{"kind":"bind","project":"/work/planning","path":"/work/team-session"}
```

```sh
openspec-runner store-connections --file bind.json --dry-run --json
openspec-runner store-connections --file bind.json --confirm TOKEN --json
(cd /work/planning && openspec context --json)
```

Review the preview's `before.target`, `before.work` and `before.selected`. Use the
returned token only for that preview. A healthy registration alone can still yield
`"code": "store_checkout_unbound"`. After confirmation expect `"applied": true`
and verify `root.path` from the project. Running with an explicit Store ID from
inside another checkout can select that checkout. References can continue using
their registered roots. Binding never switches coordinators, machine maps,
approvals or worker snapshots. Linked code worktrees share one execution lease.

Before switching or retiring, finish active work and retire assignments through
their original coordinator. Inspect the dedicated checkout directly with
`git status --short --branch` and `git log --oneline --branches --not --remotes`.
Save dirty files and give detached commits a branch. Back up or publish the
intended work separately and verify it is recoverable. Ahead counts use local
tracking refs and can be stale or unknown.

Preview and confirm again with a separate `unbind.json`:

```json
{"kind":"unbind","project":"/work/planning"}
```

Unbind leaves files and commits in place. A dedicated pointer now requires a
new binding. Verify the retained checkout before moving it separately (use
`git worktree move` for a linked worktree). Forced cleanup blocks on nested Git
metadata or remaining local binding data. If `partialEffects` is true, inspect
the project, binding file, registration and checkout before doing anything else.
The runner performs no rollback or automatic retry.

For existing repositories, follow the [managed Store migration guide](store-migration.md) before creating fresh assignments.
