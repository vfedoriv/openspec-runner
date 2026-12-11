# Copilot CLI Model Policy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Implementation is not authorized in this documentation chat.

**Goal:** Extend the existing Planning & Models controls and runner policy to explicit Copilot CLI model, effort and context-tier choices.

**Architecture:** Extend existing policy/settings types and guarded lifecycle boundaries; retain Copilot process/hook execution unless the evidence gate proves a narrower change necessary. Keep numeric capacity separate from Copilot tier requests and bind concrete approved tuples to existing snapshots and Store pins.

**Tech Stack:** Strict TypeScript ESM, Node.js >=22.13, pnpm, yaml, React/Ink, node:test; installed Copilot CLI 1.0.116 and optional SDK 2.0.1 evidence, not universal compatibility floors.

**Spec:** [Copilot CLI design](../specs/2026-12-11-copilot-cli-model-policy-design.md). Read alongside [existing design](../specs/2026-12-05-planning-model-policy-design.md) and [existing plan](2026-12-05-planning-model-policy.md).

## Global Constraints

- Node.js 22.13 or newer is required; introduce no runtime dependency for this work.
- Support `copilot` only; `copilot-vscode` is excluded.
- Model selectors are opaque, case-sensitive invocation strings; deny wins.
- No automatic provider inference, model/effort/context fallback, task classification, escalation or global configuration saves.
- Preserve existing numeric context semantics for Codex/Claude; no gratuitous snapshot/identity churn.
- Preserve one implementation harness per change and existing hook/session/lifecycle protection.
- Missing metadata remains unknown; no claim of internal-subagent enforcement.
- Explicit `auto` selection is rejected initially; no fallback.
- Saving settings never approves, starts or commits work.
- Run build and changed focused tests only; no full Windows/WSL/bootstrap/native unrelated suite. The user's explicit restriction overrides the repository's blanket pnpm test requirement.
- Execution is NEWCHAT, root orchestrating/reviewing and task/review subagents using `gpt-6.1-sol` at `low`, as requested. No further agents during documentation. Each implementation task needs root review before the next task.

## Review Focus

1. A profile omitting tier must clear same-model role inheritance via null, while remove:true restores it (Tasks 2–3).
2. A numeric Copilot override hidden in an imported snapshot or role must fail before allocation (Tasks 3–4).
3. Missing/stale model metadata must not become fabricated effort/tier support or erase a manual selector (Tasks 1, 4).
4. Resume must use pinned approved tuples despite edited defaults/policy and must not silently re-enable routing (Tasks 1, 3–4).
5. Cross-component capability caches and observed/requested confusion must not permit a denied selector or stale preview (Tasks 4–5).

## File responsibility map

| Files | Responsibility |
|---|---|
| New docs/verification/2026-12-11-copilot-model-policy-capabilities.md | Sanitized evidence and routing/observability go/no-go decision |
| src/harnesses/types.ts, src/model-policy-types.ts | Shared tier, policy harness and capability interfaces |
| src/harnesses/copilot-model-probe.ts, copilot.ts, copilot-settings.ts | SDK normalization, capability validation, exact initial/resume request |
| src/model-policy.ts, model-catalog.ts, model-policy-settings.ts | Strict schema, evaluator, catalog provenance and policy typed patches |
| src/plan.ts, execution-settings.ts, feature.ts, feature-state.ts | Assignment/role resolution, patches and approved tuple identity |
| src/coordination-state.ts, coordination-settings.ts, coordination.ts, component.ts | Portable snapshots, role edits, assignment/import checks |
| src/model-policy-enforcement.ts, runner.ts, worker.ts, harnesses/copilot-supervisor.ts | Preflight, reservation/resume and durable observed policy evidence |
| src/model-policy-cli.ts, cli.ts, planning-rules-settings.ts | Public JSON/guidance/editor parity |
| src/planning-choice.ts, src/dashboard-planning.tsx, dashboard-planning-forms.ts, dashboard-planning-reader.ts, dashboard-planning-transport.ts | Copilot controls, explanations, profile application and scoped fingerprints |
| README.md, harnesses/copilot/planning-rules.md, skills/openspec-runner-plan/SKILL.md | User/planner contract and limits |
| New test/copilot-model-policy-capabilities.test.mjs, test/copilot-model-policy.test.mjs, test/copilot-model-policy-state.test.mjs, test/copilot-model-policy-enforcement.test.mjs | Focused new behavior fixtures; reuse existing temporary repositories/fake provider helpers |
| Existing test/copilot-config.test.mjs, copilot-model-discovery.test.mjs, model-policy-cli.test.mjs, dashboard-planning*.test.mjs | Changed adapter, CLI and UI behavior regression assertions |

