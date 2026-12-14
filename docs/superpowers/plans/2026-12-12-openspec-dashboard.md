# OpenSpec health, settings and preset management implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give operators an explicit refresh, a scoped dashboard view and reviewable settings changes with safe upstream handoffs.

**Architecture:** Use explicit upstream inspection and a scoped cached result. Reuse existing Store settings patch guards, connection ownership and dashboard transports.

**Tech Stack:** Node.js 22.13+, strict TypeScript ESM, pnpm, YAML, node:test and the existing React/Ink UI where applicable.

**Spec:** [Adoption design](../specs/2026-12-12-openspec-adoption-design.md). Read the shared rules and rollback section before starting.

**Sequence** · P1 · [Roadmap](2026-12-12-openspec-roadmap.md) · Requires [03 · Explainable planning drift](2026-12-12-plan-diff.md), [05 · Create, Apply and Archive workflows](2026-12-12-lifecycle-workflows.md), [06 · Dedicated Store checkouts](2026-12-12-dedicated-store-checkouts.md)

## Global Constraints

- Passive refresh must never invoke upstream tools, run hooks, modify YAML, install skills or request credentials.
- Distinguish editing local overrides from changing a preset source. Never silently save inherited values into a project.
- Keep published records and legacy defaults readable. Use temporary Git repositories, isolated configuration and fake providers for tests.

## Review Focus

- An update preview can say asks=false and contain failures.
- A late response may belong to the previous Store connection.
- A configured suggestion may contain terminal controls or private text.
- A user can edit a local rule while its inherited source changes.
- Preset extraction may update several active changes.

---

## Contracts and file ownership

Add `src/openspec-health.ts` to assemble plan 01 probes, plan 02 selection, plan 03 differences, plan 04 queue state and plan 06 binding evidence. Use `src/dashboard-openspec.tsx` for rendering. Leave the existing general doctor and dashboard startup fast.

```ts
type HealthStatus = "ok" | "warning" | "error" | "unknown";
type HealthRow = { id:string; status:HealthStatus; summary:string; fix?:string };
type OpenSpecHealth = { selection:string; generation:number; rows:HealthRow[]; asks?:boolean };
```

### Task 1 · Offer an explicit OpenSpec-only diagnostic

**Files** · create `src/openspec-health.ts`, `src/doctor.ts`, `src/cli.ts`, `docs/user-guide.md`. Test in `test/openspec-health.test.mjs`, `test/doctor.test.mjs`.

**Interfaces** · `inspectOpenSpecHealth(cwd:string, change?:string, updatePreview?:boolean): OpenSpecHealth`. Add `doctor --openspec [--change ID] [--update-preview] --json` with existing project selection flags.

- [ ] Add the regression case **failure reporting is independent of the prompt flag**. Assert the following against the fixture result.

```js
assert.equal(result.asks, false);
assert.equal(result.rows.find(x => x.id === "update").status, "error");
assert.equal(legacy.asks, undefined);
assert.equal(providerCalls, 0);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/openspec-health.test.mjs test/doctor.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Return version, feature support, root, Store mode, effective schema, preset revision, unresolved drift, skill availability, action counts and next steps. Distinguish missing scope and unknown observations. Skip model and agent probes. Restrict update preview to an explicit request, validate changes, failures, status and optional asks independently.
- [ ] Show remediation for missing workflow skills, stale references and unsupported settings. Never run `openspec update` automatically. Preserve general doctor output. Test malformed JSON, slow commands, null roots, missing CLI and simulated skill paths.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/openspec-health.ts src/doctor.ts src/cli.ts docs/user-guide.md test/openspec-health.test.mjs test/doctor.test.mjs
git commit -m "Add scoped OpenSpec health diagnostics"
```

### Task 2 · Show cached health and pending decisions

**Files** · create `src/dashboard-openspec.tsx`, `src/dashboard-settings.tsx`, `src/dashboard-ui.tsx`, `src/dashboard-connections.tsx`, `src/dashboard-planning-reader.ts`, `src/dashboard-planning-transport.ts`, `src/dashboard-types.ts`, `docs/dashboard-guide.md`. Test in `test/dashboard-openspec.test.mjs`, `test/dashboard-connection-owner.test.mjs`, `test/dashboard-settings.test.mjs`.

