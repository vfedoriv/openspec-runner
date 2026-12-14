# Preset resolution and approval snapshots implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Resolve preset inputs in the selected planning project and bind their effective content to local and coordinated approvals.

**Implementation record (2026-12-13):** Completed on `codex/openspec-presets`; see [verification, review fixes and deferred minor refinements](../../verification/2026-12-13-openspec-presets.md). Tasks 1–2 and 3–4 were grouped to keep shared source and record contracts coherent.

**Architecture:** Keep Git file fingerprints stable and add a versioned digest for effective inputs. Resolve once per explicit preview, compare before mutation and carry protected data through local and coordinated records.

**Tech Stack:** Node.js 22.13+, strict TypeScript ESM, pnpm, YAML, node:test and the existing React/Ink UI where applicable.

**Spec:** [Adoption design](../specs/2026-12-12-openspec-adoption-design.md). Read the shared rules and rollback section before starting.

**Sequence** · P0 · [Roadmap](2026-12-12-openspec-roadmap.md) · Requires [01 · OpenSpec CLI compatibility and cleanup safeguards](2026-12-12-openspec-compatibility.md)

## Global Constraints

- Use the selected change's preset. Keep policy, supplements, runner settings and task assignments independent.
- Never rely on an undocumented OpenSpec cache path. Do not resolve remote links from dashboard collection or worker replay.
- Keep published records and legacy defaults readable. Use temporary Git repositories, isolated configuration and fake providers for tests.

## Review Focus

- The selected change can explicitly opt out of the project's first preset.
- A local folder can change without a config edit.
- A Store validation directory can change where a relative link points.
- A custom schema can omit compatible numbered tasks.
- A stale assignment can claim a digest that no longer matches its snapshot.

---

## Contracts and file ownership

Create `src/openspec-snapshot.ts` for the strict codec and digest, and `src/openspec-presets.ts` for selection and resolution. Plan 01 supplies `OperationInstructions`. Use the stable digest convention from `src/coordination-state.ts` without introducing a circular import. Keep digest calculation independent of UI paths.

```ts
interface InstructionSnapshot {
  version: 1;
  schema: string;
  preset?: { name: string; source: "git" | "folder"; sourceId: string; sha?: string; contentDigest: string };
  context: string[];
  rules: Record<string, string[]>;
  apply: OperationInstructions;
  archive: OperationInstructions;
  digest: string;
}
```

Hash a canonical body excluding its own digest. Sort mapping keys and preserve array order. For Git, sourceId identifies a sanitized repository, sha is the full pinned commit and contentDigest binds the verified preset and schema tree. For a folder use a logical collection ID and hash normalized relative file names plus bytes. Do not put external paths into portable file selections. Treat credentials, unverifiable source content and ambiguous resolution as explicit blockers. No snapshot is needed for an unchanged legacy configuration without the new inputs.

### Task 1 · Resolve selection and validate project settings

**Files** · create `src/openspec-presets.ts`, `src/openspec-settings.ts`, `src/store-settings.ts`, `src/dashboard-settings.tsx`, `src/cli.ts`. Test in `test/openspec-presets.test.mjs`, `test/openspec-settings.test.mjs`, `test/store-settings.test.mjs`.

**Interfaces** · `inspectPreset(cwd: string, change: string, execute?: OpenSpecExecutor): PresetSelection` returns `{schema:string, preset?:{name:string, collectionIndex:number}, taskPath:string}`. Add `presets inspect CHANGE --json` and explicit Store project options. Allow `--preset-map FILE` for inspection and approval, retaining only the local mapping selection for a later explicit recheck. Reject stale identities. Cover a map missing from another clone.

- [x] Add the regression case **an inherited schema is valid only for a verified preset**. Assert the following against the fixture result.

```js
assert.equal(selected.schema, "spec-driven");
assert.equal(selected.preset.name, "backend");
assert.equal(explicitSchema.preset, undefined);
assert.equal(unsupportedTasks.code, "unsupported-task-source");
```

