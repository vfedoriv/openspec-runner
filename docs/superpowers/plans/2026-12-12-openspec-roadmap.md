# OpenSpec 2.3 and 2.4 adoption roadmap

**Proposed 2026-12-12** · [Shared design and compatibility evidence](../specs/2026-12-12-openspec-adoption-design.md) · [Documentation index](../../README.md)

Start with [01 · OpenSpec CLI compatibility and cleanup safeguards](2026-12-12-openspec-compatibility.md). The first useful release restores Store connection management on the two newer CLIs and prevents an invalid lifecycle configuration from slipping through a successful readiness response. No new project settings are required for that release.

The 11 plans contain 31 independently reviewable tasks. Each plan names its interfaces, source files, focused test commands, expected failure cases, commit boundaries and acceptance exercise. All checkboxes describe future implementation. New commands and flags are proposals. The existing commands shown in the compatibility checks are available now.

## Choose a path

| Desired outcome | Plans in dependency order |
|---|---|
| Upgrade an existing shared Store installation | 01 |
| Use presets and explain changes since approval | 01 → 02 → 03 |
| Coordinate built-in actions with interruption recovery | 01 → 02 → 04 → 05 |
| Isolate planning checkouts without transferring worker ownership | 01 → 06 |
| Operate the full dashboard | 01 → 02 → 03 and 04 → 05, plus 06, then 07 |
| Add optional extensions | 08 and 11 after 05, 09 after 01, 10 after 02 |

## Plan index

| Plan | Priority | Requires | Tasks | Deliverable |
|---|---|---|---:|---|
| [01 · OpenSpec CLI compatibility and cleanup safeguards](2026-12-12-openspec-compatibility.md) | P0 | None | 3 | Replace the Store version lock, detect broken lifecycle and Store declarations, and protect nested planning work before cleanup. |
| [02 · Preset resolution and approval snapshots](2026-12-12-openspec-presets.md) | P0 | 01 | 4 | Resolve preset inputs in the selected planning project and bind their effective content to local and coordinated approvals. |
| [03 · Explainable planning drift](2026-12-12-plan-diff.md) | P1 | 02 | 2 | Show the operator what changed, which work is affected, and the recovery path without changing any state. |
| [04 · Lifecycle decisions, history and recovery](2026-12-12-lifecycle-receipts.md) | P0 | 02 | 3 | Provide a durable, permission-aware coordinator handoff for ordered actions and explicit resolution of uncertain outcomes. |
| [05 · Create, Apply and Archive workflows](2026-12-12-lifecycle-workflows.md) | P0 | 04 | 3 | Connect all six built-in hooks to planning, implementation and archival across local and coordinated changes. |
| [06 · Dedicated Store checkouts](2026-12-12-dedicated-store-checkouts.md) | P1 | 01 | 3 | Let a planning project bind a separate checkout without changing the canonical coordinator or the authority of worker snapshots. |
| [07 · OpenSpec health, settings and preset management](2026-12-12-openspec-dashboard.md) | P1 | 03, 05, 06 | 3 | Give operators an explicit refresh, a scoped dashboard view and reviewable settings changes with safe upstream handoffs. |
| [08 · Runner-specific lifecycle hooks](2026-12-12-runner-hooks.md) | P1 | 05 | 2 | Offer six optional actions at runner milestones using the same decisions, permissions and recovery rules as built-in actions. |
| [09 · Cross-feature conflict detection](2026-12-12-change-conflicts.md) | P2 | 01 | 2 | Warn planners about overlapping requirements, components, files and migrations with concrete evidence and coverage limits. |
| [10 · Reusable execution profiles](2026-12-12-execution-profiles.md) | P2 | 02 | 3 | Expand reusable execution defaults into concrete, reviewable settings while retaining current model and verification rules. |
| [11 · Delivery evidence reports](2026-12-12-delivery-evidence.md) | P2 | 05 | 3 | Extend delivery summaries with traceable requirements, implementation, checks, actions, policy and delivery evidence. |

P0 covers compatibility and the core approval and lifecycle contracts. P1 adds diagnostics, checkout controls and configurable automation. P2 contains independent improvements that can ship when their prerequisites are stable. Priority describes rollout order, not a requirement to adopt every option.

## Recommended delivery sequence

### Release A · Existing workflows

- [ ] Finish 01. Prove the legacy workflow, the two newer Store connection contracts, root selection errors and nested-checkout protection in disposable repositories.
- [ ] Ship the compatibility change with a list of capabilities that are still inspection-only. A configured feature that lacks a safe execution path must produce a usable diagnostic.

### Release B · Review what will run

- [ ] Finish 02 and 03. Bind effective planning inputs to approvals and show operators how an external preset change affects pending work.
- [ ] Reproduce an edit that changes only preset guidance. The old confirmation must fail while an unrelated task checkbox update remains valid. Confirm that old history can still be read.

### Release C · Recoverable workflow actions

- [ ] Finish 04 and 05. Prove consent, action order, interrupted claims, per-operation ownership, independent targets and coordinator handoff.
- [ ] Exercise one unmanaged local change, one managed local feature and one feature of each linked manifest version. Simulate two workers, a failed review and a restart after archival moved the change.

### Release D · Planning isolation and operator controls

- [ ] Finish 06 and 07. Dedicated planning can start after 01. Integrate its connection and dashboard changes after the approval and lifecycle interfaces settle.
- [ ] Verify that a dirty ignored planning checkout survives every cleanup path, that an unbound dedicated project cannot fall back, and that changing dashboard connections invalidates stale observations and confirmations.

### Release E · Optional extensions

