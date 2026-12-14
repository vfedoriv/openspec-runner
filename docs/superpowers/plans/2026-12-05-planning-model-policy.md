# Dashboard Planning Rules and Model Policy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. This plan is proposed; review the design before implementation.

**Goal:** Give Codex and Claude Code users dashboard controls for planning guidance, model access, profiles, context/effort and task assignments, enforced by the same CLI policy evaluator.

**Architecture:** Add optional canonical openspec/model-policy.yaml per planning project, a strict parser and pure evaluator. Materialize profile choices into existing execution/role settings; bind policy and context to existing approval, Store pin and preview boundaries. Extend the Ink dashboard and CLI rather than creating another execution system.

**Tech Stack:** TypeScript strict ESM, Node.js >=22.13, yaml, React/Ink, node:test; existing fake executable and temporary Git fixtures.

**Spec:** [Planning and model policy design](../specs/2026-12-05-planning-model-policy-design.md).

**User constraint:** Backward compatibility is not required. Use one current
schema and typed patch API. Old plans/state may require regeneration and fresh
approval; do not build migrations, preserve old digests, or retain old JSON aliases.

**Dashboard requirement:** All requested controls ship on a dedicated top-level
Planning & Models page. CLI parity supplements the page; it cannot substitute for
dashboard inspection/editing of any requested setting.

## Global Constraints

- Node.js 22.13 or newer is required; introduce no runtime dependency for this work.
- Support Windows and Linux; put provider/process behavior in adapters.
- Do not implement new Copilot policy, catalog, effort, context or routing behavior.
- Preserve one implementation harness per execution-v2 change.
- Missing policy means unrestricted project policy. Malformed present policy blocks new approval/launch.
- Policies constrain runner-requested selectors and settings, not arbitrary external sessions or undisclosed provider routing.
- Persisted attempts and imported assignments never re-resolve against new defaults.
- No automatic model, effort, context or harness fallback.
- No global provider configuration edits; no generated dist source edits.
- Shared and component policies are independent; saving does not commit, approve or launch.
- Target current runner/execution v2 and Store manifests v2. Use effort throughout core; reject unsupported prior contracts with regeneration guidance and never delete them automatically.

## Review Focus

1. A partial/unavailable catalog must retain an explicit manual selector without treating it as provider-verified (Tasks 2, 3, 8).
2. Context and policy changes must change execution identity everywhere; pre-change state must fail clearly rather than be reinterpreted (Tasks 4, 5).
3. A profile whose effort/context is omitted must request harness defaults without reintroducing same-model role defaults; value:null and remove:true stay distinct (Tasks 3, 4, 7, 8).
4. A policy edited in another checkout after preview must invalidate save; pinned assignments must not read that new file (Tasks 4, 6).
5. Aliases/provider fallback can expose a disallowed observed model after startup; preserve evidence and block subsequent integration without claiming prevention of prior usage (Tasks 5, 9).

## File responsibility map

| File | Responsibility |
|---|---|
| New src/model-policy-types.ts | Version-1 policy, choices, diagnostics, evaluation and capability snapshot types |
| New src/model-policy.ts | Strict parse/validate, pure evaluation, profile materialization, deterministic policy digest |
| New src/model-policy-source.ts | Canonical policy reads and project/pinned scope resolution; no UI or process discovery |
| New src/model-policy-settings.ts | Typed YAML patches and preview/apply service, sharing publication primitives |
| New src/model-policy-cli.ts | model-policy and recommend-models argument/JSON transport |
| New src/planning-rules-settings.ts | Safe create/read of project guidance; existing pointer editing remains runner settings |
| New src/dashboard-planning.tsx | Dedicated top-level Planning & Models page using existing editors/transport |
| Existing model-catalog.ts, harnesses/types.ts, harnesses/{codex,claude}.ts, codex.ts | Capability normalization and provider invocation |
| Existing plan.ts, planning-source.ts | Assignment fields, reviewed input inventories and fingerprints |
| Existing feature.ts, feature-state.ts, runner.ts, worker.ts | Role/task resolution, execution identities and final enforcement |
| Existing coordination-state.ts, coordination.ts, coordination-settings.ts, component.ts | Portable setting validation, approval/assignment/import parity |
| Existing execution-settings.ts, store-settings.ts, settings-types.ts, settings-document.ts, store-settings-guards.ts | Existing mutation transport and guards |
| Existing dashboard-{ui,settings,actions,action-runner,catalog,reader,types,view} | Navigation, scoped transport, pickers and requested/approved/observed details |
| Existing cli.ts and skills/openspec-runner-plan/SKILL.md | Public command dispatch and planning workflow |
| New test/model-policy*.test.mjs, test/dashboard-planning.test.mjs | Focused behavior coverage; extend existing subsystem fixtures for parity |