- [x] Run `pnpm run build && node test/helpers/run-tests.mjs test/openspec-presets.test.mjs test/openspec-settings.test.mjs test/store-settings.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [x] Compare status JSON, `.openspec.yaml` and project collections. Validate an explicit schema when present and support a verified inherited schema. Leave unverified preset-only documents inspectable with reasons. Never inject a default schema during unrelated edits. Preserve unknown keys and comments.
- [x] Accept the current `tasks.md` location and numbered checkbox IDs. Reject incompatible task paths or disabled tracking at execution with remediation. Cover multiple collections, duplicate names, missing links, old CLIs and stale project roots.
- [x] Repeat the focused command. Require the new case and existing cases to pass.
- [x] Review the staged paths and commit this unit.

```sh
git add -- src/openspec-presets.ts src/openspec-settings.ts src/store-settings.ts src/dashboard-settings.tsx src/cli.ts test/openspec-presets.test.mjs test/openspec-settings.test.mjs test/store-settings.test.mjs
git commit -m "Resolve change-specific OpenSpec presets"
```

### Task 2 · Capture reproducible instructions

**Files** · create `src/openspec-snapshot.ts`, `src/openspec-presets.ts`, `src/planning-source.ts`, `src/openspec-context.ts`. Test in `test/openspec-snapshot.test.mjs`, `test/planning-source.test.mjs`, `test/openspec-context.test.mjs`.

**Interfaces** · `resolveInstructionSnapshot(cwd: string, change: string, execute?: OpenSpecExecutor, repositories?: Readonly<Record<string,string>>): InstructionSnapshot | undefined` and `decodeInstructionSnapshot(value: unknown): InstructionSnapshot`.

- [x] Add the regression case **mutating guidance changes the digest while relocating a snapshot does not**. Assert the following against the fixture result.

```js
assert.notEqual(original.digest, edited.digest);
assert.equal(original.digest, relocated.digest);
assert.throws(() => decodeInstructionSnapshot(tampered), /digest/);
assert.deepEqual(resolved.apply.guidance, ["preset", "project"]);
```

- [x] Run `pnpm run build && node test/helpers/run-tests.mjs test/openspec-snapshot.test.mjs test/planning-source.test.mjs test/openspec-context.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [x] Resolve apply/archive via plan 01. Compare ordered rules and context against upstream artifact instructions in real fixtures. For Git read the collection at the pinned sha from a verified local clone. Use the repository-identity checks in `src/repository-map.ts` with an explicit local map supplied to the resolver. Accept a public upstream resolution in its place only if it proves the same source and content. Never guess a private cache. Read Git blobs at the pinned revision. Missing source evidence yields an actionable error.
- [x] Hash actual selected folder YAML and relevant schema/templates with bounded, symlink-safe reads. Include project-contained collections in committed project and scratch selections. Test changed defaults, same ID under another repository, renamed files, duplicate actions and cache misses. Reject portable external folders with instructions to commit a contained collection or link pinned Git.
- [x] Repeat the focused command. Require the new case and existing cases to pass.
- [x] Review the staged paths and commit this unit.

```sh
git add -- src/openspec-snapshot.ts src/openspec-presets.ts src/planning-source.ts src/openspec-context.ts test/openspec-snapshot.test.mjs test/planning-source.test.mjs test/openspec-context.test.mjs
git commit -m "Capture effective OpenSpec instruction snapshots"
```

### Task 3 · Bind local approval, launch and reconciliation

**Files** · `src/plan.ts`, `src/feature-state.ts`, `src/feature.ts`, `src/runner.ts`, `src/worker.ts`, `src/cli.ts`, `src/openspec-snapshot.ts`. Test in `test/openspec-approval.test.mjs`, `test/feature.test.mjs`, `test/runner.test.mjs`.

**Interfaces** · Add optional `instructions?: InstructionSnapshot` to `FeatureApproval` and local `State`, `instructionDigest?: string` to attempt/job evidence. Extend `launchIdentity` and feature preview tokens only when present.

- [x] Add the regression case **a changed preset invalidates preview without losing accepted work**. Assert the following against the fixture result.

