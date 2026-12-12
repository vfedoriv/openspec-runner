# OpenSpec CLI compatibility and cleanup safeguards implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Store version lock, detect broken lifecycle and Store declarations, and protect nested planning work before cleanup.

**Architecture:** Centralize upstream capability and instruction decoding. Use it at existing execution boundaries and put an independent filesystem check in front of removal.

**Tech Stack:** Node.js 22.13+, strict TypeScript ESM, pnpm, YAML, node:test and the existing React/Ink UI where applicable.

**Spec:** [Adoption design](../specs/2026-12-12-openspec-adoption-design.md). Read the shared rules and rollback section before starting.

**Sequence** · P0 · [Roadmap](2026-12-12-openspec-roadmap.md) · Start here

## Global Constraints

- Retain the 2.1.1 path for legacy projects. Probe only features needed by the current operation.
- Reject unsupported declared features before writing. During discovery never run configured actions or change global configuration.
- Keep published records and legacy defaults readable. Use temporary Git repositories, isolated configuration and fake providers for tests.

## Review Focus

- A newer CLI can omit a flag required for one mutation.
- An older CLI can ignore a preset silently.
- A successful process and strict validation can coexist with lifecycleError.
- Missing bindings can produce structured errors with null roots.
- An ignored, previously unbound Store can survive inside an otherwise clean worktree.

---

## Contracts and file ownership

Create `src/openspec-capabilities.ts` for command contracts and `src/openspec-instructions.ts` for decoded operation data. Reuse `OpenSpecExecutor` from `src/openspec-context.ts` and the existing platform command resolver. Keep capability observations local to one operation. A change in executable, version, help or project root invalidates an outstanding mutation preview.

```ts
type Capability = "stores" | "lifecycle" | "presets" | "dedicated" | "updateAsks";
type Support = { available: boolean; reason?: string };
type OpenSpecCapabilities = { version: string; features: Partial<Record<Capability, Support>> };
type Action = { id: string; mode: "auto" | "suggest"; title: string; description?: string; instructions: string };
type OperationInstructions = { before: Action[]; completed: Action[]; guidance: string[]; handling?: string };
```

Until plans 02 and 05 provide the corresponding consumers, surface configured presets and nonempty action queues as unsupported for new runner operations. Preserve passive reads and recovery. Use explicit diagnostics instead of silently dropping instructions.

### Task 1 · Probe each supported CLI contract

**Files** · create `src/openspec-capabilities.ts`, `src/store-connections.ts`, `src/openspec-settings.ts`, `src/doctor.ts`, `docs/dashboard-guide.md`. Test in `test/openspec-capabilities.test.mjs`, `test/store-connections.test.mjs`, `test/openspec-settings.test.mjs`, `test/doctor.test.mjs`.

**Interfaces** · `probeOpenSpec(cwd: string, requested: Capability[], execute?: OpenSpecExecutor): OpenSpecCapabilities`. Retain per-operation help and postcondition checks in `store-connections.ts`.

- [ ] Add the regression case **only verified Store operations are enabled**. Assert the following against the fixture result.

```js
assert.deepEqual(acceptedVersions, ["2.1.1", "2.3.0", "2.4.0"]);
assert.equal(missingSetupFlag.features.stores.available, false);
assert.equal(unknownVersion.mutationCalls, 0);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/openspec-capabilities.test.mjs test/store-connections.test.mjs test/openspec-settings.test.mjs test/doctor.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Replace the literal version equality with a table of verified releases and required commands. Test unsupported 2.0, unknown major, incomplete help and invalid mutation JSON. Validate register, unregister, setup and default selection separately.
- [ ] Inspect `config.yaml`, `config.yml` and per-change metadata for selected features before interpreting output. Reject ambiguous config and unsupported preset, lifecycle or map-form declarations. Preserve existing project settings and doctor diagnostics. Document supported operations per version.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/openspec-capabilities.ts src/store-connections.ts src/openspec-settings.ts src/doctor.ts docs/dashboard-guide.md test/openspec-capabilities.test.mjs test/store-connections.test.mjs test/openspec-settings.test.mjs test/doctor.test.mjs
git commit -m "Probe OpenSpec capabilities per operation"
```

### Task 2 · Validate operation instructions and root errors

**Files** · create `src/openspec-instructions.ts`, `src/plan.ts`, `src/openspec-context.ts`, `src/planning-source.ts`, `src/feature.ts`, `src/coordination.ts`, `src/coordination-archive.ts`, `src/store-connections.ts`. Test in `test/openspec-instructions.test.mjs`, `test/openspec-context.test.mjs`, `test/planning-source.test.mjs`, `test/store-archive.test.mjs`.

