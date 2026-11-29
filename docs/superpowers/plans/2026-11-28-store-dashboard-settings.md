# Store Dashboard Settings Implementation Plan

> **For agentic workers:** Use superpowers:subagent-driven-development with the user-requested `gpt-6.1-sol` / low effort implementers and reviewers; the primary agent coordinates and verifies. Checkboxes track completed steps; outstanding checks remain explicit.

**Goal:** Manage OpenSpec Store configuration from the terminal dashboard through explicit, validated settings scopes, delivered in five phases.

**Architecture:** Add a typed settings service and CLI boundary, then connect focused Ink forms to that service through `dashboardChild`. Reuse existing runner validation, YAML document editing, durable file helpers, model catalogs and approval protocols. Keep portable planning edits, upstream machine operations and immutable coordination evidence distinct.

**Tech Stack:** TypeScript strict ESM, Node.js >=22.13, pnpm 11.7.0, React 19.3.0/Ink 8.0.0, yaml 2.8.x, node:test; installed OpenSpec capability adapter (discovery baseline 2.1.1).

**Spec:** [Settings inventory and proposed design](../specs/2026-11-28-store-dashboard-settings-design.md). User selected “All Store configuration, in phases.” The user subsequently authorized implementation and requested `gpt-6.1-sol` subagents at low effort, with the primary agent coordinating and verifying. The original planning-only restrictions describe the earlier discovery task; implementation is complete in the working tree, with the verification qualifications below.

## Execution progress — 2026-11-29

All five implementation phases are implemented and reviewed in the working tree. Task 9 operator examples and automated acceptance are implemented; the green unfiltered-suite gate and broader native host checklist remain open as recorded below. Checked steps have recorded implementation/test evidence. Unchecked items are explicitly uncompleted verification; native/physical checks are not inferred from simulated tests. No commits have been made.

## Global Constraints

- TypeScript strict ESM, two-space indentation, double quotes, semicolons; Node.js >=22.13; pnpm 11.7.0; existing dependencies only.
- Store planning, configuration, progress, runtime and archives stay in the Store; code repositories contain implementation and tests. The explicit machine map remains machine-local.
- One file/operation per save. Apply requires an exact fresh preview and revalidated eligibility under a Store-scoped lock.
- Preserve schema versions, comments, unrelated fields and newline style. Never silently migrate v1 settings or fingerprint formats.
- No automatic Git commit, fetch/pull, lifecycle approval, assignment mutation, tool execution from command-valued settings, or skill generation during save.
- No imports from upstream OpenSpec private modules. Registered Store IDs and runner Store checkout paths are separate types/arguments.
- Apply all validation, blocked-edit and exclusion rules in the design. New UI code never writes configuration files directly.

## Review Focus

1. A Store with no manifest, no map and no code-local configuration must open settings without initializing the code checkout (Tasks 1, 3).
2. A concurrent editor, linked worktree, changed HEAD or newly active assignment must invalidate confirmation, with original bytes retained (Tasks 2, 5, 6).
3. Shared/component defaults and pinned imported settings must remain visibly distinct when a draft changes defaults (Tasks 3, 5).
4. Partial authority discovery, cross-feature project reuse and checks/setup disagreement must block unsafe edits rather than silently omit affected work (Tasks 2, 6).
5. Missing/older OpenSpec, `.yml`, unknown upstream keys and unsupported harness options must retain data and give an actionable capability/compatibility reason (Tasks 2, 4, 7).

## File and interface map

Create focused modules rather than adding all editor state to `dashboard-ui.tsx`:

- `src/settings-types.ts`: serializable selection, patch, inventory and preview types; no I/O.
- `src/store-settings.ts`: discover/read portable targets and dispatch preview/apply.
- `src/settings-document.ts`: strict source-preserving YAML parsing and single-file patching.
- `src/store-settings-guards.ts`: cross-feature impact, authoritative assignment and operation eligibility checks.
- `src/store-settings-mutation.ts`: shared Store mutation guard used by settings and existing runner authority/reservation boundaries; explicit lock ordering.
- `src/openspec-settings.ts`: public upstream CLI capabilities, machine registry and config adapter; process calls stay at this tooling boundary using existing system/platform helpers.
- `src/dashboard-settings.tsx`: focused settings scope picker and typed forms.
- Extend `src/cli.ts`, dashboard types/reader/client/actions/action-runner/CLI/UI; extend `src/execution-settings.ts` for task settings. Use separate manifest editing code in `src/coordination-settings.ts`.