Do not move unrelated coordinator/runner code. Extract only genuinely reusable
settings scope/publication helpers as needed, retaining Store guard semantics.

## Task 1: Establish provider context and effort contracts

**Files:** Modify src/harnesses/types.ts, src/harnesses/codex.ts, src/harnesses/claude.ts, src/codex.ts; add test/context-window.test.mjs and docs/verification/2026-12-05-model-policy-capabilities.md.

**Interfaces:** Produce optional HarnessSettings.contextWindowTokens: number and an adapter-owned context capability description (`unsupported | supported | conditional`, reason, optional discovered maximum). Expose `validateModelSettings(settings: HarnessSettings, capabilities: HarnessCapabilities): void` on Codex/Claude adapters; no override means provider default. Use effort as the core field and map it to Codex's provider config key at invocation only.

- [ ] Inspect installed CLI/version/help and official provider contracts. Run bounded, prompt-free metadata probes where available. Record exact support for numeric override vs extended-context selector, initial launch, resume and inherited environment precedence. Do not retain secrets or full provider configurations.
- [ ] Add failing fake-provider tests: Codex numeric override reaches argv on initial/resume; unsupported Claude numeric override throws; conditional gateway support is accepted only by a demonstrated version/deployment path; known capacity violations throw before spawn; absent override keeps previous invocation. Pin fixture versions and evidence, not a guessed universal version floor.
- [ ] Run `pnpm run build` and `node test/helpers/run-tests.mjs test/context-window.test.mjs`; verify failures exercise missing context support rather than fixture setup.
- [ ] Implement only supported per-process invocation paths. Codex context belongs in codexArgs; Claude changes remain in its adapter. Validate safe positive integers. Keep declared capacity separate. Protect known effort/context variables from overriding explicit approved choices; intentional provider-default choices remain identified as defaults.
- [ ] Re-run the focused tests. Run existing harness/Windows permission tests affected by new argv/env fields. Expected: supported settings forwarded exactly, unsupported requests diagnosed, no override silently ignored.
- [ ] Record capability limitations, observed-vs-requested evidence and cleanup. Commit `Define provider model context capabilities` with only this task's files. Do not claim numeric context support for Claude deployments the spike cannot establish.

## Task 2: Add strict policy schema and optional canonical source

**Files:** Create src/model-policy-types.ts, src/model-policy.ts, src/model-policy-source.ts and test/model-policy.test.mjs. Extend src/model-catalog.ts and provider normalization only for metadata proven in Task 1.

**Interfaces:** `parseModelPolicy(text: string): ModelPolicy`; `readModelPolicy(projectRoot: string): ModelPolicySource` where source carries status absent/present, optional policy, path and digest; invalid present files throw. `ModelPolicy` exactly implements the design's version/harnesses/access/models/profiles/taskTypes/defaults/rules fields. Define ModelPolicySnapshot = {version:1;policy:ModelPolicy;digest:string}, with deterministic normalized-policy hashing and decoder validation. Normalize model catalog capacity, provenance and exhaustive status into one response contract.

- [ ] Write failing parser/source cases for the full design example with fake selectors, missing file, malformed present file, unknown/Copilot harness, duplicate selector/profile/rule key, unknown references, empty allowlist, unsafe integers, YAML duplicate keys/aliases, UTF-8/size errors and redirected path. Assert missing file gives absent, never an empty fake policy.
- [ ] Write catalog tests: discovered capacity vs manually declared capacity remain distinct; saved/offline selectors survive discovery failure; labels do not replace selectors; refresh does not write files. Unknown metadata must stay undefined, not guessed from model name.
- [ ] Run build and focused model-policy/catalog tests; verify failures.
- [ ] Implement pure schema validation and guarded canonical read. Use the existing yaml document parser; enforce 1 MiB and ordinary unredirected files. Normalize policy defaults deterministically without discovery. Do not add runner.yaml pointers or relax its version validation.
- [ ] Run focused tests against the new catalog contract; update its in-repository consumers and fixtures together. Commit `Add versioned project model policy`.

