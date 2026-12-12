# Reusable execution profiles implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expand reusable execution defaults into concrete, reviewable settings while retaining current model and verification rules.

**Architecture:** Treat profiles as an explicit planning operation that proposes concrete drafts for existing settings. Persist the chosen values through current validation, commit and approval flows. Never look up a mutable profile during worker start or resume.

**Tech Stack:** Node.js 22.13+, strict TypeScript ESM, pnpm, YAML, node:test and the existing React/Ink UI where applicable.

**Spec:** [Adoption design](../specs/2026-12-12-openspec-adoption-design.md). Read the shared rules and rollback section before starting.

**Sequence** · P2 · [Roadmap](2026-12-12-openspec-roadmap.md) · Requires [02 · Preset resolution and approval snapshots](2026-12-12-openspec-presets.md)

## Global Constraints

- Leave the existing model-policy profile format unchanged. Policy denial always wins. One implementation harness per change.
- No default profile, implicit classification, permission broadening, setup commands or hidden provider fallback. Keep existing verification commands.
- Keep published records and legacy defaults readable. Use temporary Git repositories, isolated configuration and fake providers for tests.

## Review Focus

- A model profile and an execution profile may share a name.
- A lower concurrency request could silently change other features sharing runner.yaml.
- A role override can leave an incompatible effort or context value.
- A linked manifest may disagree with committed checks.
- A profile edited after review must not retroactively affect a pinned job.

---

## Contracts and file ownership

Introduce an optional planning catalog in `openspec/execution-profiles.yaml` at the selected project root. A profile is a template for explicit settings, never an ambient runtime overlay. A reference selects an existing model-policy profile within its harness. Check actual task type and role policy for each generated tuple. Missing roles retain their concrete draft values or require explicit input. When no existing profile catalog is present, return an empty list and leave current planning behavior unchanged.

```yaml
version: 1
profiles:
  careful:
    maxParallel: 2
    maxFixRounds: 3
    requireIndependentReview: true
    roles:
      implementation: { harness: codex, modelProfile: standard }
      review: { harness: codex, modelProfile: thorough }
    requiredChecks:
      - [pnpm, test]
```

`maxParallel` currently belongs to project defaults. Offer a separate project-wide patch with impact review. Never simulate a per-change cap. Independent review means the existing fresh managed review session, including re-review after repair. Do not promise different providers. A missing required command is a diagnostic and a separately reviewable settings proposal. A proposal never runs the command.

### Task 1 · Parse the catalog and resolve concrete proposals

**Files** · create `src/execution-profiles.ts`, `src/model-policy.ts`, `src/planning-choice.ts`. Test in `test/execution-profiles.test.mjs`, `test/model-policy-resolution.test.mjs`.

**Interfaces** · `readExecutionProfiles(root:string): ExecutionCatalog` and `proposeExecutionProfile(input:{catalog:ExecutionCatalog,id:string,plan:Plan,settings:Partial<FeatureSettings>,managed:boolean}): ExecutionProposal`. Return `{roles, tasks, maxFixRounds, projectPatch, diagnostics, canApply, sourceDigest}` using current settings types.

- [ ] Add the regression case **model policy and complete explicit tuples override profile suggestions**. Assert the following against the fixture result.

```js
assert.equal(draft.roles.review.model, "approved-reviewer");
assert.equal(draft.roles.review.effort, undefined);
assert.equal(denied.canApply, false);
assert.equal(unmanagedRequiringReview.canApply, false);
assert.equal(duplicateKeys.accepted, false);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/execution-profiles.test.mjs test/model-policy-resolution.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Validate unique safe IDs, empty or unknown fields, YAML aliases, file size, symlinks, positive integer concurrency, nonnegative integer fix rounds, strict role mappings and argument arrays. Use the existing project path guards. Reject unsupported profile references and `requireIndependentReview: false` rather than relaxing review.
- [ ] Apply explicit per-task assignments first, then explicit role choices, then selected profile, then existing defaults. Replace whole model tuples when selector or harness changes. Preserve omission semantics for effort and context. Reuse the role/task policy evaluator with harness-qualified profile IDs. Test Codex, Claude, Copilot tier and unsupported VS Code profile paths.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/execution-profiles.ts src/model-policy.ts src/planning-choice.ts test/execution-profiles.test.mjs test/model-policy-resolution.test.mjs
git commit -m "Resolve execution templates under existing model policy"
```