Proposed public contracts (define these in Task 1; use the same names throughout):

```ts
type SettingsSelection = {
  storeRoot: string;
  componentId?: string; // absent selects shared project
  featureId?: string;
  change?: string;
  mapPath?: string;
  agent?: string; // configured planning-rules supplement selector
};
type SettingsKind = "runner" | "openspec" | "planning-rules"
  | "execution" | "coordination" | "metadata" | "machine-map";
type SettingsTarget = {
  id: string; selection: SettingsSelection; kind: SettingsKind;
  path: string; editable: boolean; reason?: string;
};
type SettingsEdit = { path: string[]; value?: unknown; remove?: true };
type SettingsPatch = { changes: SettingsEdit[] }; // exactly value or remove
type SettingsImpact = {
  featureId: string; componentId?: string; change: string;
  requiresCommit: boolean; requiresReapproval: boolean;
  blockers: string[];
};
type SettingsPreview = {
  target: SettingsTarget; token: string; diff: string;
  changes: SettingsEdit[]; impacts: SettingsImpact[];
  nextSteps: string[]; applied: boolean;
};
type SettingsDocument = {
  target: SettingsTarget; explicit: unknown; effective: unknown;
  sourceDigest: string; errors: string[];
};
discoverStoreSettings(selection: SettingsSelection): SettingsTarget[];
readStoreSettings(target: SettingsTarget): SettingsDocument;
editStoreSettings(target: SettingsTarget, patch: SettingsPatch,
  confirm?: string): SettingsPreview;
```

Targets must be re-resolved from selectors by the service; serialized `path`/`editable` are observations, never write authority. Machine operations use a separate discriminated operation type in Task 7, not arbitrary file patches. Runtime-validate every input and reject prototype-reaching/unknown field paths. No generic arbitrary-YAML writer is exposed.

## Phase 1 — Runner project settings

### Task 1: Discover settings independently of assignment monitoring

**Status:** Implemented and reviewed. Discovery regression tests passed.

**Files:** Create `src/settings-types.ts`, `src/store-settings.ts`; modify `src/store-setup.ts`, `src/dashboard-types.ts`, `src/dashboard-reader.ts`, `src/dashboard-client.ts`, `src/dashboard-cli.ts`; create `test/store-settings.test.mjs`; extend `test/dashboard-cli.test.mjs`.

**Interfaces:** Produce the contracts above, initially with runner targets and read-only descriptors for later surfaces. Add optional `settings?: { targets: SettingsTarget[]; errors: string[]; stale: boolean }` to `DashboardSnapshot`. `discoverStoreSettings` reads the selected Store root and ordinary `components/<id>/openspec` projects; cross-reference locally committed manifests, retaining unreferenced projects.

- [x] Write tests: shared and two components with no manifests produce three runner targets; identical component references across features deduplicate by canonical path; case aliases, symlinks and unsafe IDs are rejected; missing/invalid runner files are reported without writes. A fresh Store with no runner files has inspect-only targets and an explicit `init --store --file` setup command; after that separate setup, valid targets become editable. Snapshot discovery must not run upstream tools or setup hooks.
- [x] Add CLI tests: `dashboard --store PATH --once --json` succeeds without a map or code-local runner config; `--map` alone fails; existing paired Store/map observations remain compatible. Missing upstream CLI must not hide runner settings.
- [x] Run `pnpm test test/store-settings.test.mjs test/dashboard-cli.test.mjs` and confirm the new assertions fail before implementing.
- [x] Implement discovery and additive snapshot fields; permit Store-only settings browsing. Retain settings as visibly stale/read-only on refresh failure; preserve the original observation time. Keep coordination monitoring disabled without a valid map and do not let retained settings authorize writes.
- [x] Rerun those tests plus `test/dashboard-reader.test.mjs`, `test/dashboard-coordination.test.mjs`, and `test/store-dashboard.test.mjs`. Require passing tests and review the file diff before a task commit when commits are authorized.

### Task 2: Preview and apply runner defaults through one service/CLI

