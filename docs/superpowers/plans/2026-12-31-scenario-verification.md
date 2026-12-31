# Scenario Verification and Traceability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show which proposed behaviors may disappear, which tasks and tests cover each scenario, and exactly what verification ran on the result under review.

**Architecture:** Parse once per input and project separate conflict, drift and delivery views. Observe existing verification calls under the owning runtime lock and join explicit scenario mappings to one revision-qualified run. Use the same pure projections for active review, completed reports and the dashboard.

**Tech Stack:** Node.js 22.13+, strict TypeScript ESM, pnpm, Git, Node's built-in test runner and the existing Ink dashboard.

**Spec:** [Scenario verification design](../specs/2026-12-31-scenario-verification-design.md). Read decisions A–E and the example before implementation. Paths below are repository-relative at `589b3aa`.

## Global Constraints

- Node.js 22.13+, strict TypeScript ESM, pnpm, Git and `node:test`. No new runtime dependency in this proposal.
- Keep scenario findings advisory. Preserve existing command failures, approval tokens, fingerprints, readiness rules, integration ordering, human consent, Store ownership and archive checks.
- Preserve the current CLI and version 1 delivery report envelope. Store new evidence under the selected runner state directory. Keep existing Store contracts and past approvals readable without migration.
- Never execute commands from a spec, mapping or report. Preserve the configured verification command list and existing number of executions. Passive inspection creates no files and invokes no providers or checks.
- Use temporary repositories and fake tools. Run `pnpm test` natively and exercise changed CLI paths with `--json` or `--dry-run`.

## Review Focus

1. A fenced example links a real task to a fictitious requirement. Both readers must ignore it, including after CRLF conversion (tasks 1–2).
2. A new plan loses a scenario before any approval exists. Compare with the canonical planning commit even if approval history is absent (tasks 3–4).
3. Identical titles and task numbers occur in multiple Store components. No cross-component matches or fallback to a code checkout (tasks 4, 8 and 10).
4. A merge commits before the coordinator saves state, or a retry dies after starting. Preserve uncertainty and avoid double execution during commit recovery (tasks 5–7).
5. An earlier green result survives a repair, duplicate test name or missing receipt. It must never turn the current scenario green (tasks 8–10).

---

## Delivery sequence and ownership

| Increment | Tasks | Main modules | Independently shippable outcome |
|---|---|---|---|
| Shared scanner | 1–2 | `specification.ts`, `conflict-sources.ts`, `delivery-report.ts` | Correct requirement links without new settings |
| Regression diagnostics | 3–4 | `scenario-diff.ts`, `scenario-sources.ts`, CLI adapters | Warnings at first approval and subsequent plan diff |
| Durable results | 5–7 | `system.ts`, `verification-runs.ts`, `runner.ts`, `feature.ts`, report projection | Inspect every configured check without a named reporter |
| Scenario traceability | 8–10 | `scenario-mapping.ts`, `scenario-results.ts`, `scenario-coverage.ts`, review and delivery views | Inspect test mappings, current results and evidence gaps |

Implement tasks 1–4, then 5–7, then 8–10. The receipt writer in task 5 can be tested independently. Task 9 joins the two lines of work. Each task includes a focused build and test command. Run the command once after adding the failing test and again after implementation. A missing export may be the first failure. Verify a behavioral assertion fails before completing the implementation. Do not edit `dist/`.

Use `test/helpers/feature-fixture.mjs`, `test/helpers/delivery-fixture.mjs` and `test/helpers/coordination-fixture.mjs` for Git and approval lifecycles. Keep the repository's existing fake executables, Windows command resolution and isolated environment. CLI examples use the built `bin/openspec-runner.js` from the fixture checkout via its absolute path. Uppercase paths in examples stand for fixture values.

### Task 1 · Parse specification structure without reading the filesystem

**Files** · Create `src/specification.ts`.

**Tests** · `test/specification.test.mjs`

**Interfaces** · Export `markdownLines(text: string): MarkdownLine[]` with `{ line: number, raw: string, quoted: boolean }` for unfenced lines and `parseSpecification(text: string): ParsedSpec`. Define `Heading = { title: string, line: number }`, `Scenario = Heading & { tasks: string[], bodyDigest: string }`, `Requirement = Heading & { section: "added" | "modified" | "removed" | "renamed" | "other", tasks: string[], scenarios: Scenario[] }`, and `ParsedSpec = { requirements: Requirement[], renames: { from: string, to: string, line: number }[], gaps: string[] }`.

- [ ] **Write the failing case.** Add `does not promote examples or leak task links across headings`. Run both assertions with LF and CRLF.

