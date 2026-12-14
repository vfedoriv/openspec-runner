# Delivery evidence reports implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend delivery summaries with traceable requirements, implementation, checks, actions, policy and delivery evidence.

**Architecture:** Derive a referenced evidence view from the existing local, component and shared summary collectors. Keep current summary publication and narrative freshness checks. Make the expanded report an explicit output mode.

**Tech Stack:** Node.js 22.13+, strict TypeScript ESM, pnpm, YAML, node:test and the existing React/Ink UI where applicable.

**Spec:** [Adoption design](../specs/2026-12-12-openspec-adoption-design.md). Read the shared rules and rollback section before starting.

**Sequence** · P2 · [Roadmap](2026-12-12-openspec-roadmap.md) · Requires [05 · Create, Apply and Archive workflows](2026-12-12-lifecycle-workflows.md)

## Global Constraints

- Do not start agents, access external issue systems, publish artifacts or rerun checks to fill evidence gaps.
- Evidence authority must be visible. An agent's reported verification is different from a runner-recorded process result.
- Keep published records and legacy defaults readable. Use temporary Git repositories, isolated configuration and fake providers for tests.

## Review Focus

- A task may have no trustworthy requirement link.
- A worker may report a pass before a failed exit.
- Later archive delivery can change the report after shared completion.
- A summary may predate snapshots or receipt history.
- Raw commands, action messages or Git remotes may contain credentials.

---

## Contracts and file ownership

Reuse `SummaryRequest`, `SummaryEvidence`, `SummaryReference`, `summaryDigest` and `resolveSummary`. Keep the existing basic summary schema and CLI usable. Create `src/delivery-report.ts` for an optional deterministic view and its separate digest. Existing reports and presentations remain available.

```ts
interface DeliveryReport {
  version: 1;
  summaryDigest: string;
  digest: string;
  subject: SummarySubject;
  rows: { section: string; claim: string; authority: SummaryFact["authority"]; refs: string[] }[];
  references: SummaryReference[];
  gaps: string[];
}
```

Report sections are scope, requirement links, integrated work, checks, review and repair, approved inputs, actions, risks and delivery. A row references immutable facts or a commit plus portable path. Explicitly linked task IDs and requirement references may be joined. A matching name alone cannot establish coverage.

### Task 1 · Build the evidence projection

**Files** · create `src/delivery-report.ts`, `src/summary-types.ts`, `src/summary-evidence.ts`, `src/summary-shared.ts`, `src/summary-service.ts`. Test in `test/delivery-report.test.mjs`, `test/summary-evidence.test.mjs`, `test/summary-shared.test.mjs`.

**Interfaces** · `collectDeliveryReport(request:SummaryRequest): DeliveryReport` uses the active summary subject, approved plan, integration evidence, feature reviews, lifecycle receipts and immutable Store records.

- [ ] Add the regression case **a failed attempt is never reported as integrated and uncovered requirements remain visible**. Assert the following against the fixture result.

```js
assert.ok(report.gaps.some(g => g.includes("unlinked")));
assert.ok(report.rows.every(r => r.refs.every(id => known.has(id))));
assert.equal(workRows.some(r => r.refs.includes(failedAttempt)), false);
assert.equal(oldApproval.presetRevision, undefined);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/delivery-report.test.mjs test/summary-evidence.test.mjs test/summary-shared.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Collect requirements from approved or archived artifacts and join explicit references to integrated task IDs. Include baseline or already-satisfied evidence separately. Label missing links and unavailable historical policy. Resolve actual integration commits, reported checks, independently observed checks, findings and repairs with precise authorities. Test stale review after repair and a failed real exit.
- [ ] Join shared approval ID, exact component tuple, verified merged commits, archive preparation and delivery by their record IDs. Include action decisions and unresolved states without prompts. Keep historical assignments separate. Restrict inputs to the selected completion chain. Missing trusted evidence produces gaps, never reconstruction from current mutable defaults.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/delivery-report.ts src/summary-types.ts src/summary-evidence.ts src/summary-shared.ts src/summary-service.ts test/delivery-report.test.mjs test/summary-evidence.test.mjs test/summary-shared.test.mjs
git commit -m "Collect traceable delivery evidence"
```

### Task 2 · Render and export a stable report

**Files** · `src/delivery-report.ts`, `src/summary-render.ts`, `src/summary-cli.ts`, `src/summary-store.ts`, `src/cli.ts`, `docs/delivery-summary-guide.md`. Test in `test/delivery-report-cli.test.mjs`, `test/summary-cli.test.mjs`, `test/summary-store.test.mjs`.