**Status:** Implemented and reviewed. Core 28/28; amended covering group 25/25 and ordered-edit fixture 1/1 passed. Task 9 also exercised the real import and launch reservation interleavings; evidence is qualified below.

**Files:** Create `src/settings-document.ts`, `src/store-settings-guards.ts`, `src/store-settings-mutation.ts`; extend `src/store-settings.ts`, `src/cli.ts`, `src/coordination.ts`, `src/coordination-operation.ts`, `src/component.ts`, `src/runner.ts`, `src/feature.ts`; create `test/store-settings-cli.test.mjs`; extend `test/store-settings.test.mjs`.

**Interfaces:** Implement `readStoreSettings` and `editStoreSettings`. Add `store-settings --store PATH [--component ID] --kind runner --json` for reads; `--file PATCH --dry-run --json` previews; `--file PATCH --confirm TOKEN --json` applies; `--file -` reads bounded UTF-8 stdin using the existing CLI pattern. Unknown combinations, missing tokens and simultaneous dry-run/confirm fail. Future kinds add only the selectors needed for that target.

Export `withStoreSettingsMutation<T>(storeRoot: string, work: () => T): T` using existing `locked` in a dedicated directory under the Store's common Git metadata. Integrate it at short authority/state reservation boundaries as well as settings apply: coordination init/approve/assign publication; coordinator operation-intent/final publication; component import's final binding reservation; Store task/managed-job launch reservation. Use lock order Store settings guard -> existing Store operation lock -> execution-state lock, skip local-only execution, and restructure calls to acquire each lock only once rather than changing `locked` to allow implicit reentrancy. Long operations publish an intent under the guard, execute without it, and reacquire it for completion; settings treats that pending intent as a blocker.

**Interleaving evidence:** real approval/assignment guard waits, linked-worktree serialization and generic operation leases pass. Native actual Component.import and Runner.launch reservation interleavings now pass: OS lock-contention markers prove waiting, then manually changed planning bytes are rejected after release without binding/attempt side effects. The combined standard-Windows-child final settings acceptance passed all 4 cases.

- [x] Write behavior tests: edit `maxParallel` 4 -> 2 and `cleanup` -> `manual`; preserve CRLF/comments and unpatched agent fields; removing `maxParallel` resolves to 4; no-op is not a write; v1 retains top-level `defaultModel`. Assert invalid enums/zero/noninteger concurrency, unknown fields, aliases, duplicate keys and >1 MiB input are rejected.
- [x] Add harness tests for explicit Copilot models, unsupported effort/permission fields, VS Code tool restrictions, timeout boundaries and invalid planning-rule paths. Use `configFrom` plus adapter-specific validation; do not accept a setting just because the generic parser stores it. Preserve unresolved `session` where supported without probing a live session.
- [x] Add impact/confirmation tests: HEAD, source bytes, relevant coordination head or assignment state changed after preview -> rejection and unchanged file; shared config reused by two features reports both; active assignment, uncertain worker or pending operation blocks apply; unrelated ordinary file edits remain intact. Invalid authority data must block, not disappear from the impact list.
- [x] Complete all entry-specific deterministic child-process interleaving tests: pause a settings apply inside its guard, start assignment publication/import/launch reservation, and assert it cannot pass until apply releases. After release it must revalidate the edited/dirty plan and reject stale inputs. Reverse the order and assert settings cannot save once reservation/intent exists. Verify no nested-lock failure and that a long operation's pending intent blocks edits without keeping the guard held throughout a child process.
- [x] Run the focused tests to establish failures. Implement strict YAML document patches and explicit allowed field paths. Token binds exact input and fresh observations; acquire a common Store Git-scoped settings lock across linked worktrees and recheck all inputs immediately before atomic publication. Use `replaceBytes`/`publishExclusive`; do not weaken existing runner/coordinator locks or claim this new lock excludes unaware external editors.
- [x] Rerun focused tests. Exercise actual CLI read, stdin preview and stale-token apply in disposable repositories with `--json`. Document that manual editors do not share the runner lock and require fresh byte checks. Review before a task commit when authorized.

### Task 3: Ship the Store settings dashboard entry point and runner forms

**Status:** Implemented and reviewed. Final settings 19/19; dashboard 124 passed / 23 skipped; native Store dashboard 2/2. Task 9 native 80×24 smoke passed; the broader host-terminal checklist remains open.