**Interfaces** · `decodeInstructions(raw: unknown): OperationInstructions` and `readOperation(cwd: string, kind: "apply" | "archive" | "create", change?: string, execute?: OpenSpecExecutor): OperationInstructions`. Retain existing readiness response fields.

- [ ] Add the regression case **ready plus lifecycleError stops relevant work**. Assert the following against the fixture result.

```js
assert.throws(() => decodeInstructions({state:"ready", lifecycleError: problem}), /duplicate/i);
assert.equal(archiveInvocations, 0);
assert.equal(unbound.code, "store_checkout_unbound");
assert.equal(oldCliWithPreset.allowed, false);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/openspec-instructions.test.mjs test/openspec-context.test.mjs test/planning-source.test.mjs test/store-archive.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Decode upstream message, issues and fix before examining state. Validate optional arrays, action modes, handling and operationGuidance. Preserve a missing title as the action ID only when the upstream contract allows it. Preserve trigger order. Cover malformed objects, missing shell output and `all_done`. Query archive instructions from each exact project before any target mutation. Skip unsupported instruction kinds only for a verified legacy path. Treat an explicit lifecycleError as blocking even on exit 0. If archive instructions cannot be read at all, allow the existing legacy path only when there is no declared action or preset and the approved inputs require none. Otherwise require a new verified read.
- [ ] Preserve structured Store errors even on nonzero exit. Never use context fallback to override an error. Validate root and change identity against selection. Recognize both scalar and `{ id, checkout }` pointers in unregister impact analysis. Cover component redirects, malformed references and a missing dedicated checkout.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/openspec-instructions.ts src/plan.ts src/openspec-context.ts src/planning-source.ts src/feature.ts src/coordination.ts src/coordination-archive.ts src/store-connections.ts test/openspec-instructions.test.mjs test/openspec-context.test.mjs test/planning-source.test.mjs test/store-archive.test.mjs
git commit -m "Stop unsafe OpenSpec operations on invalid instructions"
```

### Task 3 · Guard removal even when Git ignores nested planning data

**Files** · create `src/store-cleanup.ts`, `src/cleanup.ts`, `src/submission.ts`, `test/live/openspec-store-smoke.mjs`, `docs/DOCUMENTED_LIMITS.md`. Test in `test/store-cleanup.test.mjs`, `test/runner.test.mjs`, `test/store-submission.test.mjs`.

**Interfaces** · `assertRemovablePlanningTree(worktree: string): void` checks local evidence without running OpenSpec. Adapt diagnostic text to `CleanupResult`.

- [ ] Add the regression case **cleanup protects a nested Store after unbind and after preview**. Assert the following against the fixture result.

```js
assert.equal(inspected.status, "skipped");
assert.throws(() => removeAfterBind(), /Store|checkout/);
assert.equal(readFileSync(nestedFile, "utf8"), "keep");
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/store-cleanup.test.mjs test/runner.test.mjs test/store-submission.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Use a real ignored child repository, detached unpushed commit, `.git` file, unreadable entry and redirected `.local` fixture. Block automatic and forced removal if binding evidence, nested repository or ambiguous content could be lost. Verify ordinary clean worktrees remain eligible.
- [ ] Check both at preview and immediately before removal including forced submission cleanup. Audit alternate adapter teardown paths. Extend the disposable live driver with version-stamped results and isolated registry, configuration and cache paths. Document preservation and manual recovery.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/store-cleanup.ts src/cleanup.ts src/submission.ts test/live/openspec-store-smoke.mjs docs/DOCUMENTED_LIMITS.md test/store-cleanup.test.mjs test/runner.test.mjs test/store-submission.test.mjs
git commit -m "Protect nested Store work during worktree removal"
```

## Acceptance

Run `node test/live/openspec-store-smoke.mjs` separately with 2.1.1, 2.3.0 and 2.4.0 on PATH. Keep the eight existing scenarios. Exercise `node bin/openspec-runner.js store-connections --json` and disposable setup, register, default set/unset and unregister previews, confirmations and stale tokens on each version. In the duplicate-ID fixture run `node bin/openspec-runner.js launch demo --tasks 1.1 --dry-run --json`. Require a diagnostic with no resources allocated.

Run `pnpm test` before submission. Record the command, OS, CLI version, pass/fail/skip counts and any unverified platform in the review. Follow the [roadmap release checks](2026-12-12-openspec-roadmap.md#release-checks).