Do not edit generated dist. Inventory existing generic pin/fingerprint and snapshot codecs before changing them; extend actual allowlists, not duplicate services.

## Task 1: Establish capability, routing and observation gates

**Files:** Create verification document and test/copilot-model-policy-capabilities.test.mjs; modify src/harnesses/copilot-model-probe.ts, src/harnesses/copilot.ts, src/harnesses/types.ts and test/copilot-model-discovery.test.mjs only for demonstrated metadata normalization.

**Interfaces:** Produce `CopilotContextTier = "default" | "long_context"`; `HarnessCapabilities.contextTier?: {status:"unsupported"|"supported"|"conditional"; tiers:CopilotContextTier[]; reason:string}`. Produce a documented adapter-owned routing control decision (exact argv/session option, initial/resume applicability, or blocker), and observation field/event mapping. `copilotCapabilities(cwd?: string): Promise<HarnessCapabilities>` remains read-only. Discovery emits normalized safe known fields only, with missing fields absent.

- [ ] Timebox installed help/types and prompt-free SDK metadata inspection to 60 minutes. Record CLI/SDK versions, exact sanitized metadata keys, effort/tier applicability and cleanup. Verify per-session/per-invocation autonomous routing control without global config writes. Investigate observation sources on current hooks/process transport first.
- [ ] Stop for root review if routing/observability cannot establish a needed guarantee. Write a clear blocker/coverage boundary; do not implement a guessed option or promise internal-subagent coverage. Ordinary parent-request policy may proceed with root-reviewed, visible parent-only coverage even if internal models are unobservable; do not block it solely for missing internal observations. Only a strict all-agent guarantee requires enforceable routing disabling/configuration. Obtain explicit boundary review before dependent implementation. Optional SDK execution transport changes need proof and a concrete addendum, not an automatic rewrite.
- [ ] RED: write fake-provider tests named `Copilot metadata preserves only verified capability fields`, `missing metadata remains unknown`, and `routing control applies to initial and resume or blocks`. Assert an SDK unknown property/secret is absent from output; a missing effort list is undefined; no prompt/session is created; provider config bytes are unchanged. Pin routing flag assertions to evidence from the prior step.
- [ ] Run `pnpm run build` then `node test/helpers/run-tests.mjs test/copilot-model-policy-capabilities.test.mjs test/copilot-model-discovery.test.mjs`; confirm RED reflects missing normalization, not auth/setup failure.
- [ ] GREEN: implement only the proven allowlisted metadata and capability detection. Retain 15-second discovery timeout, signals, fixed-code failures, cleanup and non-exhaustive catalog behavior. Record unavailable observations explicitly.
- [ ] Re-run that exact command; root reviews evidence, unknown semantics and scope before committing `Define Copilot CLI policy capabilities` with this task's files only.

## Task 2: Extend strict policy and complete tuples

**Files:** src/model-policy-types.ts, src/model-policy.ts, src/model-policy-settings.ts, src/model-catalog.ts; new test/copilot-model-policy.test.mjs.

**Interfaces:** Export `PolicyHarness = "codex" | "claude" | "copilot"`. Extend `ModelChoice` and `ModelProfile` with `contextTier?: CopilotContextTier`; `ModelCapability` with `contextTiers?: CopilotContextTier[]`; `ModelCapabilitySnapshot` with `contextTierOverrideSupported?: boolean`. Keep existing `parseModelPolicy(text:string):ModelPolicy`, `evaluateModelPolicy(input:PolicyEvaluationInput):PolicyDecision`, `materializeProfile(policy:ModelPolicy,harness:PolicyHarness,profileId:string):ModelChoice`; update fieldSources/equality to include tier. Use existing `invalid-choice`, `unsupported-context-override`, `unsupported-effort` diagnostics with field `contextTier` where applicable.