**Files:** Create `src/dashboard-settings.tsx`; modify `src/dashboard-ui.tsx`, `src/dashboard-actions.ts`, `src/dashboard-action-runner.ts`, `src/dashboard-catalog.ts`; create `test/dashboard-settings.test.mjs`; extend `test/dashboard-actions.test.mjs`, `test/dashboard-ui.test.mjs`, `test/store-dashboard.test.mjs`, `docs/dashboard-guide.md`, `docs/store-only-workflow.md`.

**Interfaces:** Export `DashboardSettingsPanel` with props `{ snapshot: DashboardSnapshot; onClose(): void; onSaved(): void; signal: AbortSignal }`; use `dashboardChild` for read/preview/apply commands. Add `project:store-settings` action and a dedicated allowlisted execution branch. Define serializable form draft/field descriptors in the new module; keep patch construction pure for unit tests.

- [x] Test keyboard flows for scope selection, enum/integer/model/list fields, “restore default”, preview/confirm/cancel, no-op, validation errors and draft preservation during refresh. Assert the preview shows absolute path, before/after and affected features. Confirmation must submit the server token, not a client-generated diff hash.
- [x] Test Store-only entry with no tasks/map, explicit scope when multiple components exist, stale settings disabled, all harness forms respecting availability, and imported settings displayed with pinned provenance. Fake executable argv assertions must prove no code-local init and no implicit shell interpretation of command arrays.
- [x] Run new tests to confirm failure; implement focused Ink forms and reuse existing model catalogs and confirmation behavior. Extend `readDashboardCatalog` with explicit planning selection so project-dependent catalog calls use the chosen Store/component scope, and include that selection in cache keys. Reading a snapshot must still avoid catalog subprocesses.
- [x] Run focused tests and existing dashboard layout/acceptance tests. Add a small-terminal renderer case and manual TTY checklist (keyboard-only edit, preview, cancel, resize, save, refresh). Document the first phase and why later controls are unavailable. Phase 1 is independently usable after this task.

## Phase 2 — OpenSpec project settings and guidance

### Task 4: Add upstream project config and supplement editors

**Status:** Implemented and reviewed. Upstream 22 passed / 1 skipped; final UI/layout 39/39; planning 28/28; installed OpenSpec 2.1.1 read-only smoke passed.

**Files:** Create `src/openspec-settings.ts`; extend `src/store-settings.ts`, `src/settings-document.ts`, `src/dashboard-settings.tsx`, `src/cli.ts`; create `test/openspec-settings.test.mjs`; extend `test/dashboard-settings.test.mjs`, `docs/dashboard-guide.md`.

**Interfaces:** Add runner CLI kinds `openspec` and `planning-rules`; planning-rules additionally requires `--agent ID`, resolving only its configured supplement path. In the upstream adapter define `readOpenSpecSettingsCapabilities(cwd: string): Promise<{ version?: string; schemas: string[]; reasons: string[] }>` using public CLI version/help and `schemas --json`. Pin exact recognized field schemas from the design; do not depend on a globally installed module path or use upstream's warning-and-ignore parser as write validation.

- [x] Write tests for schema selection, context exactly 51,200 UTF-8 bytes and one byte above, artifact rule lists, both operation-guidance lists, references as IDs/maps, duplicate/self references, unsafe IDs, integration preferences, and preservation of unknown existing upstream keys. An edit to a new unknown field fails. Reference-health checks must not clone/fetch.
- [x] Test missing CLI and unsupported capabilities disable the affected controls with reasons while runner defaults stay usable. `.yml` is read-only with normalization guidance; simultaneous `.yaml`/`.yml` reports ambiguity. Invalid YAML is never replaced by effective defaults. New config creation requires an explicit valid schema and uses exclusive publication.
- [x] Test supplement content editing within the selected project, preservation of bundled rules, redirected/missing supplement diagnostics and stale preview after supplement-byte changes. A rules editor cannot select arbitrary Store files. Preserve existing plan fingerprint semantics and prove edited configured supplements/config.yaml change the fingerprint.
- [x] Run focused tests to see failures. Implement typed patches and a multiline text/list editor with paste, cursor and scroll handling; sanitize terminal output while preserving saved text. Validate candidate root selection through upstream status/context when relevant; a real Store project's fallback `store` pointer remains inspect-only.
- [x] Rerun focused and planning-source/openspec-context regression tests. Use a fake OpenSpec for deterministic CLI JSON contracts and a read-only smoke check against installed 2.1.1. Document that saving skills/cloud-agent preferences performs no generation. Phase 2 is independently usable here.

