# Cross-feature conflict detection implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Warn planners about overlapping requirements, components, files and migrations with concrete evidence and coverage limits.

**Architecture:** Build a bounded local index over explicit active change roots and approved Store inputs. Emit explanations and coverage gaps without scheduling changes or inferred dependencies.

**Tech Stack:** Node.js 22.13+, strict TypeScript ESM, pnpm, YAML, node:test and the existing React/Ink UI where applicable.

**Spec:** [Adoption design](../specs/2026-12-12-openspec-adoption-design.md). Read the shared rules and rollback section before starting.

**Sequence** · P2 · [Roadmap](2026-12-12-openspec-roadmap.md) · Requires [01 · OpenSpec CLI compatibility and cleanup safeguards](2026-12-12-openspec-compatibility.md)

## Global Constraints

- No network, issue lookup, model calls or automatic mutations. Restrict discovery to the selected project and mapped repositories.
- Conflicts are advisory. An empty scan with incomplete coverage must say what was skipped.
- Keep published records and legacy defaults readable. Use temporary Git repositories, isolated configuration and fake providers for tests.

## Review Focus

- Identical component labels can represent different repositories.
- Canonical specs and archives can duplicate active deltas.
- Fenced Markdown examples can look like a real path or migration.
- A changed map can make cached evidence refer to another checkout.
- Missing or unreadable projects must never produce false assurance.

---

## Contracts and file ownership

Create `src/change-conflicts.ts` for matching, `src/conflict-sources.ts` for bounded discovery and `src/conflicts-cli.ts` for CLI output. Begin with deterministic signals. Use the project-relative path of each delta spec and the explicit repository identity for code paths. Compare shared contracts within a Store separately. Never match code solely because two repositories have a common file name.

```ts
type Signal = "requirement" | "capability" | "component" | "path" | "migration";
type Conflict = { signal: Signal; key: string; other: string; refs: string[]; strength: "direct" | "possible" };
type ConflictReport = { scanned: string[]; gaps: string[]; matches: Conflict[] };
```

### Task 1 · Extract traceable overlap evidence

**Files** · create `src/conflict-sources.ts`, create `src/change-conflicts.ts`. Test in `test/change-conflicts.test.mjs`.

**Interfaces** · `collectChangeSignals(root:string, change:string, repositoryId:string): ChangeSignals` returns `{repositoryId:string, change:string, signals:{signal:Signal,key:string,ref:string}[], gaps:string[]}`. `compareSignals(target:ChangeSignals, others:ChangeSignals[]): ConflictReport`.

- [ ] Add the regression case **explicit overlaps exclude unrelated repositories and fenced examples**. Assert the following against the fixture result.

```js
assert.deepEqual(new Set(matches.map(m => m.signal)),
  new Set(["requirement","capability","component","path","migration"]));
assert.equal(unrelated.length, 0);
assert.equal(fenced.length, 0);
assert.ok(matches.every(m => m.refs.length >= 2));
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/change-conflicts.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Enumerate active sibling changes excluding archives, current change and canonical specs. Read only known files and safe delta roots. Cap the scan at 200 changes, 1 MiB per text file and 32 MiB total. Return gaps on limits, malformed text, symlinks or missing data. Strip fenced examples. Capture file and line references.
- [ ] For the initial migration signal accept only explicit filenames matching `migrations/<digits>[_-]<name>.sql` in a referenced directory. Compare the digit strings exactly. Use exact normalized requirement headings within a capability, matching explicit repository-relative paths and migration IDs within the same migration directory as direct evidence. Consider capability-only, component-only and wider migration overlap possible. Use explicit code spans or committed assignment evidence for paths. Preserve case and reject absolute or traversing paths. Deduplicate and stable-sort results.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/conflict-sources.ts src/change-conflicts.ts test/change-conflicts.test.mjs
git commit -m "Detect scoped planning overlaps with evidence"
```

### Task 2 · Integrate advisory scans into planning

**Files** · create `src/conflicts-cli.ts`, `src/cli.ts`, `src/coordination.ts`, `src/dashboard-planning.tsx`, `src/dashboard-planning-reader.ts`, `src/dashboard-planning-transport.ts`, `skills/openspec-runner-plan/SKILL.md`, `docs/team-workflow.md`. Test in `test/conflicts-cli.test.mjs`, `test/dashboard-planning.test.mjs`, `test/coordination-acceptance.test.mjs`.

**Interfaces** · `conflicts CHANGE --json` and `conflicts --feature ID --store PATH --map FILE --json` use `readConflicts(selection: ConflictSelection): ConflictReport`. Selection is `{cwd:string, change:string}` or `{feature:string, store:string, map:string}`.

- [ ] Add the regression case **incomplete mapped scans warn without changing approvals**. Assert the following against the fixture result.

```js
assert.ok(partial.gaps.length > 0);
assert.equal(approvalBefore, approvalAfter);
assert.equal(afterMapSwitch.cachedMatches, 0);
assert.equal(createdDependencies.length, 0);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/conflicts-cli.test.mjs test/dashboard-planning.test.mjs test/coordination-acceptance.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Read explicitly mapped feature manifests, approved shared contract and component snapshots. Exclude completed changes and retain coverage gaps for unresolved, unapproved or stale components. Avoid global registry guesses. Reject ambiguous scope, report a clear error for an unreadable target and partial success for unreadable peers.
- [ ] Expose an explicit scan action on the planning screen. Key results by connection generation and input revisions. Show evidence pairs, suggested review and stale status. Update planning skill examples and document that clear results cannot guarantee mergeability. Verify scheduling, token and approval state are identical before and after.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/conflicts-cli.ts src/cli.ts src/coordination.ts src/dashboard-planning.tsx src/dashboard-planning-reader.ts src/dashboard-planning-transport.ts skills/openspec-runner-plan/SKILL.md docs/team-workflow.md test/conflicts-cli.test.mjs test/dashboard-planning.test.mjs test/coordination-acceptance.test.mjs
git commit -m "Show advisory conflict reports in planning"
```

## Acceptance

Use three fixtures with the same API requirement, an unrelated repository and a missing mapped peer. Run `node bin/openspec-runner.js conflicts demo --json` and the shared form. Check deterministic output across two runs, visible omissions, unchanged repository and zero calls to external executables apart from authorized Git reads.

Run `pnpm test` before submission. Record the command, OS, CLI version, pass/fail/skip counts and any unverified platform in the review. Follow the [roadmap release checks](2026-12-12-openspec-roadmap.md#release-checks).
