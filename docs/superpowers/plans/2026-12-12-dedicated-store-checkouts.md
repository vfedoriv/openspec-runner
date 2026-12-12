# Dedicated Store checkouts implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a planning project bind a separate checkout without changing the canonical coordinator or the authority of worker snapshots.

**Architecture:** Separate upstream project binding from registry operations and canonical execution leases. Keep bind and unbind scoped to one explicit project, with independent protection for any nested Store.

**Tech Stack:** Node.js 22.13+, strict TypeScript ESM, pnpm, YAML, node:test and the existing React/Ink UI where applicable.

**Spec:** [Adoption design](../specs/2026-12-12-openspec-adoption-design.md). Read the shared rules and rollback section before starting.

**Sequence** · P1 · [Roadmap](2026-12-12-openspec-roadmap.md) · Requires [01 · OpenSpec CLI compatibility and cleanup safeguards](2026-12-12-openspec-compatibility.md)

## Global Constraints

- Require proven 2.4 bind and unbind contracts. Shared remains the upstream default.
- Never clone, pull, merge, unbind automatically, delete planning files or edit code-local configuration to enable Store-only v2 execution.
- Keep published records and legacy defaults readable. Use temporary Git repositories, isolated configuration and fake providers for tests.

## Review Focus

- An explicit upstream ID from inside another checkout can select that checkout.
- The registered Store can be healthy but a required binding missing.
- A worktree can be moved or replaced between preview and confirmation.
- Two code worktrees in the same clone still share the execution ownership lease.
- An unbound directory may contain the only copy of a commit.

---

## Contracts and file ownership

Use `src/store-bindings.ts` for inspection, operation arguments, preview and confirmation. Extend the current Store connections command with discriminated operations `{kind:"bind", project:string, path:string}` and `{kind:"unbind", project:string}`. Require absolute canonical paths. CLI execution cwd is the project. The upstream arguments are `store bind PATH --json` and `store unbind --json`. Never pass runner paths as upstream IDs.

Maintain separate observations for logical Store ID, canonical repository identity, Git common directory, checkout admin directory, physical path, branch, HEAD, binding evidence and project directory. Only portable identities belong in history.

### Task 1 · Inspect the effective checkout

**Files** · create `src/store-bindings.ts`, `src/openspec-context.ts`, `src/store-connections.ts`, `src/settings-types.ts`, `src/doctor.ts`. Test in `test/store-bindings.test.mjs`, `test/openspec-context.test.mjs`, `test/store-connections.test.mjs`.

**Interfaces** · `inspectBinding(project: string, execute?: OpenSpecExecutor): BindingObservation` returns `{mode:"shared"|"dedicated"|"none", id?:string, path?:string, binding?:string, code?:string, fix?:string, identity?:string}`. Identity is a digest of local evidence.

- [ ] Add the regression case **the selected checkout is checked independently of registration**. Assert the following against the fixture result.

```js
assert.equal(bound.path, dedicatedRoot);
assert.equal(unbound.code, "store_checkout_unbound");
assert.equal(unbound.path, undefined);
assert.equal(reference.path, registeredReferenceRoot);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/store-bindings.test.mjs test/openspec-context.test.mjs test/store-connections.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Validate string and object pointer forms, upstream root, binding identity, metadata ID and actual Git checkout. Compare selected root with the explicitly expected project. Reject redirect, unsupported mode, malformed or missing root, path alias and mismatched repository ID.
- [ ] Test registered checkout, bound clone, linked worktree, unregistered and missing targets, references and running from inside the same Store with `--store ID`. Surface upstream error codes instead of attempting a fallback.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/store-bindings.ts src/openspec-context.ts src/store-connections.ts src/settings-types.ts src/doctor.ts test/store-bindings.test.mjs test/openspec-context.test.mjs test/store-connections.test.mjs
git commit -m "Identify dedicated planning checkouts explicitly"
```

### Task 2 · Preview and confirm binding mutations

