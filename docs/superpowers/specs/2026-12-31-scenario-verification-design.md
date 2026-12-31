# Scenario verification and traceability

**Proposed design for review** · Based on local revision `589b3aa` · [Implementation plan](../plans/2026-12-31-scenario-verification.md)

## What a reviewer should be able to answer

1. Did this change accidentally leave out behavior that the canonical specification still requires?
2. Which approved tasks and named tests cover each scenario?
3. Which checks actually ran, against which tree or commit, and what evidence survived a retry or handoff?

These are independent questions. A successful integration establishes work on a task. A zero exit establishes the command outcome. A scenario verdict additionally needs explicit associations and identifiable test outcomes. None establishes the quality of the test assertions.

### Example

A requirement about session expiry has two scenarios in the canonical spec. A proposed replacement keeps expired tokens and omits revoked tokens. At first approval, show the omitted scenario with both source locations and the planning revision. If the author restores it and maps both cases to task 1.1, the integration run may exercise both cases on the merge tree. The runner then edits the checkbox and commits. The task report must describe those results as pre-commit evidence. A final review on the resulting commit can establish current results. After a repair, the earlier results are historical. After archival, distinguish the reviewed revision from the archive commit.

| Scenario | Task | Observation | Reviewer sees |
|---|---|---|---|
| Expired token | 1.1 | One named pass at the reviewed revision | Passed on that revision |
| Revoked token | 1.1 | Last run predates repair | Stale, needs rerun |
| Missing token | 1.2 | No explicit test mapping | Unmapped, even when the suite succeeded |

## Constraints

- Node.js 22.13+, strict TypeScript ESM, pnpm, Git and `node:test`. No new runtime dependency in this proposal.
- Keep scenario findings advisory. Preserve existing command failures, approval tokens, fingerprints, readiness rules, integration ordering, human consent, Store ownership and archive checks.
- Preserve the current CLI and version 1 delivery report envelope. Store new evidence under the selected runner state directory. Keep existing Store contracts and past approvals readable without migration.
- Never execute commands from a spec, mapping or report. Preserve the configured verification command list and existing number of executions. Passive inspection creates no files and invokes no providers or checks.
- Use temporary repositories and fake tools. Run `pnpm test` natively and exercise changed CLI paths with `--json` or `--dry-run`.

## Decisions

### A. One shared interpretation of specification structure

Treat standard OpenSpec Markdown as a bounded line grammar. Retain one-based line numbers, original paths and exact approved file identities. Recognize level-two delta sections, level-three requirements, level-four scenarios and the existing numeric `Task:` or `Tasks:` lists. Keep legacy requirements outside a delta visible for reporting. Recognize equivalent CRLF, trailing heading markers and whitespace. Ignore examples fenced with backticks or tildes, including quoted fences and unclosed fences. Do not elevate quoted or indented code to delivery evidence. Keep the conflict scanner's broader path heuristics independent.

A task line before the first scenario applies to the requirement and is inherited by its scenarios. A line inside a scenario applies to that scenario alone. Preserve the union for existing requirement links. Parent and child links describe planned responsibility. Only an explicit match to a proven integrated task earns an integrated-work reference. Never treat baseline tasks or repeated task numbers in another component as current integration.

Use exact normalized headings within a planning scope and capability. Normalize whitespace and closing heading marks, preserve case and punctuation. A location is a citation, never an identity across edits. Reject ambiguous joins. Defer a new stable-ID convention until there is evidence that projects need another identifier.

### B. Compare the correct pair of inputs

Existing `plan diff` compares an old approval inventory with a candidate plan. The new comparison asks whether the candidate delta omits a canonical scenario. It must work before the first approval, without an inventory. Never reconstruct scenario text from file hashes.

| Surface | Candidate delta | Canonical specification |
|---|---|---|
| Managed plan preview | Committed change at the validated planning checkout HEAD | Same planning commit under `openspec/specs/` |
| Local plan diff | Current planning files matching the just-read candidate inventory | Captured planning checkout HEAD, labeled separately from the execution base |
| Store approval | Pinned shared contract and each v2 component source | Respective planning project at its own pinned revision |
| Imported component diff | Committed candidate at the resolved coordination branch tip | Component project at that same Store commit |

Check only affected capabilities. An added requirement needs no prior baseline. For a modified requirement, compare exact scenario names within the matched requirement. A missing old scenario is a possible omission or rename. Show explicit removals and rename directives separately. Never infer intent or silently match similar titles. Missing, ambiguous, unreadable, redirected or oversized inputs produce bounded gaps. Unsupported schema layouts are unknown. Matching names with changed bodies indicate changed text, without a claim of semantic equivalence.