```js
const source = ["## MODIFIED Requirements", "### Requirement: Login", "Tasks: 1.1",
  "#### Scenario: Reject", "Task: 1.2", "~~~md", "### Requirement: Example",
  "Tasks: 9.9", "~~~", "#### Scenario: Accept"];
const { requirements: rows } = parseSpecification(source.join("\n"));
assert.deepEqual(rows.map(r => [r.title, r.line, r.tasks]), [["Login", 2, ["1.1"]]]);
assert.deepEqual(rows[0].scenarios.map(s => [s.line, s.tasks]), [[4, ["1.2"]], [10, []]]);
```
- [ ] **Verify red.** Run `pnpm run build && node test/helpers/run-tests.mjs test/specification.test.mjs` and confirm the failure above.
- [ ] Track fence character, minimum closing width and quote depth. Test shorter closing runs, quoted fences, triple backticks, unclosed fences and indented examples. Preserve one-based original line numbers. Keep task checkbox parsing in `task-source.ts` unchanged.
- [ ] Recognize heading levels and reset scope at equal or higher headings, including unrelated headings. Parse `## RENAMED Requirements` FROM/TO pairs, including backtick-wrapped `### Requirement:` names. Surface incomplete pairs and orphan scenarios as gaps. Keep duplicate titles as separate records.
- [ ] Normalize heading whitespace and trailing hashes. Parse only the existing anchored numeric task-list grammar and deduplicate in source order. Compute a SHA-256 digest over LF-normalized scenario body text excluding explicit task metadata and outer blank lines. Preserve code examples inside the body digest. Assert task-only changes leave the body digest unchanged.
- [ ] **Verify green.** Repeat the focused command. Require every new assertion and existing fixture to pass.
- [ ] **Commit** only the listed changes after reviewing the diff. Use `Parse OpenSpec requirements and scenarios consistently`.

### Task 2 · Correct conflict and delivery readers together

**Files** · Modify `src/conflict-sources.ts`, `src/delivery-report.ts` and `docs/delivery-summary-guide.md`.

**Tests** · `test/change-conflicts.test.mjs`, `test/delivery-report.test.mjs`, `test/conflicts-cli.test.mjs`

**Interfaces** · Consume `markdownLines` and `parseSpecification` from task 1. Keep `extractSignals`, `Projection.requirements` and `collectDeliveryReport` signatures. Use `committedTreeEntries` and `committedBlobs` from `src/openspec-context.ts` for exact local content.

- [ ] **Write the failing case.** Use `integratedFixture(t)` to commit the following six-line-prefix reproduction and set the fixture state's head to that commit as in the existing numeric-link test. The current report links the example at line 6.

```js
const spec = "### Requirement: Real\n#### Scenario: First\n#### Scenario: Second\n\n~~~md\n### Requirement: Example\nTasks: 1.1\n~~~\n";
// Collect the report from the new fixture head.
assert.equal(report.rows.filter(r => r.section === "requirement links").length, 0);
assert.equal(report.references.filter(r => r.id.startsWith("requirement:")).length, 1);
assert.ok(report.gaps.some(g => g.includes("1 unlinked")));
```
- [ ] **Verify red.** Run `pnpm run build && node test/helpers/run-tests.mjs test/change-conflicts.test.mjs test/delivery-report.test.mjs test/conflicts-cli.test.mjs` and confirm the failure above.
- [ ] Use parsed headings for requirement signals and unfenced lines for existing component, path and migration heuristics. Preserve capability keys, path validation, scan budgets and the quoted-example regression test.
- [ ] Replace the delivery regex loop with the parser. Use exact blobs instead of `git(..., "show", ...)` because `git` trims leading blank lines. Retain legacy `spec.md` outside the standard capability layout for requirement links, existing scoped reference IDs and one-based locations.
- [ ] Project the union of parent and child numeric links once per requirement and task. Moving the link outside the fence must produce exactly one real link. A baseline, unknown ID, failed attempt or another component’s task must produce none. Verify that a leading blank line shifts the citation by one.
- [ ] Document the corrected example, inherited task links and possible regenerated report digest change. Do not edit existing exports.
- [ ] **Verify green.** Repeat the focused command. Require every new assertion and existing fixture to pass.
- [ ] **Commit** only the listed changes after reviewing the diff. Use `Exclude Markdown examples from requirement evidence`.

### Task 3 · Compare modified requirements with canonical behavior

**Files** · Create `src/scenario-diff.ts` and `src/scenario-sources.ts`.

**Tests** · `test/scenario-diff.test.mjs`, `test/scenario-sources.test.mjs`

**Interfaces** · Use task 1 plus `ContextFile` and `committedTreeEntries` from `src/openspec-context.ts`. Export `compareScenarios(input: { scope: string, capability: string, canonical?: ContextFile, delta: ContextFile }): ScenarioFinding[]` and `inspectScenarios(input: { root: string, openspecRoot: string, revision: string, scope: string, change: string, files: ContextFile[] }): ScenarioInspection`. Return `{ scope, revision, findings, gaps: string[] }`. Use this shape for each finding.