```js
assert.equal(before.fingerprint, after.fingerprint);
assert.notEqual(before.token, after.token);
assert.equal(stale.createdWorktrees, 0);
assert.equal(legacy.token, legacyToken);
```

- [x] Run `pnpm run build && node test/helpers/run-tests.mjs test/openspec-approval.test.mjs test/feature.test.mjs test/runner.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [x] Resolve at preview and recheck on confirm, launch, deliberate resume, review, repair, integration and archive boundaries. Bind operation inputs to the approved digest. Avoid holding locks across network or provider calls. Recheck immutable local observations at publication. For mutable sources require matching verified inputs in each worktree or block with a conversion path.
- [x] Handle effective-only changes before the fingerprint-equality return in `Runner.reconcile`. Renew approval without an empty Git commit. Retain satisfied task IDs, historical settings and active transaction recovery. Pass approved guidance to worker prompts as scoped data without upstream task-management instructions. Replace the plan 01 block for verified presets here. Until plan 05 retain the nonempty-action guard.
- [x] Repeat the focused command. Require the new case and existing cases to pass.
- [x] Review the staged paths and commit this unit.

```sh
git add -- src/plan.ts src/feature-state.ts src/feature.ts src/runner.ts src/worker.ts src/cli.ts src/openspec-snapshot.ts test/openspec-approval.test.mjs test/feature.test.mjs test/runner.test.mjs
git commit -m "Bind effective instructions to local execution"
```

### Task 4 · Propagate pinned data across repositories

**Files** · `src/coordination-state.ts`, `src/coordination.ts`, `src/component.ts`, `src/component-state.ts`, `src/planning-source.ts`, `src/feature-state.ts`, `src/execution-context.ts`, `docs/store-only-workflow.md`. Test in `test/openspec-store-snapshot.test.mjs`, `test/coordination-state.test.mjs`, `test/store-execution.test.mjs`.

**Interfaces** · Extend `CodeSnapshot` and shared `ApprovalRecord` with optional validated instructions for component and shared scopes respectively. Copy component pins to `AssignmentRecord` and imported `FeatureApproval`. Compare shared pins via approval ID.

- [x] Add the regression case **portable assignments reject altered snapshots without live worker resolution**. Assert the following against the fixture result.

```js
assert.equal(imported.instructions.digest, approved.instructions.digest);
assert.throws(() => importAssignment(changed), /digest|approval/);
assert.equal(workerOpenSpecCalls, 0);
```

- [x] Run `pnpm run build && node test/helpers/run-tests.mjs test/openspec-store-snapshot.test.mjs test/coordination-state.test.mjs test/store-execution.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [x] Update closed-key validators, constructors, token computation, replay and import as a unit. Require matching assignment and approval pins. Cover v1 local components, v2 component scratch projects, and the shared contract separately. Keep `readStorePlanRevision` Git-only. Require fresh coordinator validation for changed external inputs.
- [x] Materialize approved guidance under existing protected runtime paths. Never inject machine paths into portable records. Test second-clone import, scratch link redirection, corrupted digests and legacy records with new declarations. Document version rollout and approval renewal.
- [x] Repeat the focused command. Require the new case and existing cases to pass.
- [x] Review the staged paths and commit this unit.

```sh
git add -- src/coordination-state.ts src/coordination.ts src/component.ts src/component-state.ts src/planning-source.ts src/feature-state.ts src/execution-context.ts docs/store-only-workflow.md test/openspec-store-snapshot.test.mjs test/coordination-state.test.mjs test/store-execution.test.mjs
git commit -m "Carry instruction snapshots through Store approvals"
```

## Acceptance

Run `node bin/openspec-runner.js presets inspect demo --json` for pinned Git, folder, explicit schema and absent preset fixtures. Edit only the selected preset after approval preview. Confirm the old token is stale, the new preview exposes the changed digest and a checkbox-only edit keeps the digest. Verify unconfigured legacy previews against recorded fixtures.

Run `pnpm test` before submission. Record the command, OS, CLI version, pass/fail/skip counts and any unverified platform in the review. Follow the [roadmap release checks](2026-12-12-openspec-roadmap.md#release-checks).
