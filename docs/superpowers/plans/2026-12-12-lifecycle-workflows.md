# Create, Apply and Archive workflows implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Connect all six built-in hooks to planning, implementation and archival across local and coordinated changes.

**Architecture:** Drive the plan 04 queue from the session that owns each change. Attach pending work to durable operation facts and keep upstream archive moves inside existing transactions.

**Tech Stack:** Node.js 22.13+, strict TypeScript ESM, pnpm, YAML, node:test and the existing React/Ink UI where applicable.

**Spec:** [Adoption design](../specs/2026-12-12-openspec-adoption-design.md). Read the shared rules and rollback section before starting.

**Sequence** · P0 · [Roadmap](2026-12-12-openspec-roadmap.md) · Requires [04 · Lifecycle decisions, history and recovery](2026-12-12-lifecycle-receipts.md)

## Global Constraints

- Preview is observational. Do not create a queue until an authorized operation starts. Capture both hook lists at that point.
- Leave task workers, reviewers and repair agents free of change-level actions. Preserve existing confirmation, permission, review and publication boundaries.
- Keep published records and legacy defaults readable. Use temporary Git repositories, isolated configuration and fake providers for tests.

## Review Focus

- Creation can fail after a before action or pause before the first artifact.
- Two simultaneous launch batches can target one Apply session.
- Existing all_done work can be revisited without an implementation edit.
- Canonical acceptance can lag several local worker integrations.
- An archive can move successfully before an interruption or a declined suggestion.

---

## Contracts and file ownership

Create `src/lifecycle-workflow.ts` to join the operation identity, approved snapshot and plan 04 receipts. Use `src/lifecycle-cli.ts` for explicit coordinator steps. Return a structured pause with no prompt on stdout in JSON mode. Preserve existing no-action output and exit behavior.

```ts
type Checkpoint = "before" | "completed";
type WorkflowKind = "create" | "apply" | "archive";
type Gate = { status:"clear" } | { status:"pending"; operationId:string; key:ActionKey; next:string };
```

A pending gate blocks only the relevant next transition. Exit 1 with a structured next command if the requested mutation did not run. After an irreversible success, return success with a pending follow-up and expose it on status. Never tell an operator to rerun an already completed command. Keep the plan 01 unsupported guard on each pathway until its tests pass.

### Pause and restart boundaries