```ts
type SourceHeading = { path: string, line: number };
type ScenarioFinding = {
  kind: "added" | "changed" | "omitted" | "removed" | "renamed" | "unknown",
  capability: string, requirement: string, scenario?: string,
  before?: SourceHeading, after: SourceHeading, tasks: string[],
};
```

- [ ] **Write the failing case.** Add `the first proposal can omit canonical behavior`. Under `Session expiry`, keep `Expired token` but drop `Revoked token`. Require `assert.deepEqual(findings.map(f => [f.kind, f.scenario, f.before.line, f.after.line]), [["omitted", "Revoked token", 4, 2]])` when the old scenario starts at line 4 and the modified requirement at line 2. No approval fixture is allowed in this test.
- [ ] **Verify red.** Run `pnpm run build && node test/helpers/run-tests.mjs test/scenario-diff.test.mjs test/scenario-sources.test.mjs` and confirm the failure above.
- [ ] Index by exact scoped capability and normalized requirement name. For MODIFIED compare each unique old scenario with its replacement. Emit `omitted` at the new requirement, `changed` for body edits, `added` for new scenarios, `removed` for explicit requirement removals and `renamed` for declared pairs. An undeclared scenario rename yields omitted plus added. Include parent and linked child tasks only from the candidate. Sort by scope, path, line, kind and title using ordinal comparison.
- [ ] Require a unique baseline for MODIFIED. For absent baselines, duplicates, orphan headings and ambiguous rename pairs emit `unknown` at the affected heading with a gap. Never infer a match by order. A new ADDED requirement is valid without a baseline. Test each branch, identical titles across capabilities and unchanged behavior.
- [ ] Resolve only `<openspecRoot>/changes/<change>/specs/<capability>/spec.md` against `<openspecRoot>/specs/<capability>/spec.md`. Read regular UTF-8 blobs by full object ID. Validate paths and reject mode 120000, Git links, invalid encoding and unexpected layouts. Cap new reads at 1 MiB per file and 32 MiB per inspection, counting cache hits. Check sizes before reading. For missing evidence return redacted gaps, preserving valid findings in other capabilities.
- [ ] Verify a dirty canonical checkout and an uncommitted replacement in a Store component cannot override the supplied revision. Assert no file writes, remote calls or OpenSpec subprocesses from the comparison.
- [ ] **Verify green.** Repeat the focused command. Require every new assertion and existing fixture to pass.
- [ ] **Commit** only the listed changes after reviewing the diff. Use `Detect scenarios omitted by OpenSpec deltas`.

### Task 4 · Expose diagnostics at first approval and during drift inspection

**Files** · Modify `src/plan-diff-cli.ts`, `src/planning-source.ts`, `src/cli.ts`, `src/linked-cli.ts`, `src/scenario-sources.ts`, `docs/user-guide.md` and `docs/team-workflow-reference.md`.

**Tests** · `test/plan-diff-cli.test.mjs`, `test/coordination-cli.test.mjs`, `test/feature-preflight.test.mjs`, `test/planning-source.test.mjs`

**Interfaces** · Add `scenarioReview?: ScenarioInspection[]` to the returned `Diagnosis` and to approval CLI dry-run output only. Add an optional third argument `inspectFiles?: (files: ContextFile[]) => void` to `currentStoreInventory`. Consume the task 3 inspector. Leave `Feature.planPreview`, `Coordination.approvalPreview` and `approvalConsentPayload` unchanged.