## Phase 3 — Change assignments and role settings

### Task 5: Complete the existing execution-settings editor

**Status:** Implemented and reviewed. Review-fix regression 68/68; Windows path, Store-scope bypass and role-root collision fixes approved.

**Files:** Modify `src/execution-settings.ts`, `src/cli.ts`, `src/dashboard-actions.ts`, `src/dashboard-action-runner.ts`, `src/dashboard-settings.tsx`; extend `test/execution-settings.test.mjs`, `test/store-setup.test.mjs`, `test/dashboard-settings.test.mjs`, `test/store-dashboard.test.mjs`, `docs/dashboard-guide.md`.

**Interfaces:** Preserve existing `{ tasks: [{id, model?, effort?}] }` patches. Extend to `{ agent?: string | null; tasks?: Array<{ id: string; model?: string | null; effort?: string | null; dependsOn?: string[]; parallel?: boolean }> }`; `null` removes the optional override. Validate dependencies/agent through `assignmentsFrom`/`executionAgentFrom` and candidate `loadPlan`. Route Settings execution edits to this existing CLI rather than create a second write implementation. A harness-only patch is allowed; empty/no-op patches report no change.

- [x] Test dependency update, clearing dependencies, cycle/self/unknown/duplicate dependency rejection, explicit `parallel: false`, agent-only update, null reset, and per-task provenance. Changing the change-level harness must validate every remaining task override; report incompatible overrides for explicit correction, never silently translate them. V1 agent changes require explicit migration outside this editor.
- [x] Test Store shared/component planning paths, absent execution starter creation, satisfied tasks, active attempts, pending integrations, completed repairs, frozen imports and stale source/task-list previews. Use a Store-wide guard in addition to existing change-state guards so a code-local view cannot bypass coordinator ownership.
- [x] Run tests to see the new assertions fail. Extend the editor and dashboard controls; preserve old CLI model/effort behavior and UTF-8/CRLF handling. Present existing managed implementation/review/repair/maxFixRounds forms through the same navigation; approval remains a separate existing operation with a separate token.
- [x] Run execution, feature-approval, dashboard and Store setup tests. Verify a delegated worker gets “obtain revised settings from the coordinator”, and a coordinator sees the editable canonical planning draft only after quiescence. Document commit/reconcile/reapproval steps. Phase 3 is independently usable here.

## Phase 4 — Coordinator configuration

### Task 6: Edit manifest configuration with history-aware constraints

**Status:** Implemented and reviewed. Combined 113 passed / 16 skipped; service 14/14; UI 30/30; additional native authority-gate test 1/1. Task 9 native public renewal/retirement/replacement/CLI lifecycle passed separately (1/1, 98.9 s).

**Files:** Create `src/coordination-settings.ts`; extend `src/store-settings.ts`, `src/store-settings-guards.ts`, `src/cli.ts`, `src/dashboard-settings.tsx`; create `test/coordination-settings.test.mjs`; extend `test/dashboard-settings.test.mjs`, `test/coordination-state.test.mjs`, `docs/team-workflow-reference.md`, `docs/dashboard-guide.md`.

**Interfaces:** Add `store-settings --kind coordination --feature ID ...`; delegate to `editCoordinationSettings(selection: SettingsSelection, patch: SettingsPatch, confirm?: string): SettingsPreview`. Expose the manifest fields marked editable in the design. For missing manifests, show the existing new-feature `coordination init --file` workflow and its required inputs; this editor does not initialize history or invent a manifest. Existing feature edits do not rewrite history records. ID/branch/membership/reference identity fields become read-only once records exist.

