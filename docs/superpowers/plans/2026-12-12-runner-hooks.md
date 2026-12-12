# Runner-specific lifecycle hooks implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Offer six optional actions at runner milestones using the same decisions, permissions and recovery rules as built-in actions.

**Architecture:** Translate durable runner milestones into optional custom hooks. Reuse the coordinator queue and expose the evidence that explains why each action was offered.

**Tech Stack:** Node.js 22.13+, strict TypeScript ESM, pnpm, YAML, node:test and the existing React/Ink UI where applicable.

**Spec:** [Adoption design](../specs/2026-12-12-openspec-adoption-design.md). Read the shared rules and rollback section before starting.

**Sequence** · P1 · [Roadmap](2026-12-12-openspec-roadmap.md) · Requires [05 · Create, Apply and Archive workflows](2026-12-12-lifecycle-workflows.md)

## Global Constraints

- Enable only the six documented custom hook names for this release. Require verified lifecycle support and an explicit configured trigger.
- A failed notification cannot reverse a verified integration, override a failed review or authorize publication.
- Keep published records and legacy defaults readable. Use temporary Git repositories, isolated configuration and fake providers for tests.

## Review Focus

- Status polling and journal replay must stay inert.
- A task can report success and later exit unsuccessfully.
- An interrupted batch can commit only some tasks.
- A feature can have several review rounds before exhausting repairs.
- Shared completion, local archiving and actual delivery mean different things.

---

## Contracts and file ownership

Create `src/runner-hooks.ts` for event mapping and `src/runner-hook-source.ts` for discovery. These are proposed names. Hook identity includes the durable evidence ID, scope and approved instruction digest. Distinguish a recorded observation from an action execution.

| Suffix after `custom.runner.` | Durable fact | Stable event identity |
|---|---|---|
| `plan.approved` | Confirmed local or coordinator plan approval | Approval token or approval record ID |
| `task.failed` | Terminal failed attempt after confirmed exit | Attempt ID |
| `integration.completed` | Task integrated after successful checks and canonical integration commit | Attempt and result commit |
| `review.completed` | Valid completed review including blocking findings | Job ID or coordinated review event ID |
| `repair.exhausted` | Blocking review with no remaining rounds | Approval and final review ID |
| `delivery.completed` | Recorded final required component merge for a dependency-complete shared tuple | Feature, approval and tuple digest |

There is no inferred local delivery event. Preserve the local delivery evidence gap until the operator records an actual delivery through a supported workflow.

### Task 1 · Discover and pin optional custom actions

**Files** · create `src/runner-hook-source.ts`, `src/openspec-snapshot.ts`, `src/openspec-instructions.ts`, `src/lifecycle-cli.ts`. Test in `test/runner-hook-source.test.mjs`, `test/openspec-snapshot.test.mjs`.

**Interfaces** · `readRunnerHook(cwd:string, hook:RunnerHook, execute?:OpenSpecExecutor): Action[]` decodes `openspec lifecycle actions --at HOOK --json` with root, hook and actions. Define `RunnerHook` from the six exact names.

- [ ] Add the regression case **an empty ordered hook is distinct from a discovery failure**. Assert the following against the fixture result.

```js
assert.deepEqual(actions.map(a => a.id), ["one", "two"]);
assert.deepEqual(empty, []);
assert.throws(() => wrongRoot(), /root/);
assert.throws(() => selectedPresetError(), /preset/i);
assert.deepEqual(selectedIds, ["preset-action", "project-action"]);
assert.notEqual(edited.digest, approved.digest);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/runner-hook-source.test.mjs test/openspec-snapshot.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Probe only configured events during explicit resolution. Test CLI versions, trigger ordering, unknown hooks and wrong output shapes. Compare real project and preset lookups. On 2.4 the [CLI action listing](https://openspec.dev/docs/cli) can also return `presets[]` with name and actions or an error even on exit 0. Match only the plan 02 selected name. Prepend that preset’s actions to project actions, preserve each list’s order and reject conflicting IDs. An explicit schema opts out of preset actions. A selected preset error blocks the hook. Report unrelated preset errors as diagnostics only.
- [ ] Capture approved ordered lists as optional `runnerHooks?: Partial<Record<RunnerHook,Action[]>>` in the instruction snapshot. Omit empty maps. Make edits visible in drift checks. Expose queued action descriptions without executing them.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/runner-hook-source.ts src/openspec-snapshot.ts src/openspec-instructions.ts src/lifecycle-cli.ts test/runner-hook-source.test.mjs test/openspec-snapshot.test.mjs
git commit -m "Resolve configured runner lifecycle hooks"
```

### Task 2 · Derive and dispatch durable runner events

**Files** · create `src/runner-hooks.ts`, `src/runner.ts`, `src/feature.ts`, `src/coordination.ts`, `src/coordination-state.ts`, `src/lifecycle-workflow.ts`, `src/lifecycle-cli.ts`, `skills/openspec-runner-coordinate/SKILL.md`, `docs/team-workflow-reference.md`. Test in `test/runner-hooks.test.mjs`, `test/lifecycle-journal.test.mjs`, `test/coordination-delivery.test.mjs`.

**Interfaces** · `runnerEvents(evidence: RunnerEvidence): RunnerEvent[]` consumes local State and optional FeatureState or a CoordinationSnapshot. `RunnerEvent` includes `{hook:RunnerHook, scope:string, evidenceId:string, digest:string}`. `offerRunnerEvent(owner:LifecycleOwner, event:RunnerEvent): Gate` reuses plan 05.

- [ ] Add the regression case **event replay, interrupted integration and review retries preserve action identity**. Assert the following against the fixture result.

```js
assert.equal(duplicateClaims, 0);
assert.equal(pollingWrites, 0);
assert.deepEqual(partial.tasks, ["1.1"]);
assert.equal(localArchive.deliveryEvents, 0);
assert.equal(repairLimit.events.length, 1);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/runner-hooks.test.mjs test/lifecycle-journal.test.mjs test/coordination-delivery.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Generate stable events only after committed transitions. Include tests for all six rows, later failure after a worker report, rollback, retry, multiple reviews and a partial delivery. Derive pending events after crash from original durable facts. Never retroactively apply newly added hooks to historic records.
- [ ] Offer actions at the next coordinator boundary, outside operation locks. Order by durable event sequence then trigger index. Finish standard actions for the same transition first. Preserve pending work on interrupted consent. Verify direct worker paths never initiate external actions. Document a `suggest` review-summary example.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/runner-hooks.ts src/runner.ts src/feature.ts src/coordination.ts src/coordination-state.ts src/lifecycle-workflow.ts src/lifecycle-cli.ts skills/openspec-runner-coordinate/SKILL.md docs/team-workflow-reference.md test/runner-hooks.test.mjs test/lifecycle-journal.test.mjs test/coordination-delivery.test.mjs
git commit -m "Offer custom actions from durable runner events"
```

## Acceptance

Configure two suggestions on `custom.runner.review.completed` in a disposable feature. Compare `openspec lifecycle actions --at custom.runner.review.completed --json` with `node bin/openspec-runner.js lifecycle list demo --json`. Finish one review and repeat recovery and status. Decline one suggestion, confirm the other with a fake coordinator and verify a single evidence chain.

Run `pnpm test` before submission. Record the command, OS, CLI version, pass/fail/skip counts and any unverified platform in the review. Follow the [roadmap release checks](2026-12-12-openspec-roadmap.md#release-checks).