## Task 3: Implement explainable recommendations and restrictions

**Files:** Modify src/model-policy-types.ts and src/model-policy.ts; create test/model-policy-resolution.test.mjs.

**Interfaces:** `evaluateModelPolicy(input: PolicyEvaluationInput): PolicyDecision`, accepting subject:"task"|"role"|"planning", harness, role, optional taskType, optional choice:ModelChoice, optional policy and optional capability snapshot. Missing choice permits recommendation-only evaluation; approval/launch requires a concrete resolved choice. Role subjects receive role-wide/access/capability checks only; task subjects also receive typed rules and required classification. Produce admissible profiles, optional recommendation, matching rule IDs, per-field sources, verification status and diagnostic codes. `materializeProfile(policy: ModelPolicy, harness: "codex" | "claude", profileId: string): ModelChoice` returns a complete tuple, with omitted effort/context intentionally default.

- [ ] Add table-driven failing tests with literal tuples: allow=[a,b], deny=[b] rejects b; empty allowlist rejects a; role-wide [routine,careful] intersect typed [careful] accepts only careful; missing required type fails; recommendation blocked by deny produces blocker, never fallback; manual tuple must equal an admissible profile; no policy preserves choices.
- [ ] Assert separate effort omission and explicit string behavior; empty allowedEfforts blocks explicit strings only; allowDefaultEffort=false blocks omission. Assert context differences matter to profile matching and discovered capacity caps a larger manual declaration.
- [ ] Assert subject:role implementation default succeeds without taskType when access/role rules permit it, while subject:task requires type under typed rules. A denied implementation default fails even when concrete tasks use allowed explicit overrides.
- [ ] Assert unverified manual selector remains unverified with unavailable/partial discovery. Assert exact case-sensitive selectors and no wildcard matching. Planning-role output recommends without claiming current-session control.
- [ ] Run build and the resolution suite, verify intended failures, then implement the pure six-step algorithm from the design. Do not perform process/file operations in evaluation.
- [ ] Run focused tests. Commit `Resolve model policy recommendations and restrictions`.

## Task 4: Define the current planning, patch and snapshot contract

**Files:** Modify src/plan.ts, src/planning-source.ts, src/execution-settings.ts, src/runner.ts, src/feature.ts, src/feature-state.ts, src/coordination-state.ts, src/codex.ts, src/harnesses/{types,codex,claude}.ts, src/cli.ts, src/store-settings.ts and src/dashboard-action-runner.ts for existing patch callers; extend test/planning-source.test.mjs, test/execution-settings.test.mjs, test/feature-contract.test.mjs and test/coordination-state.test.mjs. Update affected fixture factories in test/helpers/{feature-fixture,store-feature-fixture,store-planning-fixture,coordination-fixture,store-coordination-fixture}.mjs alongside their consumers.

**Interfaces:** Assignment gains optional taskType:string and contextWindowTokens:number|null; effort is string|null in current execution v2. YAML absence means inherit and null means intentional harness default; resolved HarnessSettings never contains null. All new settings edits use SettingsPatch. For task effort/context, value:null requests default and remove:true restores inheritance. Complete profiles/roles use remove:true for default and reject null. Delete the old execution row-patch translator. Use effort throughout the core instead of reasoningEffort aliases. Extend portable settings validation. projectPlanFiles and Store pinning include optional openspec/model-policy.yaml. Define settingsIdentity(settings:HarnessSettings, modelPolicy:ModelPolicySnapshot|null):string covering harness/model/effort/context/options and policy digest, null for absence. Update every identity caller to supply its approved/reserved snapshot; old digests need not match.