- [ ] RED: add table cases for Copilot access/role/typed rule intersection, deny wins, exact `ModelX` versus `modelx`, auto rejection, profile tuple equality including tier, default omission versus explicit `default`, unknown metadata and fresh model-dependent effort/tier incompatibility. Test numeric Copilot, tier on Codex/Claude/VS Code, both context dimensions, invalid tiers and null profile values fail parsing/evaluation as appropriate.
- [ ] Pin assertions: `materializeProfile(policy,"copilot","careful").contextTier === "long_context"`; a default profile has no own tier field; a denied selector yields `allowed === false`; unavailable catalog yields `verification === "unverified"` for otherwise eligible explicit choices. Manual label/capacity cannot certify capability or change selector.
- [ ] Run build and `node test/helpers/run-tests.mjs test/copilot-model-policy.test.mjs`; verify RED.
- [ ] GREEN: extend strict harness/path allowlists and pure evaluator; normalize only Task 1 metadata into catalog fields. Preserve saved/configured models offline, provenance and discovered-vs-declared capacity. Reject numeric overrides without discovery. Do not add aliases or model-name heuristics.
- [ ] Repeat focused command; root reviews complete tuple and capability distinctions. Commit `Extend model policy to Copilot CLI` with explicit task file paths.

## Task 3: Carry tier through patches, approval and portable state

**Files:** src/harnesses/types.ts, src/harnesses/copilot-settings.ts, src/plan.ts, src/execution-settings.ts, src/feature.ts, src/feature-state.ts, src/coordination-state.ts, src/coordination-settings.ts, src/coordination.ts, src/component.ts; new test/copilot-model-policy-state.test.mjs and changed test/copilot-config.test.mjs.

**Interfaces:** `Assignment.contextTier?: CopilotContextTier | null`, `HarnessSettings.contextTier?: CopilotContextTier`; role input contextTier is optional/non-null. Keep `resolveCopilotSettings(id,assignment,inherited?,config?):HarnessSettings` and `settingsIdentity(settings,modelPolicy):string`; distinguish explicit default from omission. Existing SettingsPatch gains contextTier paths; null task writes default, remove restores inheritance. Resolved validators reject cross-harness dimensions.

- [ ] RED: test absent task tier inherits same model/harness; null removes inherited tier; explicit `default` remains explicit; different-model inheritance clears effort/tier; numeric inherited Copilot override rejects. Assert resolved settings never contain null. VS Code retains unsupported effort/tier behavior.
- [ ] RED: exercise task/role typed patch, model/harness switch clearing both context dimensions, and complete profile application: omitted role/profile tier clears by omission in complete role settings; only task application writes null. Round-trip tier through feature approval, task/role reservation, coordination assignment/import and attempt snapshots. Assert tier-only change alters identity while unchanged Codex/Claude tuple retains its baseline identity. Pinned policy/tuple remains unchanged after defaults/catalog refresh; imported mutation is refused and stale preview retains draft.
- [ ] Run build and `node test/helpers/run-tests.mjs test/copilot-model-policy-state.test.mjs test/copilot-config.test.mjs`; verify RED.
- [ ] GREEN: thread tier through the listed codecs/validators and actual existing generic snapshot consumers. Extend settingsIdentity only when tier is present. Validate context mutual exclusion before state allocation, including direct decoded state. Confirm policy file is already part of generic inventories/pins and extend only an actual harness exclusion if found.
- [ ] Repeat focused command; root reviews serialization, identity and authority boundaries. Commit `Persist approved Copilot context tiers` with explicit task paths.

## Task 4: Enforce approved initial/resume requests and evidence

**Files:** src/harnesses/copilot.ts, src/harnesses/copilot-settings.ts, src/model-policy-enforcement.ts, src/runner.ts, src/worker.ts, src/harnesses/copilot-supervisor.ts; new test/copilot-model-policy-enforcement.test.mjs.

**Interfaces:** Existing `initialInvocation`, `resumeInvocation`, `validateModelSettings`, `assertSettingsPolicy`, `evaluatePlanPolicy`, `createPolicyPreflight`, `assertObservedModelPolicy` include copilot. Adapter emits `--reasoning-effort VALUE` and `--context VALUE` only when explicit, plus proven routing control from Task 1. Use existing observedModel and violation snapshot; if Task 1 supplies safe observations, add optional `observedEffort?:string` and `observedContextTier?:CopilotContextTier` to settings and affected strict codecs, never identity inputs. Missing observation stays absent.