- [ ] **Write the failing case.** Add `first approval warns while token and artifacts remain unchanged`. Assert `preview.scenarioReview[0].findings[0].kind === "omitted"` and `preview.token === original.token` against `verifiedPlanPreview`. Confirm using that token. Assert `Object.hasOwn(approval, "scenarioReview") === false` and zero new inventory writes during preview.
- [ ] **Verify red.** Run `pnpm run build && node test/helpers/run-tests.mjs test/plan-diff-cli.test.mjs test/coordination-cli.test.mjs test/feature-preflight.test.mjs test/planning-source.test.mjs` and confirm the failure above.
- [ ] Decorate the successful CLI dry-run result after `verifiedPlanPreview` with committed HEAD inputs from the same planning checkout. Confirm HEAD and plan fingerprint are unchanged across inspection. Detect a race as a gap. Strip controls and bound displayed heading text to 200 characters after matching. Never send body text, rules or command strings to diagnostic output. Never use an old integration base as the candidate planning revision.
- [ ] Decorate `coordination approve` dry runs after `verifiedApprovalPreview`. Use the shared contract revision, supplied project context and each v2 component’s `planningSource.files`, `openspecRoot` and revision at its own Store root. Keep `shared` and `component/<id>` scopes disjoint. Unknown ownership yields an explicit gap.
- [ ] In `readPlanDiff`, attach the independent inspection even when the prior inventory is unavailable but a valid candidate exists. For local candidates verify reads against `after.files` using existing digest rules and checked paths. For Store candidates call the new observer on the validated candidate in `currentStoreInventory`. Never use imported source bytes as the current candidate by accident.
- [ ] Test two components with the same capability and task 1.1 where only one loses behavior. Assert unchanged `baseline`, `entries`, `affected`, `next`, exit code, token and approval serialization with or without advisory findings. Keep missing selectors and invalid bindings fail-closed.
- [ ] Exercise and document `feature approve demo --file SETTINGS --dry-run --json`, `plan diff demo --json` and `coordination approve FEATURE --store STORE --map MAP --dry-run --json` in fixtures. Confirm no extra provider probes and that passive reads leave Git and state untouched.
- [ ] **Verify green.** Repeat the focused command. Require every new assertion and existing fixture to pass.
- [ ] **Commit** only the listed changes after reviewing the diff. Use `Show scenario regression warnings before approval`.

### Task 5 · Capture command outcomes and recoverable run history

**Files** · Create `src/verification-runs.ts`. Modify `src/system.ts` and `src/runner.ts` (state type and decoding only in this task).

**Tests** · `test/verification-runs.test.mjs`, `test/feature-contract.test.mjs`

**Interfaces** · Export `runCheck(argv: string[], cwd: string): CheckResult` in `system.ts`. Use `CheckResult = { stdout: string, exitCode: number | null, failure?: Error }` only in memory. In `verification-runs.ts` export `executeChecks(input: CheckInput, owner?: CheckOwner): VerificationRun`, `readRun(dir: string, ref: RunRef): VerificationRun | undefined` and `CheckOwner = { dir: string, state: State, save: () => void, warn: (message: string) => void }`. Use the following contracts for the tests and implementation.

```ts
type CheckPhase = "task" | "repair" | "final" | "pre-archive" | "post-archive";
type CheckInput = {
  cwd: string, change: string, fingerprint: string, commands: string[][],
  phase: CheckPhase, subject: string, scope: string, expectedHead: string,
};
type RunRef = {
  id: string, sequence: number, phase: CheckPhase, subject: string,
  scope: string, fingerprint: string, expectedHead: string, digest?: string,
};
type Observation = {
  ordinal: number, startedAt: string, elapsedMs?: number,
  outcome: "started" | "passed" | "failed" | "unavailable", exitCode?: number,
  head?: string, tree?: string, basis: "merge-tree" | "commit" | "uncertain",
};
type VerificationRun = Omit<RunRef, "digest"> & {
  version: 1, change: string, commandDigest: string, expectedCount: number,
  observations: Observation[],
};
```

- [ ] **Write the failing case.** Add `a failed command preserves prior successes and stops the list`. Run temporary scripts returning 0, 7 and a sentinel. Catch the original exception at the caller and read the failed run back through its saved reference. Require `assert.deepEqual(run.observations.map(o => o.exitCode), [0, 7])` and no sentinel. A missing executable must produce `unavailable`, never exit 1 by assumption.
- [ ] **Verify red.** Run `pnpm run build && node test/helpers/run-tests.mjs test/verification-runs.test.mjs test/feature-contract.test.mjs` and confirm the failure above.
- [ ] Share the `runRaw` command resolution, environment, hidden Windows invocation, encoding, buffer and failure formatting. Extract numeric status from the original process error before formatting. Leave `run` and `runRaw` behavior intact. Never serialize the transient result object, command, output or exception.
- [ ] Add optional `State.verificationRuns?: RunRef[]`. Validate UUID, sequence, owner scope and digests before use. Legacy state has no runs. Use type-only imports to avoid a runner dependency cycle. Hash the local change or Store feature/component/assignment tuple as scope. Use `hashParts` from `src/lifecycle-actions.ts` on the ordered argv arrays for `commandDigest`. Allocate sequence `max + 1` starting at 1 and a fresh UUID under the owner lock. Use one-based ordinals, UTC ISO timestamps and monotonic elapsed time. Save the reference without a digest first. Empty command lists create no run.
- [ ] Use `atomic` and guarded, non-redirected `<dir>/verification/<uuid>.json` paths. Save the run with a started observation immediately before each launch, then replace with its result before proceeding or rethrowing. Hash the final canonical run into the owner reference and save on terminal success or failure. Treat missing digest, bad contents, mismatched owner or interrupted writes as incomplete. Preserve partial records for diagnosis. Treat a malformed advisory reference as a gap for its scope, preserving access to valid legacy runner state. A subsequent invocation appends a new reference. Never scan for unreferenced files to promote results.
- [ ] Before and after each command observe HEAD, staged tree and working state through the system adapter. For task and repair use `git write-tree` only during the mutation, require unchanged staged tree, expected parent and no unstaged or untracked files. For clean commit checks use `HEAD^{tree}` and verify expected HEAD and cleanliness at both ends. Otherwise report `uncertain`. Limit durations to nonnegative integer milliseconds. Never create an object during a passive read.
- [ ] Return an in-memory run for previews and empty lists. Give it sequence 0 and a transient UUID. Never store it or use an empty list to infer a pass. Assert that a lost sidecar write cannot silently become complete on a later write within the same run. Bound sidecar reads to 4 MiB before parsing and verify the run identity, ordinal ordering and saved digest before trusting any result. Mark oversized records incomplete and retain a gap.
- [ ] Inject a sidecar write failure, corrupt digest, redirected path, lost command finish and failed owner save. Sidecar failure leaves the reference incomplete, warns without revealing paths and preserves check behavior. State-save failure propagates. With no owner, perform only the existing command executions and return in-memory observations. Assert no receipt files or owner saves.
- [ ] **Verify green.** Repeat the focused command. Require every new assertion and existing fixture to pass.
- [ ] **Commit** only the listed changes after reviewing the diff. Use `Record recoverable verification command observations`.