- [ ] Add failing parse/patch round-trip tests for type/context, inherited absence and intentional YAML null. Assert value:null writes default and remove:true restores inheritance. A same-model role's high effort/context must not reappear when applying a default-valued profile. Unsupported old formats/aliases receive regeneration guidance, not migration or inferred conversion.
- [ ] Assert model, effort, context and policy changes affect the canonical identity; task checkbox progress retains its existing exception. Do not pin prior digest values.
- [ ] Test new local and Store pin creation, policy file addition/removal, invalid policy, read from saved pin after live file changes, missing committed policy, case collisions and unsafe paths. Snapshot replay tests use only new-contract fixtures.
- [ ] Persist required modelPolicy:ModelPolicySnapshot|null on new FeatureApproval, CodeSnapshot/assignments and TaskAttempt; FeatureJob inherits the field. Persist optional TaskAttempt.taskType. Test deterministic snapshot/digest decoding, Store-v2 planningSource consistency, missing-field rejection in old state and exact copy into reservations without consulting current cwd. Keep discovery timestamps out of identities. Update state readers/writers together; no legacy fallback branches.
- [ ] Build/run these suites to see intended failures. Implement fields/inventories and update execution patch allowlists/diffs. On model change clear dependent effort/context unless the patch supplies replacements; keep same-model inheritance only. Keep policy reads from approved context, not accidental process cwd.
- [ ] Switch existing CLI/Store/dashboard execution patch senders to SettingsPatch together and update their contract tests, so this task stays testable without retaining an old payload shim. New policy commands and new UI controls remain Tasks 7/8. Assert null is accepted for task defaults but rejected for complete role/profile documents, whose default action removes the field.
- [ ] Update fixture factories to the new contract and run planning-source/feature/coordination suites. Commit `Define model policy planning and snapshot contract`.

## Task 5: Enforce policy across execution and approval paths

**Files:** Modify src/model-policy.ts, src/runner.ts, src/worker.ts, src/feature.ts, src/feature-state.ts, src/coordination.ts, src/coordination-state.ts, src/coordination-settings.ts, src/component.ts and src/harnesses/claude-stream.ts if required for observed identity. Add test/model-policy-enforcement.test.mjs; extend existing runner/feature/Store lifecycle fixtures.

**Interfaces:** Export `assertPolicyDecision(decision: PolicyDecision): void` from src/model-policy.ts, using stable codes and explanatory messages. Call the same evaluator for concrete task/role settings at preview/approval/launch and final spawn. Extend FeatureSettings roles with optional contextWindowTokens; compare context consistently when checking supplied task settings against committed resolution.

- [ ] Write failing end-to-end fake-provider cases for unmanaged launch/retry, managed implementation/review/repair, shared approval/assignment, imported workers and direct worker invocation. A deny, incompatible effort, disallowed tuple or unsupported context must reject before a worktree, terminal or process is allocated.
- [ ] Test role bypass attempts, a CLI override differing from approved context, stale approval after relevant policy edit, and a current live policy differing from pinned imported policy. Explicitly prove active attempts/resume keep saved settings and do not silently switch profiles; quiescent renewed approvals use the new policy.
- [ ] Test introducing typed/deny/profile restrictions midway through a change: completed/satisfied tasks keep historical settings without classification edits; only unfinished tasks and future roles face new eligibility checks. Completed baseline tasks without runner history receive structural parsing only and remain undispatchable. Verify a separately reopened unfinished task requires current classification/policy.
- [ ] Add observed-model tests: an allowed alias expansion is recorded separately; a known disallowed observed model preserves evidence/resources and blocks further dispatch/integration. Missing observed identity remains unknown. Block checks must not relabel a request as observed proof or terminate an uncertain process by guesswork.
- [ ] Run build/focused enforcement suites, verify failures. Implement checks using approved/pinned source selection, existing lock/authority lifecycle and Task 1 adapter validation. Ensure policy decisions are rechecked at actual allocation/spawn after a preview, not only in UI.
- [ ] Update settings equality at every approval/assignment/import boundary, including portable decoders and role input checks. Keep resolved settings separate from explanation timestamps/labels. Reject unsupported pre-change records without rewriting them.
- [ ] Run focused suites plus runner, feature, harness-lifecycle and Store execution tests. Commit `Enforce model policy at execution boundaries`.

## Task 6: Add guarded policy and guidance editing services

**Files:** Create src/model-policy-settings.ts, src/planning-rules-settings.ts and test/model-policy-settings.test.mjs. Modify src/settings-types.ts, src/settings-document.ts, src/store-settings.ts, src/store-settings-guards.ts and existing mutation helpers only as needed. Add test/planning-rules-settings.test.mjs.

**Interfaces:** Introduce `PlanningProjectSelection = {kind:"local"; root:string} | {kind:"store"; storeRoot:string; componentId?:string}` outside existing SettingsSelection. `readModelPolicySettings(selection): SettingsDocument`; `editModelPolicySettings({selection,patch,confirm?}): SettingsPreview`. Store settings gains model-policy kind backed by the same service. `createPlanningSupplement({selection,harness,content,confirm?}): SettingsPreview` exclusively creates the fixed recommended project path. Add `editPlanningRulesPointer({selection,harness,path:string|null,confirm?}): SettingsPreview` using runnerSettingsPatch and scope guards; Store delegates to its existing runner edit and local permits only this planningRules pointer field. Pointer publication stays a separate reviewed save.

