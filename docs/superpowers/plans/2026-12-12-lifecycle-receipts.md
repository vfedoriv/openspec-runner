# Lifecycle decisions, history and recovery implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Provide a durable, permission-aware coordinator handoff for ordered actions and explicit resolution of uncertain outcomes.

**Architecture:** Keep a typed action state machine separate from harness process supervision. Persist a reservation before handing instructions to an agent and recover by inspecting evidence.

**Tech Stack:** Node.js 22.13+, strict TypeScript ESM, pnpm, YAML, node:test and the existing React/Ink UI where applicable.

**Spec:** [Adoption design](../specs/2026-12-12-openspec-adoption-design.md). Read the shared rules and rollback section before starting.

**Sequence** · P0 · [Roadmap](2026-12-12-openspec-roadmap.md) · Requires [02 · Preset resolution and approval snapshots](2026-12-12-openspec-presets.md)

## Global Constraints

- Do not reuse worker-session lifecycle hooks for OpenSpec actions. No eval, shell expansion or background action process.
- Keep secrets, free-form transcripts, absolute machine paths and full prompts out of portable receipts. Keep user and agent claims distinct.
- Keep published records and legacy defaults readable. Use temporary Git repositories, isolated configuration and fake providers for tests.

## Review Focus

- Two sessions may race to claim the same suggestion.
- One action ID can occur at several hooks or trigger positions.
- An agent may finish an external update and crash before reporting.
- A second clone may have an older view of coordinator decisions.
- An interrupted or stale acceptance must never authorize the next action.

---

## Contracts and file ownership

Create `src/lifecycle-actions.ts` for transitions, `src/lifecycle-journal.ts` for storage, and `src/lifecycle-cli.ts` for command handling. Plan 01 supplies Action. Plan 02 binds the operation inputs. Store only hashes and short evidence references in outcomes. Use an ordered transition log and compute current state by replay.

```ts
type ActionKey = { scope: string; operationId: string; hook: string; index: number; digest: string };
type ActionState = "offered" | "ready" | "claimed" | "done" | "declined" | "failed" | "uncertain" | "skipped";
type ActionEvent = { key: ActionKey; from: ActionState; to: ActionState; actor: string;
  revision: number; evidence?: string; reason?: string };
type Queue = { operationId: string; actions: { key: ActionKey; action: Action; state: ActionState }[] };
```

Scope contains repository identity, change, approval or creation identity, and feature/component/assignment when applicable. Hash canonical arrays for path names. Use an operation ID independent of task/worker attempts. Each command returning a pending action includes its key, revision, title, mode, decision options and an exact token. Only the claimed action returns full instructions to the authorized coordinator.

### Persistence and authority

Local journals live under `<stateDir>/openspec-actions/<scopeHash>/<operationHash>.json`. A scope hash contains repository identity, change, and the applicable feature, component, approval and assignment IDs. Reserve a creation ID before a change exists. Keep that ID across crash recovery. Hash untrusted IDs instead of using them as filenames. The first persisted record has revision zero. Increment once per accepted transition. Compute a confirmation token over the preceding revision, scoped key, requested transition, actor, evidence digest and current authority. Reread that revision before atomically replacing the journal.

For shared changes the event envelope still uses the repository's validated record ID, operation ID, sequence, feature ID, timestamp and manifest version. Each transition requires its own event and publication operation ID. A separate workflow ID links the ordered actions. Derive record IDs from the scoped key and revision using the existing ID constraints. The original operation and an individual action publication must never alias a journal path. A divergent payload on the same key and revision is a conflict. An identical persisted publication can be acknowledged without granting another claim.

For same-machine concurrency use the existing Store lock and expected HEAD. For separate clones, a local Git commit alone cannot arbitrate a race. Route claims through the one selected coordinator checkout. A new coordinator requires a synchronized, explicit handoff with the last published revision and no unknown prior claim. If authority cannot be established, expose inspection and recovery only. Add an acceptance test that simulates an offline second clone. Do not promise exactly-once delivery to an external service.

### Task 1 · Enforce order, consent and uncertainty

**Files** · create `src/lifecycle-actions.ts`. Test in `test/lifecycle-actions.test.mjs`.

**Interfaces** · `buildQueue(scope:string, operationId:string, hook:string, actions:Action[]): Queue` and `transition(queue:Queue, event:ActionEvent): Queue` are pure.

- [ ] Add the regression case **an interrupted claim cannot be repeated by a retry**. Assert the following against the fixture result.

```js
assert.deepEqual(states, ["offered", "ready", "claimed", "uncertain"]);
assert.throws(() => claim(uncertain), /recover/);
assert.notEqual(first.key.index, second.key.index);
assert.equal(nextAfterDecline.action.id, "second");
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/lifecycle-actions.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Start suggestions offered and automatic actions ready. Only the first unsettled entry may move. Accept to ready, decline to declined, reserve ready to claimed, report claimed to done or failed. Require matching revisions and actor for reports. Recovery identifies a lost claim as uncertain, never automatically ready.
- [ ] Allow an authorized, evidence-backed resolution to done or skipped, or an explicit retry to ready with an incremented revision. Require a recorded rationale for continuing after a failure. Reject invalid and out-of-order transitions and stale answers. Test interrupted consent, repeated action IDs and unknown modes.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/lifecycle-actions.ts test/lifecycle-actions.test.mjs
git commit -m "Model ordered OpenSpec action decisions"
```