### Task 6 · Instrument the existing integration, final and archive paths

**Files** · Modify `src/runner.ts`, `src/feature.ts` and `src/verification-runs.ts`.

**Tests** · `test/runner.test.mjs`, `test/feature.test.mjs`, `test/store-execution.test.mjs`, `test/verification-runs.test.mjs`

**Interfaces** · Consume task 5. Add `Runner.verifyConfigured(input: CheckInput, state?: State): VerificationRun` and a private `Feature.checkedFinal(change: string, record?: { phase: "final" | "pre-archive", state: State })`. Keep public `finalPreview(change)` ephemeral and preserve its token payload. Durable calls require `runner.inMutation` and the live execution state.

- [ ] **Write the failing case.** Add `commit recovery never fabricates or repeats a check`. Count command executions, interrupt after Git commit and before state save, then continue. Assert one run for the original attempt, `basis === "merge-tree"`, `tree !== git(root, "rev-parse", "HEAD^{tree}")` after the local checkbox edit, and no second command. Also test an interrupted checking phase followed by an explicit retry.
- [ ] **Verify red.** Run `pnpm run build && node test/helpers/run-tests.mjs test/runner.test.mjs test/feature.test.mjs test/store-execution.test.mjs test/verification-runs.test.mjs` and confirm the failure above.
- [ ] Replace the task loop in `Runner` and repair loop in `Feature` without moving either across a transaction boundary. Use task attempt or repair job ID as subject and `transaction.before` as expected head. Keep all existing fingerprint, index, conflict, abort, commit-marker and ancestry checks. Assert rechecking after a failure gets a distinct sequence.
- [ ] Preserve the preflight calls outside the lock and all dry runs as ephemeral. At locked final confirmation pass the freshly read execution state to `checkedFinal`. At the locked archive recheck pass the same `r` that the archive transaction will later save. Validate the passed state against `allImplemented` and use its review ID and current head. Keep `digest(snapshot)` unchanged. A rejected token cannot authorize transition. Label command observations separately from final approval. Never let an earlier state object overwrite newly saved run references.
- [ ] Instrument post-archive commands using the archive marker and actual archive commit. Keep strict OpenSpec validation and final clean checks in their existing order. Test a failed post-archive run, explicit recovery and a completed archive no-op. Compare invocation counts with the original loops. Check `feature approve demo --final --dry-run --json` and archive preview write no receipts.
- [ ] Use `runner.repo.stateDir` for every write. It already selects the assignment runtime in Store execution. Test a task and repair in that mode, verifying no runner metadata appears in the code checkout or tracked Store project. Do not wrap setup, worker reports, coordinator verification or lifecycle hooks.
- [ ] **Verify green.** Repeat the focused command. Require every new assertion and existing fixture to pass.
- [ ] **Commit** only the listed changes after reviewing the diff. Use `Preserve verification evidence across runner transactions`.

### Task 7 · Expose independent checks in completed delivery reports

**Files** · Modify `src/delivery-report.ts`, `src/summary-render.ts`, `src/dashboard-view.ts` and `docs/delivery-summary-guide.md`.

**Tests** · `test/delivery-report.test.mjs`, `test/delivery-report-cli.test.mjs`, `test/delivery-report-dashboard.test.mjs`