- [ ] RED: fake initial/resume argv matches approved explicit effort/tier exactly once; omission sends neither flag, explicit default sends `--context default`; unknown model effort remains unverified, known incompatibility rejects; missing CLI flags and unsafe routing conditions reject before allocation/spawn. Assert no global file changed.
- [ ] RED: cover direct worker, implementation/review/repair approval and resume bypass paths; pinned denied selector, auto and numeric context reject before provider calls. Mutating defaults after approval never changes resume argv. A known observed denied selector records durable violation and blocks integration/resume without discarding resources. No event must fabricate observed values from request or session registration.
- [ ] Run build and `node test/helpers/run-tests.mjs test/copilot-model-policy-enforcement.test.mjs`; verify RED.
- [ ] GREEN: remove Copilot-specific enforcement bypasses, extend operation-scoped preflight normalization, and validate every tuple even when a provider capability probe is cached. Reuse hooks/session registration/stop protections. Wire observations only through proven safe sources; show unknown coverage otherwise. Never enable a transport rewrite in this task by inference.
- [ ] Repeat focused command; root reviews refusal timing, exact resume, resource retention and observation limits. Commit `Enforce Copilot policy at launch and resume` with explicit task paths.

## Task 5: Expose CLI and Planning & Models controls

**Files:** src/model-policy-cli.ts, src/cli.ts, src/planning-rules-settings.ts, src/planning-choice.ts, src/dashboard-planning.tsx, src/dashboard-planning-forms.ts, src/dashboard-planning-reader.ts, src/dashboard-planning-transport.ts; test/model-policy-cli.test.mjs, test/dashboard-planning.test.mjs, test/dashboard-planning-interaction.test.mjs, test/dashboard-planning-review.test.mjs (change only cases directly needed).

**Interfaces:** `planningCommand(scope,harness:PolicyHarness,request)` supports Copilot. `planningProfilePatch(ids,profile):SettingsPatch` includes tier and null for omitted task dimensions. `planningChoiceAllowed`/`planningExplain` use PolicyHarness; `resolvePlanningTaskChoice` in src/planning-choice.ts accepts PolicyHarness and resolves tuple-only settings/field sources without capability discovery. `planningCatalogInputs` adds Copilot selector defaults but remains limited to persisted selector-affecting inputs; excludes effort, tier, unsaved drafts and timestamps. Existing `planningDecisionKey` and preview identities include the complete tuple (tier included) and semantic capability content, without observation timestamps. CLI uses the same normalized policy/decision JSON, never a second evaluator.

- [ ] RED: CLI `model-policy --check`, `recommend-models`, catalog and guidance JSON accept Copilot and reject VS Code policy; patch dry-run/confirm retains token/authority/stale behavior. Assert fieldSources distinguish inherit/default/explicit and declared capacity is not runtime tier.
- [ ] RED: starting at Overview, select Copilot, add offline model/label/capacity, deny a model, create profile/type/rule, apply profile to unfinished tasks and future roles, edit effort/tier, inspect explanations, preview/save/refresh. Assert no approval/launch occurs; completed/pinned tasks remain read-only; model change clears dependencies; omitted profile tier clears inherited tier. Cover 40/80/140 columns using existing fixtures, not native terminal bootstrap.
- [ ] RED: changing Copilot default MODEL invalidates catalog inputs; tier/effort changes invalidate decision/preview identity only and retain catalog rows. An unchanged two-second poll and timestamp-only capability refresh retain rows/decisions; meaningful capability-content changes invalidate decisions. Cross-project/component cache does not carry evidence; stale preview retains draft. Show missing observed values as unavailable. Show routing/subagent coverage boundary from Task 1 visibly.
- [ ] Run build and `node test/helpers/run-tests.mjs test/model-policy-cli.test.mjs test/dashboard-planning.test.mjs test/dashboard-planning-interaction.test.mjs test/dashboard-planning-review.test.mjs`; verify RED.
- [ ] GREEN: extend actual hardcoded harness lists and typed forms/transport, tier picker and model-specific effort evidence. Keep numeric capacity metadata and runtime tiers visually distinct; use existing publication safeguards. Preserve the prior catalog-retention fix: invalidate catalog evidence only for changed selector-affecting scope inputs, and invalidate decisions separately for changed tier/effort or semantic capability content.
- [ ] Repeat focused command. Exercise affected CLI fixture with `--json` and `--dry-run`; root reviews user journey and no implicit approval. Commit `Expose Copilot Planning and Models controls` with explicit task paths.

## Task 6: Document contract and focused final review

**Files:** README.md, harnesses/copilot/planning-rules.md, skills/openspec-runner-plan/SKILL.md; the capability evidence document; only directly affected tests for any correction.