- [x] Test role models/efforts/options, exact task resolution, maxFixRounds, component dependency milestone/DAG, shared task mapping, verification ownership and delivery branch. Assert history-referenced delivery branches/structural fields are frozen, `requireAllMerged` stays true, prototype paths fail, immutable record bytes do not change, and candidate replay remains valid.
- [x] Test manifest setup/check mismatch against the selected committed component project, invalid/ambiguous Store history, outstanding assignments/operations and multi-feature shared-project impact. Show a mismatch as a blocker with ordered separate-file edits, never apply part of a multi-file patch. Changes require current coordination branch and fresh authoritative head.
- [x] Run new tests to confirm failure. Implement validation using `decodeManifest`, `resolveFeatureApprovalSettings` and replay of existing records against the candidate. Reuse existing authority discovery/coordination helpers; do not treat checkout manifests alone as approval authority. Saving is a draft edit and cannot synthesize approval/assignment records.
- [x] Show exact existing CLI next steps for commit, `coordination approve --dry-run`, approval confirmation and fresh assignment as needed. Allow previewing approval only as a separate check action with command-execution effects disclosed; no automatic approval on save. Preserve existing `expected-head`, ID, operation and approved-by requirements when linking into existing actions.
- [x] Run coordination state/CLI/dependency/review tests and the settings UI fixture. Imported-pin byte/replay immutability and the direct native authority gate pass. Phase 4 is independently usable here.
- [x] Verify the real Component.import → public reapproval/assignment → retirement/replacement import → CLI launch-entry workflow in a standard Windows child (Task 9); a direct authority-helper fixture is not equivalent.

## Phase 5 — Machine connections and Store metadata

### Task 7: Manage registration/default Store with the upstream CLI

**Status:** Implemented and reviewed. Connection tests and isolated installed OpenSpec 2.1.1 smoke passed; review-fix connection group 12/12 and Git regressions passed.

**Files:** Extend `src/openspec-settings.ts`, `src/settings-types.ts`, `src/cli.ts`, `src/dashboard-settings.tsx`, `src/dashboard-action-runner.ts`; create `test/store-connections.test.mjs`; extend `test/dashboard-settings.test.mjs`, `docs/dashboard-guide.md`.

**Interfaces:** Define `StoreConnectionOperation` as a union: `{ kind: "register"; path: string; id?: string; createMetadata: boolean }`, `{ kind: "setup"; id: string; path: string; remote?: string; initGit: boolean }`, `{ kind: "unregister"; id: string }`, or `{ kind: "default-store"; id: string | null }`. Add `store-connections --json` read and `--file INPUT --dry-run|--confirm TOKEN --json` operations. `null` uses upstream `config unset defaultStore`; nonnull uses `config set defaultStore ID --string`.

- [x] Test read/list/doctor JSON normalization, explicit ID/path selection, registry/metadata mismatch, absent registration, version/capability failure, supported command argv, and default-store clear. Registering metadata creation is a separately disclosed effect; setup shows init-Git/initial-commit behavior and requires a new target. No existing ID is repointed silently.
- [x] Test operation preview invalidated by changed registry/config/metadata, target path or existing setup destination. Preserve unknown global fields; never emit `store remove`, fetch/pull, or shell-concatenated commands. Unregister confirmation must state files remain and report dependent local references/default selection without silently repairing them.
- [x] Run focused tests to see failures. Implement a public CLI adapter using existing no-shell platform/process wrappers. Upstream mutations lack native preview tokens: bind and recheck local inputs, execute under runner operation serialization, then reread actual results and report partial effects if the upstream command fails. Do not promise rollback/atomicity across registry, metadata and Git or exclusion of unrelated external OpenSpec processes.
- [x] Test all operations using fake CLI binaries and isolated process-local XDG config/data roots. Add an optional installed-CLI fixture in disposable directories; it must not touch the real registry, user config or repositories. Phase 5 connection management is usable after this task.

### Task 8: Add canonical remote and machine-map editing

**Status:** Implemented and reviewed after the first fix round. Final fix groups: 120 passed / 1 optional skip; build and diff checks passed. Saved-map connection validation and actual collector termination were re-reviewed and approved.

**Files:** Extend `src/store-settings.ts`, `src/settings-document.ts`, `src/repository-map.ts`, `src/dashboard-settings.tsx`, `src/dashboard-ui.tsx`, `src/dashboard-client.ts`, `src/cli.ts`; extend `test/store-connections.test.mjs`, `test/dashboard-settings.test.mjs`, `test/dashboard-ui.test.mjs`, `docs/store-only-workflow.md`.