**Interfaces** · Use `readRun` and task 6 subjects. Add `Projection.checkRun(run: VerificationRun, ref: RunRef): void`. Retain the `checks` section, `runner-record` authority, `DeliveryReport.version === 1`, `deliveryReportDigest` and summary source identity.

- [ ] **Write the failing case.** Add `a real exit differs from a reported check and pre-commit evidence`. Assert a task report contains the selected attempt only, `rows.some(r => r.authority === "runner-record" && /merge-tree/.test(r.claim))`, valid references, and zero matches for sentinel secrets in exported files. A worker process exit alone leaves the independent-check gap.
- [ ] **Verify red.** Run `pnpm run build && node test/helpers/run-tests.mjs test/delivery-report.test.mjs test/delivery-report-cli.test.mjs test/delivery-report-dashboard.test.mjs` and confirm the failure above.
- [ ] Filter by bound scope, change, subject and fingerprint. Resolve the selected task through its integration reference. If `summary-evidence.ts` fell back to the worker commit, label integration evidence unavailable and do not use that fallback as the task verification target. Keep failed attempts visible in full history but distinct from integrated work. Emit a check reference per run and ordinal. Set its commit only for a verified commit observation. Show phase, ordinal, exit or unknown, and tree identity separately. Preserve prior submission, acceptance and tuple evidence.
- [ ] Show damaged, missing or partial runs as gaps. Count only real numeric completed command outcomes toward independent exit evidence. Do not equate a recorded failure with successful verification. Keep old narratives and raw logs out of the projection. Ensure Markdown and dashboard show phase and evidence origin.
- [ ] Run `summary demo --delivery-report --json`, `summary demo --task 1.1 --delivery-report --json` and `summary demo --delivery-report --export NEW_DIR` on completed fixtures. Assert stable digest under repeated reads and rejection of an export when evidence changes between preview and write. Document historical gaps.
- [ ] **Verify green.** Repeat the focused command. Require every new assertion and existing fixture to pass.
- [ ] **Commit** only the listed changes after reviewing the diff. Use `Show revision-specific verification in delivery reports`.

### Task 8 · Resolve approved scenario mappings and focused task context

**Files** · Create `src/scenario-mapping.ts`. Modify `src/scenario-sources.ts`, `src/runner.ts`, `src/feature.ts` and `docs/user-guide.md`.

**Tests** · `test/scenario-mapping.test.mjs`, `test/planning-source.test.mjs`, `test/runner.test.mjs`, `test/store-execution.test.mjs`

**Interfaces** · Export `buildScenarioIndex(input: { scope: string, changeDir: string, files: ContextFile[] }): ScenarioIndex` and `taskReadingList(index: ScenarioIndex, task: string): string[]`. Define `ScenarioIndex = { rows: ScenarioLink[], gaps: string[] }` and `ScenarioLink = { id: string, path: string, line: number, tasks: string[], tests: string[], mapping: "mapped" | "unmapped" | "ambiguous" }`. Export `testKey(classname: string, name: string): string` for task 9.

- [ ] **Write the failing case.** Add `a committed mapping belongs to its capability and component`. Commit design D’s example twice, once for `api` and once for `web`. Require distinct scenario IDs, one mapped case each and zero links across components. Rename only the API scenario. Assert its mapping is unresolved, the web case is unchanged and an uncommitted mapping cannot repair approved evidence.
- [ ] **Verify red.** Run `pnpm run build && node test/helpers/run-tests.mjs test/scenario-mapping.test.mjs test/planning-source.test.mjs test/runner.test.mjs test/store-execution.test.mjs` and confirm the failure above.
- [ ] In the mapping reader, read only the optional `<changeDir>/scenario-tests.json` from selected plan files. Validate a maximum 1 MiB of UTF-8, the exact shape in design D, nonempty scenario and test names, an optional empty class name and no control characters. Keep exact test strings, default missing class to empty. Invalid or unknown associations become gaps. Never execute or resolve paths from test strings.
- [ ] Use `hashParts` over scope, change, capability, normalized requirement and scenario for logical IDs, omitting the active/archive directory prefix. For tests hash the exact class and name pair with a distinct domain prefix. Duplicate scenarios, duplicate mapping rows or repeated pairs within a row are ambiguous. Allow one test to be named by multiple scenarios. Missing mapping means unmapped. Exclude removed requirements from the current denominator.
- [ ] Read only the committed active or recorded archived change directory in local mode and the selected `planningSource.files` in Store mode. Check the approved plan identity first. Verify existing local and Store plan selection includes the mapping and changing it invalidates approval through ordinary fingerprint checks. Preserve existing fingerprints when absent. Add a Store selection regression test.
- [ ] Append at most 12 approved path-and-line references to implementation prompts for the selected task and an index summary to the feature reviewer prompt. Use task IDs, validated relative paths and numeric locations only. Omit additions on uncertainty, retain the full-plan instruction and keep existing begin/report commands byte-identical. Document the optional mapping and the effect of editing it.
- [ ] **Verify green.** Repeat the focused command. Require every new assertion and existing fixture to pass.
- [ ] **Commit** only the listed changes after reviewing the diff. Use `Link approved scenarios to named tests and task context`.