- [ ] Add failing tests for read-without-create, exclusive policy creation, typed nested patches/collections, referenced deletion/rename, denied retained profile diagnostic, invalid YAML, comment/CRLF preservation and exact-selector list behavior. A changed list updates only the selected collection; unknown patch paths are rejected.
- [ ] Test stale policy/source/HEAD/authority after preview, concurrent new-file publication, component scope separation, redirected/hardlinked files, pending Store operations and imported/delegated local mutation rejection. Reuse existing mutation locks; do not invent a dashboard-only write path.
- [ ] Test supplement creation and follow-up pointer save independently: no overwrite; pointer failure leaves a visible inactive file; retry inspects it; remove-pointer retains content; no package-bundled rule writes.
- [ ] Run build and service suites to see failures. Implement fresh preview tokens over source bytes/absence, policy digest, selected scope, relevant authority and patch. Apply re-resolves targets and rechecks immediately before publication. Avoid initializing projects on read.
- [ ] Run service tests and existing store-settings concurrency/acceptance suites. Commit `Edit model policies and planning supplements safely`.

## Task 7: Expose policy checks and recommendations through CLI

**Files:** Create src/model-policy-cli.ts and test/model-policy-cli.test.mjs; modify src/cli.ts and src/execution-settings.ts; extend test/execution-settings.test.mjs.

**Interfaces:** Export `modelPolicyCommand(args: string[], cwd: string): Promise<unknown>` and `recommendModelsCommand(args: string[], cwd: string): Promise<unknown>`; cli.ts owns formatting/error exit conventions. Implement exactly the command forms in the design. planning-rules/catalog JSON uses one normalized policy/context response; update all consumers together. Execution and role edit transports use SettingsPatch directly, with no old payload aliases.

- [ ] Add failing CLI tests for local vs Store/component vs pinned inspection, read/preview/confirm/check, unknown harness/flags, invalid policies, stable diagnostic codes and nonzero exit on invalid check. Confirm read/recommend/check create no files and launch no model inference.
- [ ] Assert recommend-models returns per-task, role and planning decisions; an unclassified typed task gets missing-task-type. Applying a profile is an execution/role patch, not a mutation hidden inside recommendation. Verify default effort/context clear behavior and complete bulk patches.
- [ ] Run build and CLI suites; implement dispatch using Tasks 3/6. Surface rule/profile IDs and sources, current/pinned scope, discovered vs declared capacity and verification status. Never print credentials, full provider config or unsanitized terminal controls.
- [ ] Exercise real executable entry with model-policy/recommend-models --json in disposable fake-provider repositories and execution-settings --dry-run. Confirm malformed policy cannot be bypassed through validate or a direct CLI task edit.
- [ ] Run focused CLI and existing dashboard CLI/catalog tests. Commit `Expose model policy checks and recommendations`.

## Task 8: Ship the dedicated Planning & Models dashboard page

**Files:** Create src/dashboard-planning.tsx and test/dashboard-planning.test.mjs. Modify src/dashboard-ui.tsx, src/dashboard-settings.tsx, src/dashboard-actions.ts, src/dashboard-action-runner.ts, src/dashboard-catalog.ts, src/dashboard-reader.ts, src/dashboard-types.ts and src/dashboard-view.ts. Extend dashboard catalog/actions/settings/acceptance tests.

**Interfaces:** Add "Planning" to DashboardView/dashboardViews in src/dashboard-view.ts, rendered by `DashboardPlanningPage` from src/dashboard-planning.tsx with title "Planning & Models". The page consumes explicit PlanningProjectSelection, current/pinned source and existing action callbacks; no file mutation from render/input handlers. Use model-policy CLI/services for read/preview/apply. Extend task/role drafts with type/context; cache decisions by project/harness/policy digest in addition to existing catalog scope.