**Interfaces** · Add a scoped `OpenSpec health` action to settings. `OpenSpecPanel` takes `{health?:OpenSpecHealth, onRefresh:()=>void, onClose:()=>void}`. Use an explicit detail request for action evidence.

- [ ] Add the regression case **a slow old project cannot populate the new selection**. Assert the following against the fixture result.

```js
assert.equal(afterSwitch.rows.length, 0);
assert.equal(passiveProcessStarts, 0);
assert.equal(rendered.includes("\u001b"), false);
assert.equal(historyView.claims, 0);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/dashboard-openspec.test.mjs test/dashboard-connection-owner.test.mjs test/dashboard-settings.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Show connection, scope, effective vs explicit settings, read failures, drift, action state, next CLI command and binding diagnostics. Require a deliberate refresh. Discard stale generation results, drafts and confirm tokens on selection or connection change. Mark stale results and never reuse them as mutation authority.
- [ ] Bound and sanitize terminal content. Test narrow and wide layouts, keyboard focus, cancel, failed collector restart and no passive provider discovery. Reuse plan 06 preview and confirm for binding operations.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/dashboard-openspec.tsx src/dashboard-settings.tsx src/dashboard-ui.tsx src/dashboard-connections.tsx src/dashboard-planning-reader.ts src/dashboard-planning-transport.ts src/dashboard-types.ts docs/dashboard-guide.md test/dashboard-openspec.test.mjs test/dashboard-connection-owner.test.mjs test/dashboard-settings.test.mjs
git commit -m "Display scoped OpenSpec health and pending work"
```

### Task 3 · Edit project declarations and guide preset operations

**Files** · `src/openspec-settings.ts`, `src/store-settings.ts`, `src/store-settings-guards.ts`, `src/dashboard-settings.tsx`, `src/dashboard-openspec.tsx`, `docs/dashboard-guide.md`, `docs/team-workflow-reference.md`. Test in `test/openspec-settings.test.mjs`, `test/store-settings-concurrency.test.mjs`, `test/dashboard-openspec.test.mjs`.

**Interfaces** · Extend `openSpecSettingsPatch` with explicit `lifecycle.actions.<id>` edits and an ordered `lifecycle.triggers` replacement. Add a read-only `presetHandoff(kind:"add"|"update"|"extract", args:string[]): string[]` returning upstream argv for operator review.

- [ ] Add the regression case **editing one trigger preserves preset provenance and stale edits fail**. Assert the following against the fixture result.

```js
assert.equal(after.presets[0].sha, before.presets[0].sha);
assert.deepEqual(after.lifecycle.triggers, orderedTriggers);
assert.equal(stale.writes, 0);
assert.equal(extractPreview.changedFiles.length, 0);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/openspec-settings.test.mjs test/store-settings-concurrency.test.mjs test/dashboard-openspec.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Validate action fields, mode, hook, uniqueness, references and inherited collisions with the upstream contract in an isolated candidate project before publication. Bind preset digest and active-feature evidence to preview. Preserve comments, line endings and unaffected settings. Show affected approvals. Test changed upstream inputs and interrupted publication.
- [ ] List actual affected files and active changes where known. For `preset add`, `update` and `extract`, show the exact upstream command, potential multi-file effects and follow-up diff, commit and approval checks. No invented dry-run flags, automatic extraction or automatic upstream write. Surface missing skill installation instructions. Verify an upstream change is reflected after explicit refresh.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/openspec-settings.ts src/store-settings.ts src/store-settings-guards.ts src/dashboard-settings.tsx src/dashboard-openspec.tsx docs/dashboard-guide.md docs/team-workflow-reference.md test/openspec-settings.test.mjs test/store-settings-concurrency.test.mjs test/dashboard-openspec.test.mjs
git commit -m "Review local lifecycle edits and preset handoffs"
```

## Acceptance

Run `node bin/openspec-runner.js doctor --openspec --change demo --update-preview --json` with all three versions. Check CLI and dashboard parity on a dedicated project with inherited rules and a pending suggestion. Repeat with two connections and a deliberately delayed response. Save a single local trigger through a preview and verify HEAD, assignment pins and global skills remain untouched.

Run `pnpm test` before submission. Record the command, OS, CLI version, pass/fail/skip counts and any unverified platform in the review. Follow the [roadmap release checks](2026-12-12-openspec-roadmap.md#release-checks).