### Task 9 · Resolve named test observations without inferring a pass

**Files** · Create `src/scenario-results.ts` and `src/scenario-coverage.ts`. Modify `src/verification-runs.ts` and `docs/delivery-summary-guide.md`.

**Tests** · `test/scenario-results.test.mjs`, `test/scenario-coverage.test.mjs`, `test/verification-runs.test.mjs`

**Interfaces** · Export `parseNamedResults(stdout: string): NamedResults` and `projectCoverage(index: ScenarioIndex, target: CoverageTarget, runs: RunEvidence[]): ScenarioVerdict[]`. Extend `Observation` with optional `named?: NamedResults`. Inputs are task 5 references and task 8 identities.

```ts
type NamedResults = {
  status: "absent" | "invalid" | "reported",
  cases: { key: string, outcome: "passed" | "failed" | "error" | "skipped" }[],
};
type CoverageTarget = {
  scope: string, fingerprint: string, head: string, commandDigest: string,
  phases: CheckPhase[], subjects: string[],
};
type RunEvidence = { ref: RunRef, run?: VerificationRun };
type ScenarioVerdict = {
  id: string, mapping: ScenarioLink["mapping"],
  freshness: "current" | "stale" | "pre-commit" | "unknown",
  outcome: "passed" | "failed" | "skipped" | "ambiguous" | "missing" | "unknown",
  missing: number, skipped: number, failed: number, ambiguous: number, runId?: string,
};
```

- [ ] **Write the failing case.** Add `never combine results across revisions or retries`. Map two tests. Assert the verdict is `passed` for one exact successful run containing both. Then add a newer incomplete reference and assert `unknown`. Test one case per run, wrong command digest, changed assignment, skipped case, failure plus missing case, duplicated identity, old green after repair and a passing pre-commit tree.
- [ ] **Verify red.** Run `pnpm run build && node test/helpers/run-tests.mjs test/scenario-results.test.mjs test/scenario-coverage.test.mjs test/verification-runs.test.mjs` and confirm the failure above.
- [ ] Parse at most one `OPENSPEC_RUNNER_RESULTS_V1=` line at column zero per invocation as in design D. Require a single object with `tests` only, at most 1 MiB and 5,000 entries, each with exact class/name/outcome fields and the task 8 string rules. Reject unknown properties, duplicate envelopes, malformed or oversize input as invalid. Ignore all other output and preserve repeated test identities for ambiguity. Hash names before persistence. Reject evidence exceeding 5,000 named observations across a single run as an explicit gap.
- [ ] Consume `runCheck` stdout on successful and failed invocations before discarding it. Do not change command behavior or parse worker prose. Keep partial failures visible. Persist only the hashes of case names and the allowed outcome enum. Assert the persisted JSON excludes raw case names, absolute paths, stdout, stderr and secrets. Old observations missing named data behave as absent.
- [ ] Select by scope, phase and subject first, then newest sequence. Validate fingerprint, list digest, expected head and completion against that selection. For task or repair observations classify `merge-tree` as pre-commit before comparing the parent to the resulting commit. A missing latest sidecar is unknown. An old head is stale. Only complete exact observations count for a current pass. Older and pre-commit results remain separately inspectable. Never search backwards for a pass.
- [ ] Group by exact test key across the run. Repeated keys are ambiguous. Count missing, failed/error, skipped and ambiguous independently. Surface unique failure first, then ambiguity, skip, missing and unknown. Require all commands successful and all expected cases uniquely passing for `passed`. No mapping, no tests, invalid envelopes, uncertain basis or any missing required proof preclude a pass. Document the reporter protocol with a small project-side example.
- [ ] **Verify green.** Repeat the focused command. Require every new assertion and existing fixture to pass.
- [ ] **Commit** only the listed changes after reviewing the diff. Use `Qualify named test outcomes by run and revision`.

### Task 10 · Deliver the same verdicts to review, handoff and dashboard

**Files** · Modify `src/scenario-coverage.ts`, `src/feature.ts`, `src/cli.ts`, `src/delivery-report.ts`, `src/summary-render.ts`, `src/dashboard-view.ts`, `src/dashboard-action-runner.ts`, `docs/dashboard-guide.md`, `docs/delivery-summary-guide.md` and `docs/DOCUMENTED_LIMITS.md`.