**Interfaces:** Documentation reflects the shipped normalized JSON/settings and verified routing/observation boundary; no new runtime interfaces.

- [ ] Add/update focused documentation/example assertions in test/copilot-model-policy.test.mjs: Copilot example parses with tier, forbidden numeric override fails, default omission differs from explicit default. Run build plus this test to establish RED if examples require missing behavior; otherwise this is verification of documentation, not artificial production changes.
- [ ] Document CLI examples, task null/remove semantics, complete profiles, explicit model requirement, model-dependent effort, tier/capacity distinction, offline evidence and retained limitations. Update Copilot planning guidance to consult policy and materialize reviewed tuples; preserve other harness instructions.
- [ ] Run `pnpm run build`, then invoke `node test/helpers/run-tests.mjs` with the explicit union of changed focused test files from Tasks 1–5. Never run it without file arguments; never run full pnpm test, WSL/native/bootstrap suites. Record exact files/results and any remaining blockers. Run affected JSON/dry-run fixture smoke only; authenticated live initial/resume remains optional and requires explicit separate authorization.
- [ ] Root reviews the complete diff against both documents, checks no VS Code extension or generated dist edits, and verifies pins/identities, role/task/direct-worker parity, cache scopes and observation claims. Fix findings with focused RED/GREEN cycles. Commit documentation/corrections with explicit paths and subject `Document Copilot model policy controls`.
- [ ] Report commits, checks, evidence limits and any explicit review gates still unresolved. Do not merge/push or create a new chat unless separately asked.

## Self-review record

Documentation self-review completed: schema/evaluator map to Task 2; inheritance/identity/pins/codecs to Task 3; routing/metadata evidence to Task 1; lifecycle enforcement and observations to Task 4; CLI/UI/guidance/publication/cache to Task 5; documentation and scoped final verification to Task 6. All five Review Focus conditions have explicit owning tests. Type names and optional/null semantics are consistent across tasks. Root-review corrections were rechecked: planningCatalogInputs and planningDecisionKey name real seams; planning-choice.ts owns tuple-only resolution; selector catalog invalidation is separate from tier/effort/semantic-capability decision invalidation; unchanged polling retains rows. Complete role settings clear by omission and task settings alone use null. NEWCHAT starts from main local dev and creates a fresh attached worktree. Unknown SDK metadata and routing control remain deliberately gated evidence questions, not guessed transport code. Steps specify RED/GREEN commands and root review/commit gates. No implementation or live execution occurred while writing this plan.

## Copy-paste NEWCHAT handoff

```text
Implement the reviewed Copilot CLI Planning & Models extension in this repository:
E:\workspace\openspec-runner

Main local checkout: E:\workspace\openspec-runner on dev, not pushed. Implementation baseline before these documentation commits: 8ed784a; inspect the current dev HEAD/history and git status first. Create a fresh isolated worktree using superpowers:using-git-worktrees and the host rule: git worktree add under C:\Users\vital\.codex\worktrees\<name>\openspec-runner on a codex/ branch, then attach it to this chat with create_attachment. Do not reuse the old planning worktree or its scratch state. Preserve unrelated changes. Read AGENTS.md and these documents before code:
- docs/superpowers/specs/2026-12-11-copilot-cli-model-policy-design.md
- docs/superpowers/plans/2026-12-11-copilot-cli-model-policy.md
- docs/superpowers/specs/2026-12-05-planning-model-policy-design.md
- docs/superpowers/plans/2026-12-05-planning-model-policy.md

Use subagent-driven execution: root orchestrates and reviews; implementation and review subagents use gpt-6.1-sol at low reasoning. Execute one plan task at a time with RED/GREEN, review gates and coherent commits. The stage-zero routing/metadata/observation gate is mandatory; if necessary guarantees cannot be established, report the concrete blocker/coverage boundary for review before dependent changes. Do not assume SDK execution transport is required.

Scope is copilot CLI only, never copilot-vscode. No automatic provider inference, opaque-selector normalization, auto model routing, fallback or global provider saves. Preserve existing lifecycle/hooks and avoid gratuitous Codex/Claude snapshot churn. Run build and changed focused tests only; no full Windows/WSL/bootstrap/native unrelated suite. Prompt-free bounded metadata probes are authorized; optional authenticated live initial/resume needs separate explicit authorization. Do not create another chat, merge or push automatically.
```