### Task 2 · Produce reviewed local and Store drafts

**Files** · create `src/execution-profile-cli.ts`, `src/cli.ts`, `src/feature.ts`, `src/coordination-settings.ts`, `src/execution-settings.ts`, `src/store-settings.ts`, `src/coordination.ts`. Test in `test/execution-profile-cli.test.mjs`, `test/coordination-settings.test.mjs`, `test/execution-settings.test.mjs`.

**Interfaces** · `execution-profile preview CHANGE --profile ID [--file SETTINGS] --dry-run --json` returns a concrete local approval draft, named one-file patches and impact diagnostics. For `--store PATH --feature ID --component ID` return a manifest settings patch and explicit project selection.

- [ ] Add the regression case **profile preview discloses project-wide effects and preserves imported settings**. Assert the following against the fixture result.

```js
assert.equal(preview.projectImpact.includes("other-feature"), true);
assert.equal(preview.gitHead, originalHead);
assert.equal(changedCatalog.confirmedWrites, 0);
assert.deepEqual(resumed.argv, originalArgv);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/execution-profile-cli.test.mjs test/coordination-settings.test.mjs test/execution-settings.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Bind proposal freshness to catalog bytes, plan inputs, policy digest, current settings and selected scope. Report missing checks, lower fix limit than historical rounds, conflicting setup/check order, active work and a project-wide maxParallel change. Expose patches independently through existing edit commands. Require reviewing and committing project changes before downstream settings validation.
- [ ] Present profile name and source digest in preview provenance. Carry concrete values into `Feature.planPreview` or committed manifest settings. Confirm existing local, linked and Store paths bind every effective value. A catalog-only edit invalidates an open draft but does not invalidate a completed expansion. Re-resolve on reselect, never on resume.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/execution-profile-cli.ts src/cli.ts src/feature.ts src/coordination-settings.ts src/execution-settings.ts src/store-settings.ts src/coordination.ts test/execution-profile-cli.test.mjs test/coordination-settings.test.mjs test/execution-settings.test.mjs
git commit -m "Preview profile effects as concrete settings drafts"
```

### Task 3 · Expose explicit profile selection

**Files** · `src/dashboard-planning.tsx`, `src/dashboard-planning-forms.ts`, `src/dashboard-planning-transport.ts`, `skills/openspec-runner-plan/SKILL.md`, `docs/model-policy-guide.md`, `docs/dashboard-guide.md`. Test in `test/dashboard-execution-profiles.test.mjs`, `test/dashboard-planning-interaction.test.mjs`, `test/model-policy-examples.test.mjs`.

**Interfaces** · Consume `ExecutionProposal` in a separate execution-template selector inside Planning & Models. Keep model-profile controls unchanged.

- [ ] Add the regression case **selection previews source and conflicts without saving or running checks**. Assert the following against the fixture result.

```js
assert.equal(view.selectedExecutionProfile, "careful");
assert.equal(view.canApprove, false);
assert.equal(afterCancel.draft, originalDraft);
assert.equal(commandExecutions, 0);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/dashboard-execution-profiles.test.mjs test/dashboard-planning-interaction.test.mjs test/model-policy-examples.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Show inherited vs explicit choices, role and task differences, policy denials, missing verification commands and project-wide impacts. Revalidate on selection change and clear stale preview before editing. Saving remains a separate confirmed action per affected file.
- [ ] Document how to apply the sample in a disposable managed feature, how to cancel a draft and why managed review cannot be disabled. Ensure the example references fixture profiles that actually exist.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/dashboard-planning.tsx src/dashboard-planning-forms.ts src/dashboard-planning-transport.ts skills/openspec-runner-plan/SKILL.md docs/model-policy-guide.md docs/dashboard-guide.md test/dashboard-execution-profiles.test.mjs test/dashboard-planning-interaction.test.mjs test/model-policy-examples.test.mjs
git commit -m "Expose reusable execution templates in planning"
```

## Acceptance

Run `node bin/openspec-runner.js execution-profile preview demo --profile careful --dry-run --json` in local and Store fixtures. Review and apply the separate proposed changes, then compare existing feature or coordination approval JSON to the selected concrete values. Change the catalog after approval and confirm launch and resume keep those values.

Run `pnpm test` before submission. Record the command, OS, CLI version, pass/fail/skip counts and any unverified platform in the review. Follow the [roadmap release checks](2026-12-12-openspec-roadmap.md#release-checks).