**Files** · `src/store-bindings.ts`, `src/store-connections.ts`, `src/settings-types.ts`, `src/cli.ts`, `src/store-ownership.ts`, `src/store-settings-guards.ts`. Test in `test/store-binding-mutation.test.mjs`, `test/store-ownership.test.mjs`, `test/store-settings-concurrency.test.mjs`.

**Interfaces** · `editStoreBinding(op:BindingOperation, confirm?:string): BindingPreview | BindingResult` follows the existing connection result pattern. Route these two variants separately from registry mutations.

- [ ] Add the regression case **stale project evidence rejects a second bind before invoking OpenSpec**. Assert the following against the fixture result.

```js
assert.equal(stale.mutations, 0);
assert.equal(activeClone.executionOwner, originalOwner);
assert.equal(uncertain.partialEffects, true);
assert.equal(existsSync(unboundCommitPath), true);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/store-binding-mutation.test.mjs test/store-ownership.test.mjs test/store-settings-concurrency.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Resolve project configuration, target Git identity, registration, existing binding, dirty files and ahead or unknown remote evidence. Include all in the preview. Refuse self-binding to the registered checkout, reassignment without unbind and changes that redirect an active execution. Keep the existing clone owner marker unchanged.
- [ ] Serialize by physical project identity across worktrees where appropriate. Reread under lock before invoking upstream once. Validate command output, reread effective root and verify the retained directory. Detect malformed success and partial effects. Never auto-retry. Cover concurrent confirmations, deleted paths and a changed binding file.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/store-bindings.ts src/store-connections.ts src/settings-types.ts src/cli.ts src/store-ownership.ts src/store-settings-guards.ts test/store-binding-mutation.test.mjs test/store-ownership.test.mjs test/store-settings-concurrency.test.mjs
git commit -m "Confirm dedicated Store binding changes safely"
```

### Task 3 · Verify isolation and safe retirement

**Files** · `src/store-cleanup.ts`, `src/cleanup.ts`, `src/submission.ts`, `test/live/openspec-store-smoke.mjs`, `docs/store-only-workflow.md`, `docs/windows-delegation-guide.md`. Test in `test/store-cleanup.test.mjs`, `test/store-ownership.test.mjs`, `test/store-only-multi-repo.test.mjs`.

**Interfaces** · Reuse `assertRemovablePlanningTree`, `withStoreOwnership` and `releaseStoreOwnership`. Extend the live smoke driver with a 2.4-only checkout section and explicit unsupported results on older versions.

- [ ] Add the regression case **two planning checkouts cannot transfer a running execution lease**. Assert the following against the fixture result.

```js
assert.notEqual(first.root, second.root);
assert.equal(reboundWorker.allowed, false);
assert.equal(afterUnbind.cleanup, "skipped");
assert.equal(nestedHeadAfter, nestedHeadBefore);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/store-cleanup.test.mjs test/store-ownership.test.mjs test/store-only-multi-repo.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Bind two real disposable planning projects to distinct checkouts of one repository. Confirm different effective roots, unbind one, verify files retained and no effect on the other. Test forced cleanup after unbind, nested Git files and dirty or detached work, plus harmless external bindings after explicit preservation.
- [ ] Document how to preserve unpushed work, unbind, move retained data separately and retire assignments. Verify a Store-only code clone stays free of planning files. Defer any change to the one-owner-per-clone rule to a separately reviewed migration.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/store-cleanup.ts src/cleanup.ts src/submission.ts test/live/openspec-store-smoke.mjs docs/store-only-workflow.md docs/windows-delegation-guide.md test/store-cleanup.test.mjs test/store-ownership.test.mjs test/store-only-multi-repo.test.mjs
git commit -m "Verify dedicated Store isolation and retirement"
```

## Acceptance

Run `node bin/openspec-runner.js store-connections --file bind.json --dry-run --json` then repeat with `--confirm TOKEN` in a disposable project. Verify upstream `openspec context --json` resolves that checkout. Unbind, verify original content and repeat cleanup inspection on Windows and Linux. Test registration and default-store operations for regressions.

Run `pnpm test` before submission. Record the command, OS, CLI version, pass/fail/skip counts and any unverified platform in the review. Follow the [roadmap release checks](2026-12-12-openspec-roadmap.md#release-checks).