**Interfaces:** Add `metadata` and `machine-map` targets. Metadata accepts only `remote` patching and keeps `version/id` read-only. Map input is an explicit `--map FILE`; edits replace one selected identity's checkout path or remove/add a row using an explicit mapping form. After save validate the whole candidate with existing repository identity checks before offering a collector restart using the selected map.

Extend the panel props with `onConnectionChange(connection: { store: string; map?: string }): void`. The dashboard owner closes the old collector, clears pending previews/confirmation and old authority observations, then starts a collector with the selected options; generation checks must discard any late old response. Until the new observation succeeds, show collection pending rather than reuse old authority. No automatic reconnection merely because a file was saved.

- [x] Test canonical remote update/clear without any Git remote/network command, metadata-ID mismatch and stale-byte protection. Registry remote/branch remain separate inspect-only values and are not synchronized implicitly.
- [x] Test JSON map paths with spaces, relative-path resolution from the map directory, identity mismatch, duplicate keys, unknown repository association, attempted portable-manifest path injection and map stale preview. Show both existing and candidate collector associations; failed validation must preserve original bytes and the current connection.
- [x] Run tests to see failures; implement single-file preview/apply. Keep the map machine-local and preserve original relative/absolute spelling for untouched entries. Reconfigure collection only after successful validation and explicit selection; a map change invalidates outstanding action previews.
- [x] Rerun connection, coordination-map and dashboard tests. Document remaining migration-only operations (ID renaming, moving Stores, Git identity, destructive deletion and existing backend branch/remote replacement).

## Final integration and acceptance

### Task 9: Verify the phased management workflow and publish operator guidance

**Status:** Implementation, operator examples and reviews are complete. Combined native settings acceptance, final rebuilt covering tests and package checks pass. Final verification remains qualified by the failed unfiltered run, concurrent full-run deadline failures (both scenarios passed separately) and the unperformed broader host-terminal checklist; see checked steps below.

**Files:** Create `test/store-settings-acceptance.test.mjs`; extend `docs/dashboard-guide.md`, `docs/store-only-workflow.md`, `docs/team-workflow-reference.md`, `README.md`; add `docs/verification/YYYY-MM-DD-store-dashboard-settings.md` at implementation time.

**Interfaces:** Consume the service/CLI/UI contracts above. No new production interface in this task.

- [x] Add an end-to-end temporary Store fixture: fresh Store without runner files -> discover inspect-only shared/component targets -> separate existing `init --store --file` setup -> runner edit -> OpenSpec guidance edit -> task dependencies -> manifest preview -> isolated connection/default selection. Verify preview/cancel is byte-preserving, apply changes only the chosen target, and code repositories gain no runner/planning files. Include project reuse by a second feature and an imported stale-assignment case.
- [x] Run the phased fixture and real renewal/import/launch contention cases with fake external tools in a standard Windows child: combined 4/4 passed in the full suite (240.2 s).
- [x] Add source-verified illustrative Store scope, runner draft/preview and THIS MACHINE screens to the dashboard guide and link them prominently from README.
- [x] Perform native 80×24 ConPTY runner edit/preview/apply, machine-form read, stale-preview rejection, cancellation and clean-exit smoke checks; retain exact evidence separately from synthetic Ink tests.
- [ ] Complete the broader host-specific manual checklist: component scope, multiline paste/edit, unknown model, physical resize/short-terminal scroll, unavailable upstream CLI, and saved-map replacement. Automated coverage is recorded but does not check this item. Even after the implementation is ready, retain this item honestly until those native interactions are observed.
- [x] Run `pnpm test` (build included): 621 passed, 28 failed, 210 skipped, 859 total, 19 min 39 s. Retain the failed full-run evidence; do not claim an unfiltered pass.
- [x] Correct the 25 discovery regressions found by that run and the final effort reset edge cases; rebuilt covering group: 102 passed, 18 skipped, zero failed. Actual separate approval checks: 2/2 passed.
- [x] Exercise affected CLI JSON reads, bounded-stdin dry-run/preview, exact-token apply and stale-preview rejection in disposable fixtures.
- [x] Run final rebuilt `pnpm pack --dry-run`; verify the new compiled modules and documentation are included.
- [x] Diagnose the Store execution deadline through a phase-traced standard Windows child: original assertions passed 2/2 in 188.1 s. Remove the duplicate helper-only dirty-planning fixture while keeping stronger real Task 9 reservation coverage; do not describe that cleanup as the timeout fix.
- [x] Finish the four-repository timeout diagnostic: original behavior assertions passed 1/1 in 548.2 s through the standard Windows child, including delivery and archival. Retain the concurrent full-run deadline failure as separate evidence.
- [x] Add bounded Windows native deadline headroom after successful phase diagnostics: Store execution child/file limits 390/420 s; multi-repository child/file limits 890/900 s. No assertions, privileges or production guards changed; syntax checks pass.
- [ ] Obtain a green unfiltered final suite. The recorded full run has the pre-existing stale-stop error class and concurrent child deadlines; subsequent focused passes are separate evidence, not a rewritten full-run result.
- [x] Review `git diff --check` and changed-file inventory; never submit generated `dist`, graph artifacts or unrelated IDE files. Document configuration precedence, every phase's settings coverage, supported OpenSpec capabilities, legacy/.yml constraints, save-versus-approval behavior and locally observable authority limits. Record actual results and any remaining native checks before claiming completion.