- [ ] Select 08 for runner event automation, 09 for conflict advice, 10 for reusable settings, or 11 for auditable delivery reports. They do not depend on each other.
- [ ] When combining extensions, test the same feature with an execution profile, an advisory overlap, a declined post-review action and a final report. The approval must retain its concrete settings, the warning must leave scheduling intact, and the report must cite the actual decision.

## First pull request

Take plan 01 task 1 as the first review. Narrow its diff to capability probing, Store operations, settings discovery, diagnostics, regression fixtures and the support table. Keep lifecycle, preset and checkout writes disabled at this point. Test the existing 2.1.1 path before enabling each observed 2.3.0 or 2.4.0 contract.

The first acceptance comparison is `node bin/openspec-runner.js store-connections --json`. The current version gate rejects both newer releases. The new read path should report the exact CLI version and registered Stores. A malformed mutation response must still report uncertainty, preserve evidence and avoid retries. Follow with tasks 2 and 3 before advertising Release A.

## Integration notes

- Implement one numbered plan at a time on a shared checkout. The biggest overlaps are `src/cli.ts`, `src/coordination-state.ts`, `src/feature.ts`, `src/runner.ts` and the dashboard routes. If developing independent plans concurrently, reconcile these files and rerun all affected suites before merge.
- Read the [design](../specs/2026-12-12-openspec-adoption-design.md) and the current modules before each task. Existing repository guidance applies. Source paths refer to existing modules unless marked **create**. For each listed test path, extend the existing file or create it if absent. Assertion snippets show expected fixture values. Build their disposable inputs using the existing test helpers.
- Commits in the plans are suggested implementation boundaries. Check the index before each commit. The example commands assume no unrelated staged work and no mixed edits in the named files. Preserve unrelated changes and isolate the task if that assumption fails. Never commit generated `dist/`, test caches, installation state or an operator's unrelated files.
- Use `test/helpers/feature-fixture.mjs`, `coordination-fixture.mjs`, `store-feature-fixture.mjs`, `store-coordination-fixture.mjs` and `store-planning-fixture.mjs` as applicable. Exercise strict persisted state decoders, status and recovery from a new process, as well as the method performing the write.

## Test baseline before implementation

On 2026-12-12, `pnpm test` at `b5dbf21` on Windows with Node 24.21.0, pnpm 11.7.0 and OpenSpec 2.1.1 built successfully. The test process exited 1. Of 1,107 tests, 888 passed, 210 were skipped and 9 failed. Running only the nine failures again with the Node test runner reproduced all nine. Only planning documentation changed in this work. These observations describe the starting point. The underlying causes still need investigation.

| Test file and starting line | Observed failure |
|---|---|
| `test/coordination-state.test.mjs` 290 | Invalid portable context failed with a different diagnostic than expected |
| `test/copilot-store.test.mjs` 50 | Model or effort rejected during invocation construction |
| `test/copilot-worker.test.mjs` 4 | Model or effort rejection preceded the expected write-denial check |
| `test/dashboard-catalog.test.mjs` 179 | Catalog retained effort metadata that the test expected to be absent |
| `test/execution-settings.test.mjs` 303 | Changing harness did not raise the expected exception |
| `test/lifecycle-driver.test.mjs` 47, 67, 132 | Two explicit model errors and a FAIL result where the test expected BLOCKED |
| `test/windows-harnesses.test.mjs` 18 | Planning rules rejected the Copilot VS Code harness |

Reproduce the relevant baseline before changing a shared module, especially for plans 02, 04, 05, 07 and 10. Compare failures by test name and diagnostic, not only by count. Keep baseline repairs separate from feature implementation. Do not disable these tests or treat this run as a passing release check.

## Release checks

1. Record `git status --short`, `node --version`, `pnpm --version` and `openspec --version`. Install with `pnpm install --frozen-lockfile` only when the locked dependencies are missing. Keep each tested CLI on a separate process-local PATH. Never replace an operator's global binary for a compatibility test.
2. Follow each task's failing test and passing test cycle. Commands assume PowerShell 7 or a POSIX shell with `&&`. Always rebuild before exercising compiled modules. For new commands update CLI help and the relevant guide with real JSON or dry-run output in the same task.
3. Use fake provider discovery and disposable Git repositories by default. Isolate configuration, data, cache and home directories in live upstream tests. Use a local Git remote for preset fixtures. No real tracker actions, unrequested provider work, account changes or publications.
4. Run `pnpm test` before submitting changes. Also run `pnpm pack --dry-run` when packaged documentation, skills, harness files or CLI modules change. Run the affected JSON or dry-run examples and the relevant upstream matrix separately. A simulated command contract does not establish native CLI behavior.
5. Record evidence by platform and CLI version in `docs/verification/`. Include skipped scenarios and failures. Check `git diff --check`, links and package contents. Update [acceptance coverage](../../ACCEPTANCE_MATRIX.md) and [documented limits](../../DOCUMENTED_LIMITS.md) only for tested behavior.

## Rollout decisions

| Situation | Recommendation |
|---|---|
| No settings for the new capabilities | Preserve existing behavior and identity where inputs are unchanged |
| A linked project needs a newer CLI | Upgrade all participating CLI installations and refresh upstream skills before activating that feature |
| A folder preset cannot be reconstructed by other clones | Commit it inside the selected project or use a pinned Git collection before delegation |
| An action outcome is unknown | Pause that operation and inspect evidence before a deliberate recovery decision |
| A dedicated checkout already exists | Confirm its identity and preserve local work before binding, unbinding or removing its parent |
| An execution profile changes | Regenerate a draft only on explicit selection. Previously expanded approved settings remain pinned |
| Rollback is needed | Retain all evidence, finish ambiguous operations with the capable version, revert opt-in configuration through review and renew approvals |

Keep automatic Store cloning, synchronization, unrestricted command hooks and unattended issue publication outside this rollout. These choices preserve the existing operator-controlled Git and agent permission model.