**Interfaces** · `renderDeliveryReport(report:DeliveryReport): string` and `deliveryReportDigest(report:Omit<DeliveryReport,"digest">): string`. Add `summary CHANGE --delivery-report [--export DIRECTORY] [--json]` and `coordination summary FEATURE --store PATH --map FILE --delivery-report --json`.

- [ ] Add the regression case **repeated exports are stable and later delivery has a new digest**. Assert the following against the fixture result.

```js
assert.equal(first.digest, repeated.digest);
assert.notEqual(delivered.digest, prepared.digest);
assert.equal(exportText.includes(testSecret), false);
assert.equal(oldNarrative.sourceDigest, oldDigest);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/delivery-report-cli.test.mjs test/summary-cli.test.mjs test/summary-store.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Canonicalize rows and references, omit observation timestamps, and sanitize before hashing. Whitelist safe fields and redact command values, host paths, credential-bearing URLs and control characters. Include a reference index and a coverage-gaps section. Never equate preparation with delivery or local completion with publication.
- [ ] Keep basic output unchanged. Reject conflicting refresh, narrative publish or presentation modes. Recheck the source immediately before guarded export. Follow the current summary export directory convention. Create a new directory containing `delivery.md`, `delivery.json` and `provenance.json`. Preserve existing targets and reject redirected destinations. Test stale source, duplicate refs, missing historical fields and changed archive delivery independent of an older narrative.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/delivery-report.ts src/summary-render.ts src/summary-cli.ts src/summary-store.ts src/cli.ts docs/delivery-summary-guide.md test/delivery-report-cli.test.mjs test/summary-cli.test.mjs test/summary-store.test.mjs
git commit -m "Export stable delivery reports with provenance"
```

### Task 3 · Connect reports to handoff workflows

**Files** · `src/dashboard-view.ts`, `src/dashboard-ui.tsx`, `src/summary-service.ts`, `skills/openspec-runner-summarize/SKILL.md`, `docs/dashboard-guide.md`, `docs/delivery-summary-guide.md`. Test in `test/delivery-report-dashboard.test.mjs`, `test/summary-dashboard.test.mjs`, `test/summary-lifecycle.test.mjs`.

**Interfaces** · Use `collectDeliveryReport` only on explicit inspection. Existing `SummaryHandle` continues to drive passive views. Provide the exact scoped report command and copyable evidence IDs.

- [ ] Add the regression case **partial evidence is visible and opening a report never invokes a provider**. Assert the following against the fixture result.

```js
assert.ok(panel.gaps.length > 0);
assert.equal(panel.stage, "archive-prepared");
assert.equal(providerInvocations, 0);
assert.equal(implementationRetries, 0);
```

- [ ] Run `pnpm run build && node test/helpers/run-tests.mjs test/delivery-report-dashboard.test.mjs test/summary-dashboard.test.mjs test/summary-lifecycle.test.mjs`. Confirm the new expectation fails for the missing behavior.
- [ ] Show report freshness, gaps, verification source and archive stage. Keep failed exports recoverable independently of implementation. Update the summarization skill to cite evidence and label unknowns. Preserve explicit opt-in for narrative generation and presentation export.
- [ ] Test a completed feature, Store handoff, a refreshed shared archive delivery and unsupported legacy evidence. Verify navigation across unrelated connections clears prior details.
- [ ] Repeat the focused command. Require the new case and existing cases to pass.
- [ ] Review the staged paths and commit this unit.

```sh
git add -- src/dashboard-view.ts src/dashboard-ui.tsx src/summary-service.ts skills/openspec-runner-summarize/SKILL.md docs/dashboard-guide.md docs/delivery-summary-guide.md test/delivery-report-dashboard.test.mjs test/summary-dashboard.test.mjs test/summary-lifecycle.test.mjs
git commit -m "Show evidence gaps in delivery handoffs"
```

## Acceptance

Generate JSON and Markdown from the same local and shared fixture. Run `node bin/openspec-runner.js summary demo --delivery-report --json` twice and compare the digest. Add an archive delivery, regenerate and verify the delivery fact changed with the digest. Validate every referenced ID and confirm there are no unapproved publications.

Run `pnpm test` before submission. Record the command, OS, CLI version, pass/fail/skip counts and any unverified platform in the review. Follow the [roadmap release checks](2026-12-12-openspec-roadmap.md#release-checks).