Return findings separately from drift entries. Keep the original approval payload and token computation byte-compatible. Present advisory data at CLI boundaries, outside any object spread into persisted approval state. Show the inspected commit. On races, report uncertainty. Preserve existing unavailable-baseline exit behavior for plan diff.

### C. Durable command observations

The local verification loops run at task integration, repair integration, final review, pre-archive validation and after archive. Only executions already made inside confirmed mutation paths persist receipts. Existing final preview checks can return ephemeral observations to that caller. No new execution is added to populate a report. Keep OpenSpec validation and lifecycle commands outside the configured-check ledger.

A run is one invocation of the ordered `verifyIntegration` list for an owner and stage. Save a start before launching each command and its result after it exits. Use atomic replacements under the existing owner lock. Record an ordered run number independent of wall time, command ordinal, approved list digest, phase, subject, head and tree observations, exit or launch failure, elapsed time and bounded named outcomes. Avoid command text, environment, stdout, stderr, failure messages, absolute paths and human-supplied evidence in receipts. Digests detect accidental damage and do not authenticate an author.

Keep the full attempt history. A start without a finish remains unknown. A retry gets a fresh run. Recovery after a commit uses the original marker and ancestry guards and never creates a synthetic pass. A successful pre-commit result stays pre-commit even when the tree matches a later commit. A clean, unchanged head before and after execution is necessary for an exact-commit observation. Report dirty or changing files as uncertainty. Existing mutation guards still decide whether the operation may continue.

Evidence persistence is advisory. On I/O failure, warn visibly, preserve the original check outcome and never silently substitute an earlier success. Use a durable run reference in owner state to detect missing sidecars. If the owner state itself cannot be saved, follow existing state-save failure behavior. Keep run references out of approved snapshots and portable assignment records.

### D. Optional named results

Start with a committed `scenario-tests.json` beside the change's proposal. Its headings and test pairs follow the [OpenSpec Workbench mapping example](https://github.com/VeryComplexAndLongName/OpenSpec-UI/blob/main/docs/how-to/link-scenarios-to-tests.md). The mapping is plan input. Outcomes are runtime evidence.

```json
{
  "scenarios": [{
    "capability": "auth",
    "requirement": "Session expiry",
    "scenario": "Revoked token",
    "tests": [{ "classname": "SessionTests", "name": "rejects revoked tokens" }]
  }]
}
```

For the first implementation, a project-owned reporter can emit one specially prefixed JSON line on stdout from an already approved command. The runner parses only that line in memory. This avoids inferring results from human output, reading stale workspace reports or requiring a new XML dependency.

```text
OPENSPEC_RUNNER_RESULTS_V1={"tests":[{"classname":"SessionTests","name":"rejects revoked tokens","outcome":"passed"}]}
```

The reporter supplies names and outcomes only. The runner owns identity, timing, command exit and revision observations. Label the result as reported by the configured check. It is possible for a reporter to be wrong. Direct JUnit ingestion, externally attested CI, enforcement gates and transfer of named evidence through new Store contracts are future decisions.

Within one selected run require unique exact test identities. Do not collapse retries or assemble a pass from different runs. Use the latest applicable run including an incomplete retry. A unique failure remains visible beside missing or skipped tests. Display separate mapping, freshness and execution details. A pass requires a complete unambiguous mapping, a complete successful run, exact current revision, and one passing observation per mapped test. A worker claim, successful process exit, suite total or Store tuple approval alone never satisfies this rule.

### E. Delivery, review and compatibility

Use the same projection for pre-completion review and post-completion reporting. Review reads the selected plan and evidence directly because `collectLocalSummary` rejects incomplete features. Preserve existing task and component filters. Keep component-local evidence in its bound runtime. A coordinator without portable named records must show an evidence gap, even when every Store check passed. Shared milestones and component tasks have separate namespaces.

Use safe path and line references plus opaque IDs in portable output. Local review may display sanitized titles from the approved plan. Include the projected rows and references in the existing delivery digest. Leave summary and narrative identities untouched. Old exports remain historical. Regeneration may correct previously false requirement links.

## Rollout and rollback

Ship the parser independently, then advisory comparisons, durable observations, and finally optional named results. No plan rewrite is required to benefit from the first three. Adding or editing a mapping follows normal plan drift and approval rules. Disable consumers before removing writers. Preserve sidecars for inspection, never rewrite history, and verify older state readers tolerate additive fields with fixtures before recommending a downgrade. If an older writer drops references, report unavailable history. Keep manual rollback separate from normal cleanup.