The [upstream CLI contract](https://openspec.dev/docs/cli) distinguishes an unavailable instruction read from a returned lifecycle error. Use plan 01's stricter read policy for already approved instructions. Freeze the list on the initial read. A fresh read can verify it before a later authorized mutation, but can never replace it in an interrupted operation.

| Condition | Required result |
|---|---|
| Missing creation skill, cancellation or failed creation | Preserve prior work, omit create-completed on failure and give the operator a concrete next step |
| Apply blocked, paused, or already complete | Blocked runs neither queue. Paused retains pending work. A deliberate new all-done operation uses completed only |
| Archive cancelled or a destination collision is known | Skip both hooks for the affected target. Check for collisions before the first external action |
| Move succeeded without a spec sync | Release completed actions once the move and its exact scope are verified |
| A command did work before the agent disconnected | Reconstruct from durable evidence or require inspection. Never use a missing response as permission to retry |

**Coordinated archive protocol.** The current `coordinationOperation` marks its journal complete on normal return. Returning a pending action as if it were a successful result would prematurely close that operation. Add an explicit paused outcome that saves the next target and checkpoint, leaves `completed` false and releases all locks. While paused, route action records through the owning journal's existing `write` path, updating its expected HEAD. Do not start a competing transaction or relax the global pending-operation guard. Re-enter with the immutable original operation input, separately checking the latest receipt revision and owner. Reject unrelated intervening commits. Emit `operation-finished` only when all targets and required decisions are resolved.

For local archival, the existing `produced` marker is saved before tree comparison. Persist the verified tree and archive path before releasing completed actions. On resume compare both against the saved result before committing. In coordinated v2 operations preserve the existing chained base for each subsequent target. Permit evidence-only action reports while paused. Keep changes to canonical artifacts outside these action reports.

### Task 1 · Create a change through the planning session

**Files** · create `src/lifecycle-workflow.ts`, `src/lifecycle-cli.ts`, `skills/openspec-runner-plan/SKILL.md`, `src/cli.ts`. Test in `test/lifecycle-create.test.mjs`, `test/lifecycle-cli.test.mjs`.

**Interfaces** · `beginWorkflow(owner:LifecycleOwner, kind:WorkflowKind, operationId:string, input:OperationInstructions): Gate` and `checkpoint(owner:LifecycleOwner, operationId:string, at:Checkpoint): Gate`. Expose `lifecycle start CHANGE --kind create|apply --operation ID` and `lifecycle advance CHANGE --operation ID` using plan 04 preview and confirmation conventions.

- [ ] Add the regression case **creation failure cannot trigger completion or artifact writes**. Assert the following against the fixture result.

```js
assert.deepEqual(failed.hooks, ["change.create.before"]);
assert.equal(paused.artifactWrites, 0);
assert.equal(resumed.createCalls, 1);
assert.equal(missingSkill.fallbackCalls, 0);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/lifecycle-create.test.mjs test/lifecycle-cli.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Resolve create instructions before the directory exists, including an explicit supported preset or schema selection. Store both ordered action lists in protected operation evidence. Use a planned change identity for creation. Never infer success from an existing directory alone. Record the creation outcome and verify status identity before releasing completed actions.
- [ ] Update planning skill instructions to use the installed upstream workflow, handle missing skills explicitly and resume an already-created change at its next artifact. Preserve existing progress and do not repeat actions already handled by an upstream session. Test unknown creation outcome, no-action legacy creation and suggestions before the first artifact.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/lifecycle-workflow.ts src/lifecycle-cli.ts skills/openspec-runner-plan/SKILL.md src/cli.ts test/lifecycle-create.test.mjs test/lifecycle-cli.test.mjs
git commit -m "Coordinate creation actions before planning artifacts"
```

### Task 2 · Route Apply once per operation

**Files** · `src/lifecycle-workflow.ts`, `src/runner.ts`, `src/feature.ts`, `src/feature-state.ts`, `src/coordination.ts`, `src/component.ts`, `src/cli.ts`, `src/linked-cli.ts`, `skills/openspec-runner-coordinate/SKILL.md`, `skills/openspec-runner-implement/SKILL.md`, `skills/openspec-runner-component/SKILL.md`. Test in `test/lifecycle-apply.test.mjs`, `test/runner.test.mjs`, `test/store-execution.test.mjs`.

**Interfaces** · `applyGate(owner:LifecycleOwner, change:string, digest:string, state:"ready"|"all_done"): Gate`. Persist an active operation reference scoped to the current approval or unmanaged execution identity. Expose it in status and assignment import evidence.

- [ ] Add the regression case **parallel batches and retries share an approved Apply start**. Assert the following against the fixture result.

```js
assert.equal(beforeClaims.length, 1);
assert.equal(workerActionCount, 0);
assert.equal(afterLocalStoreIntegration.completed, false);
assert.equal(afterCanonicalAcceptance.completed, true);
assert.equal(allDone.beforeClaims, 0);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/lifecycle-apply.test.mjs test/runner.test.mjs test/store-execution.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Open Apply at explicit start or deliberate resume with a fresh ID. Join the current ID on additional batches, retry and crash recovery. Validate approval and snapshot before a before-action and again before allocating worktrees. A required decision returns to the coordinator. Prevent direct launch or worker bypass, including manual backend paths.
- [ ] For coordinated components publish the before receipt against the approved component before assignment release. Imported workers require that evidence. Mark completion from local integrated checkboxes, v1 accepted task evidence, v2 canonical acceptance or shared milestone updates as appropriate. Do not run before on `all_done`. Handle completion-only lists and no-action paths.
- [ ] Derive missing pending completions after an interruption from recorded integration or acceptance facts. Test blocked and paused Apply, coordinator replacement, reapproval, deliberate fresh start, partial batch failure and rollback of integration. Store the action handoff separately from worker prompts.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/lifecycle-workflow.ts src/runner.ts src/feature.ts src/feature-state.ts src/coordination.ts src/component.ts src/cli.ts src/linked-cli.ts skills/openspec-runner-coordinate/SKILL.md skills/openspec-runner-implement/SKILL.md skills/openspec-runner-component/SKILL.md test/lifecycle-apply.test.mjs test/runner.test.mjs test/store-execution.test.mjs
git commit -m "Coordinate Apply across batches and Store assignments"
```

### Task 3 · Preserve archive transactions and recovery

**Files** · `src/lifecycle-workflow.ts`, `src/feature.ts`, `src/feature-state.ts`, `src/coordination.ts`, `src/coordination-archive.ts`, `src/coordination-operation.ts`, `src/linked-cli.ts`, `skills/openspec-runner-coordinate/SKILL.md`, `docs/team-workflow-reference.md`. Test in `test/lifecycle-archive.test.mjs`, `test/feature.test.mjs`, `test/store-archive.test.mjs`.

**Interfaces** · `archiveGate(owner:LifecycleOwner, targetId:string, operationId:string, at:Checkpoint): Gate`. Add optional frozen operation and target IDs to local archive state and coordinated target receipts.

- [ ] Add the regression case **post-move interruption preserves the receipt and never repeats archive**. Assert the following against the fixture result.

```js
assert.equal(beforeApproval.actions, 0);
assert.equal(archiveCallsPerTarget.get("api"), 1);
assert.equal(afterRestart.pendingHook, "change.archive.completed");
assert.equal(afterDecline.delivered, false);
assert.equal(collision.hooks.length, 0);
assert.equal(pausedJournal.completed, false);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/lifecycle-archive.test.mjs test/feature.test.mjs test/store-archive.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Read archive instructions in each selected project while the active change exists. Validate digest and arguments before the first write. Route before only after approval and before sync or move. Resume the same target after consent, revalidating target tree, token and current authority. A foreign HEAD invalidates the preview. Account explicitly for intervening coordinator receipt commits.
- [ ] Record the verified moved tree before releasing completed actions. Reuse local `produced` and coordinated `produced` evidence. Suspend outside locks without changing the existing ambiguous `running` recovery rule. Never mutate approved archive bytes through an action. Preserve delivery as a distinct event.
- [ ] Test cancellation, preflight collision, a move without sync, paused journal restart, foreign HEAD, failed command, interruption before and after a move, changed checkout, multiple targets with a partial failure, declined completed action, pending post-action after commit and missing upstream skill. Remove the temporary nonempty-action guard only for proved paths. Document pending and recovery commands.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/lifecycle-workflow.ts src/feature.ts src/feature-state.ts src/coordination.ts src/coordination-archive.ts src/coordination-operation.ts src/linked-cli.ts skills/openspec-runner-coordinate/SKILL.md docs/team-workflow-reference.md test/lifecycle-archive.test.mjs test/feature.test.mjs test/store-archive.test.mjs
git commit -m "Resume archive actions from durable target evidence"
```

## Acceptance

Run a full local and a linked fixture with two workers and one rejected suggestion. Inspect `node bin/openspec-runner.js lifecycle history demo --json`, `feature status demo --json` and coordinated archive inspection. Require one before action per intended operation, completion only after its durable event and zero duplicate moves. Rerun `test/store-only-multi-repo.test.mjs` through the test helper.

Run `pnpm test` before submission. Record the command, OS, CLI version, pass/fail/skip counts and any unverified platform in the review. Follow the [roadmap release checks](2026-12-12-openspec-roadmap.md#release-checks).