### Task 2 · Persist and replay action receipts

**Files** · create `src/lifecycle-journal.ts`, `src/coordination-state.ts`, `src/coordination-runtime.ts`, `src/coordination-operation.ts`, `src/store-settings-guards.ts`. Test in `test/lifecycle-journal.test.mjs`, `test/coordination-state.test.mjs`, `test/coordination-runtime.test.mjs`.

**Interfaces** · `readQueue(owner: LifecycleOwner, operationId: string): Queue` and `appendAction(owner: LifecycleOwner, event: ActionEvent, token: string): Queue`. `LifecycleOwner` is `{kind:"local", stateDir:string, scope:string}` or `{kind:"shared", store:CoordinationStore, scope:string, expectedHead:string}`.

- [ ] Add the regression case **concurrent claims produce one reservation and portable replay sees it**. Assert the following against the fixture result.

```js
assert.equal(successfulClaims.length, 1);
assert.equal(replayed.actions[0].state, "claimed");
assert.throws(() => appendFromStaleHead(), /HEAD|stale/);
assert.equal(portableText.includes(privatePath), false);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/lifecycle-journal.test.mjs test/coordination-state.test.mjs test/coordination-runtime.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Persist local versioned journals atomically under the runner state directory with exclusive compare-and-append. Define an idempotent operation-start record with frozen input identity and ordered action keys. Refuse truncated, foreign or path-redirected records. Reconstruct the queue from the pinned instruction source after restart.
- [ ] Extend coordination event decoding and replay with `lifecycle-started` and `lifecycle-transition` facts. Follow the existing operation lease and mutation guard order. Use canonical expected-HEAD publication for shared actions, and require refreshed records before handoff between clones. Explicitly handle an unpublished or diverged history as uncertain. Do not claim global exactly-once execution across offline clones.
- [ ] Test the same claim from an offline second clone, simulated interruption before and after publish, duplicate event IDs, unrelated feature ID reuse, dirty Store state and active settings guards. New events must preserve the meaning of replayed approvals and delivery tuples.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/lifecycle-journal.ts src/coordination-state.ts src/coordination-runtime.ts src/coordination-operation.ts src/store-settings-guards.ts test/lifecycle-journal.test.mjs test/coordination-state.test.mjs test/coordination-runtime.test.mjs
git commit -m "Persist recoverable action receipts"
```

### Task 3 · Expose coordinator commands and history

**Files** · create `src/lifecycle-cli.ts`, `src/cli.ts`, `src/linked-cli.ts`, `docs/team-workflow-reference.md`. Test in `test/lifecycle-cli.test.mjs`, `test/coordination-cli.test.mjs`.

**Interfaces** · `lifecycleCommand(args:string[], cwd:string): void`. Local `lifecycle list|history CHANGE --json`, `lifecycle decide|claim|report|recover CHANGE --operation ID --file INPUT (--dry-run | --confirm TOKEN) --json`. Shared operations additionally require `--store PATH --feature ID --expected-head SHA` and component identity when scoped.

- [ ] Add the regression case **read paths are inert and a stale decision has no effects**. Assert the following against the fixture result.

```js
assert.equal(history.exitCode, 0);
assert.equal(beforeHead, afterListHead);
assert.equal(reusedToken.exitCode, 1);
assert.equal(inferenceCalls, 0);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/lifecycle-cli.test.mjs test/coordination-cli.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Define closed payloads with key, actor and revision. Decisions accept `accept|decline`, claims no extra fields, reports `done|failed` and evidence, recovery `confirm-done|skip|retry` plus evidence and reason. Bound and sanitize strings. Return exit 1 for malformed, stale or unauthorized mutations. Print a structured pending result for unattended callers.
- [ ] Add tests for unsupported payload keys, claim ownership, malformed journals, attempted cross-scope use and declined consent. Document recovery after an ambiguous tracker update. No command initiates external side effects itself.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/lifecycle-cli.ts src/cli.ts src/linked-cli.ts docs/team-workflow-reference.md test/lifecycle-cli.test.mjs test/coordination-cli.test.mjs
git commit -m "Expose action consent and recovery commands"
```

## Acceptance

Use a two-action fixture. Start with `node bin/openspec-runner.js lifecycle history demo --json`. Accept the suggestion, claim it, interrupt the reporting session and inspect history from a fresh process. A second claim must fail until explicit resolution. Repeat with a stale Store clone and a different assignment. This plan ships the protocol without enabling automatic action execution.

Run `pnpm test` before submission. Record the command, OS, CLI version, pass/fail/skip counts and any unverified platform in the review. Follow the [roadmap release checks](2026-12-12-openspec-roadmap.md#release-checks).