**Tests** · `test/scenario-lifecycle.test.mjs`, `test/delivery-report-cli.test.mjs`, `test/delivery-report-dashboard.test.mjs`, `test/summary-shared.test.mjs`, `test/feature.test.mjs`

**Interfaces** · Use tasks 7–9. Add `scenarioCoverage` to the final preview after token computation. Return `{ target: string, source: "preview", rows: ScenarioVerdict[], gaps: string[] }` where `target` is the reviewed commit. Add `path` and `line` to each displayed verdict by joining the scenario ID with `ScenarioIndex.rows`. Add `scenarios` and `scenario tests` sections to `DeliveryReport.rows` and counts to `deliveryPanel`. Retain the existing digest algorithm.

- [ ] **Write the failing case.** Add `coverage survives review, repair and archive without crossing revisions`. Use disposable fake commands emitting design D’s line. Assert a preview shows current results without saving, confirmation persists them, and a subsequent archive identifies reviewed and archived revisions separately. Include a prior failed review and repair before final approval. In a second fixture delete a referenced sidecar and require an explicit gap on every view.
- [ ] **Verify red.** Run `pnpm run build && node test/helpers/run-tests.mjs test/scenario-lifecycle.test.mjs test/delivery-report-cli.test.mjs test/delivery-report-dashboard.test.mjs test/summary-shared.test.mjs test/feature.test.mjs` and confirm the failure above.
- [ ] For active review use the approved scenario index and selected local evidence directly. Do not lift the completion guard in `collectLocalSummary`. For a successful final dry run project only that invocation as ephemeral, never a prior successful run. Preserve existing check-failure exits and final approval token inputs. Verify the same approved plan and head produce the same token with and without the projection.
- [ ] Use the original change name in logical IDs, including after archival. Resolve file content through the recorded archive path at the verified result commit. For a task report, include only its explicitly linked scenarios and scoped gaps. For a whole change, include unassigned scenarios as gaps. If an unmanaged batch has only pre-commit runs, show that evidence and leave exact-commit coverage unknown.
- [ ] In completed reports choose the verified task integration commit and its attempt, final review ID and reviewed head for managed work, archive marker and archive head separately, and selected component commit for handoff. Emit one verdict per scenario per target. Link the planning location, proven task if available, opaque test ID and observation reference. Never label a pre-commit result as a verified final commit.
- [ ] For shared completion use the pinned shared and component plans and recorded delivery tuple. Keep existing Store check evidence. Store scope originates from the bound assignment, never an untrusted identifier in a result file. Without exact portable named results report unknown per target, even when another local clone has green receipts. Reopen from an independent checkout with no local runtime. Demonstrate same-numbered tasks and same-titled scenarios do not cross scopes.
- [ ] Extend the fixed Markdown section list and the dashboard action panel. Group counts by target. Emit one `scenarios` row per scenario with a stable claim of the form `Target reviewed · mapped · current · passed` and references to the source and run. Emit `scenario tests` detail rows separately. Count only scenario rows, once per target. Show skipped, stale, unmapped and unknown separately. Never use the saved narrative digest to determine test freshness. Keep portable text free of raw titles, reporter output and private paths. Recompute delivery digests on export and test staleness.
- [ ] Exercise `feature approve demo --final --dry-run --json`, `summary demo --delivery-report --json`, its Markdown and export modes, and `coordination summary FEATURE --store STORE --map MAP --delivery-report --json`. Document what the reporter can establish and how to investigate incomplete results.
- [ ] **Verify green.** Repeat the focused command. Require every new assertion and existing fixture to pass.
- [ ] **Commit** only the listed changes after reviewing the diff. Use `Show scenario verification in review and delivery views`.

## Release checks

- [ ] After tasks 2, 4, 7 and 10 run `pnpm test` natively. Record platform, revision, pass/fail/skip counts and any unavailable host checks. Focused suites alone do not establish portability.
- [ ] On native Windows and Linux run the task 10 fixtures with Git/manual resources. Compare normalized scenario verdicts and reference resolution. Confirm owner separation after a Store component is retired and reimported.
- [ ] Reopen a pre-change fixture without mappings or receipt references. Require ordinary approval, integration, review, archival, summary and export to remain usable. Previously exported artifacts stay untouched.
- [ ] Inspect the final diff and run `git diff --check` and `pnpm pack --dry-run`. Verify no generated fixture state or private evidence ships.
- [ ] Record the pilot described in the design with the exact checks tried and remaining gaps. Defer direct XML import, externally verified CI, mandatory coverage and portable named-result schema changes to separate proposals.

## Completion criterion

A reviewer can locate an omitted scenario before launch, follow an explicit task and test association to a particular execution, and distinguish a current result from a staged merge, stale run or absent handoff evidence. No existing workflow requires a reporter or mapping to continue.