- [ ] Write failing Ink interaction tests at 40/80/140 columns: from Overview open the top-level Planning page through main navigation; no Store/task/change selection is required. Check scope/harness selectors, summary counts, empty states and read-only pinned values. Verify Project actions and Store links deep-link to this same page.
- [ ] Test the complete page journey for both Codex and Claude: choose local or shared/component scope, inspect/edit guidance, add/rename an offline model, change declared capacity and supported runtime context/effort, edit allow/deny lists, create profiles and task mappings, choose task/role settings, inspect explanations, preview/cancel/save and refresh persisted values. No requested control may require leaving the dashboard for a CLI command.
- [ ] Test blocked entries inspectable but unselectable, deny over allow, empty allowlist, unknown support labels, context override unsupported reason, planning advice label, dropdown/manual parity and preserved saved selector. Do not let blocked saved entries become selectable through catalogEntries fallback.
- [ ] Test classify/filter/select unfinished tasks, bulk apply complete profile tuples, individual override with explain-selection, context/default clearing and role choices. Show cross-harness review/repair independently; implementation harness remains change-wide. Completed tasks remain inspect-only.
- [ ] Test drafts survive collector refresh and stale conflict, Escape preserves source bytes, fresh token is used, double-save blocked, typed shortcut letters don't navigate, scope changes don't leak drafts/catalogs, source changes discard old decisions and saving never launches/approves.
- [ ] Run build and focused UI suites, verify intended failures. Implement the dedicated page with its summary and five sections using existing editors/layout primitives. Keep policy-specific UI out of the already large dashboard-settings.tsx. Ensure narrow layouts retain access to every section/field rather than hiding controls.
- [ ] Run existing dashboard settings/actions/catalog/coordination/UI suites plus new acceptance. Perform the manual terminal checklist in docs/dashboard-guide.md for local and Store scopes. Commit `Manage planning rules and model mappings in dashboard`.

## Task 9: Update workflows and complete release verification

**Files:** Modify skills/openspec-runner-plan/SKILL.md, harnesses/codex/planning-rules.md, harnesses/claude/planning-rules.md, README.md, docs/dashboard-guide.md, docs/user-guide.md, docs/README.md and docs/MODEL_DISCOVERY_VERIFICATION.md. Add examples under docs/examples and dated verification evidence. Extend test/live/model-discovery.mjs or add a bounded opt-in live policy driver rather than changing default tests to paid inference.

**Interfaces:** Planning workflow reads rules/catalog/policy, supplies explicit task classifications, presents per-task/role tuples and rationale, materializes execution v2 before approval. Documentation matches actual CLI/schema; placeholders are labeled and never used as shipped defaults.

- [ ] Add checked examples for open vs allowlist, deny precedence, Claude intentional default effort, Codex explicit effort, task mapping, context override vs declared capacity, missing-catalog manual selection, local and Store/component paths, and editing a previously approved plan.
- [ ] Run focused example/CLI contract tests. Update bundled prose to defer to project restrictions and current capabilities; remove any implication that a hardcoded model alias/effort is always available. Leave Copilot rules/workflows unchanged.
- [ ] Run `pnpm test` on supported Windows/Linux environments; classify actual failures with evidence and fix regressions. Run `pnpm pack --dry-run` and affected CLI --json/--dry-run examples. Required result: all applicable automated checks pass, with platform skips explicitly recorded.
- [ ] Run opt-in bounded Codex/Claude initial launch and resume on disposable tasks under an allowed tuple; test a denied selector without dispatch; record requested/observed model and available effort/context evidence. Ensure processes are cleaned up. Unsupported provider context paths are tested as explicit errors, not falsely marked successful.
- [ ] Verify current-contract snapshot/import replay and existing Copilot behavior with updated fixtures; verify policy/guide assets ship in package. Test that unsupported prior state gives regeneration/reapproval guidance. Record aliases/provider-internal routing limits and that policy edits do not stop active approved work.
- [ ] Commit `Document and verify dashboard model policy`. Hand over behavior, verification, provider limitations and the breaking contract/regeneration requirement for review; do not auto-merge, publish or begin unrelated cleanup.

## Dependency order and completion criteria

Execute 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9. Tasks 4/5 carry the persisted-state
and approval risk and deserve focused review before dashboard rollout. Do not ship
the new selector UI before CLI/runtime enforcement is available.

Complete means a user can open the top-level Planning & Models page and inspect/edit
guidance, configure model/effort/context, maintain access lists, define/review/apply
task mappings and role settings, and understand why a choice is allowed or blocked
without leaving the dashboard. Equivalent CLI operations exist. All enforcement paths
agree, current-contract state stays pinned/replayable, unsupported prior state fails
clearly, and no save implicitly approves or launches.

This plan deliberately defers automatic routing/escalation, spend tracking,
organization-wide policy, controlling interactive planning sessions and Copilot.