## Plan self-review and handoff

The inventory maps every discovered Store-related surface to a phase, inspect-only boundary or named migration workflow. Each phase delivers a usable editor without requiring later phases; Tasks 1-3 establish shared discovery/save/UI interfaces. Existing `execution-settings` compatibility and immutable coordination history remain explicit regression requirements. Upstream machine operations are separately modeled because they do not share file-save atomicity.

Implementation proceeds with the user-requested subagents; the primary agent coordinates reviews and verification. Reassess scope only if the installed upstream capability contract differs from the discovered 2.1.1 baseline. Do not expand this plan into schema authoring, a global-preferences application or identity/history migrations implicitly.

## Planning-task verification — 2026-11-28

Only this plan and its companion discovery/design document were added. Document links and whitespace checks pass; no product source or live configuration was edited. Independent builder review identified shared-lock participation and missing-runner setup semantics; both are now specified above.

Repository-required `pnpm test` completed in 945,887 ms (15m 46s): build passed; 714 tests, 505 passed, 208 skipped, 1 failed. `test/copilot-store-lifecycle.test.mjs` failed in the nested `copilot-vscode` Store implementation/review/repair case with `Stale stop before report acceptance` (assertion at line 29). The four-repository Store CLI fixture passed in 514,989 ms (8m 35s), explaining much of the suite's duration. This is baseline evidence from the unchanged product source, not verification of the proposed feature; the failure was not diagnosed or fixed as part of planning.

Task 9 focused evidence (2026-11-29): phased and real import/launch guard-contention cases passed in the retained resume run; public lifecycle + replacement cleanup passed a separate native standard-child run (1/0, 98.9s). CLI boundary1/0, final dashboard settings37/0, build/diffcheck passed. See docs/verification/2026-11-28-store-dashboard-settings.md and plan workspace final-fix-report.md. Composite terminal/full-suite/package/final-review checkboxes remain pending root verification.

## Task 10: Correct Store navigation and framed documentation examples (2026-11-29)

User clarified that Store examples should match the framed Overview gallery and Store should appear in the top navigation. Add a sixth Store view using the existing shared frame and existing settings services. Keep the selected tab visible through scopes, editing, previews and machine connections; g/project entry is an alias. Without a selected Store, show explicit onboarding and independent machine connections. Preserve literal editor input, freshness/save guards and reconnect ownership. This is a correction to the dashboard entry point, not a new configuration backend.

- [x] Add failing navigation/frame/input/bounds regressions and implement top-level Store navigation. Six-view wrap, g alias, no-Store onboarding, loading quit, literal input, framed cursor/preview and reason/reference parity are covered.
- [x] Add framed Store gallery examples, update six-view documentation and README links, validate four 96×22 Store frames against the renderer. Store is a peer of Overview in the view gallery; existing links retain their anchor.
- [x] Run focused checks, independent review and scoped re-review, selected pnpm test (113/113), and final settings run after the no-map label fix (47/47). Native 80×24 ConPTY verified top Store navigation, frame retention through editing/preview/machine, actual save 4→3, correct Store-only header, and q exit 0. Earlier full-suite qualifications remain separate.
