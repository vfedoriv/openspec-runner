# Windows backend verification — 2026-11-25

<!-- cli-matrix-20261126:start -->
## Completed CLI matrix — November 26

Completed November 26, 2026 on native Windows. **27/27 CLI combinations passed each of three scenarios: 81/81 passing scenario cells.** Live VS Code testing was explicitly deferred at the user's request; no claim of complete VS Code coverage is made.

| Worktrees / terminal | Codex | Claude Haiku 5.5 | Copilot CLI |
|---|---|---|---|
| git / manual | PASS / PASS / PASS | PASS / PASS / PASS | PASS / PASS / PASS |
| git / herdr | PASS / PASS / PASS | PASS / PASS / PASS | PASS / PASS / PASS |
| git / orca | PASS / PASS / PASS | PASS / PASS / PASS | PASS / PASS / PASS |
| worktrunk / manual | PASS / PASS / PASS | PASS / PASS / PASS | PASS / PASS / PASS |
| worktrunk / herdr | PASS / PASS / PASS | PASS / PASS / PASS | PASS / PASS / PASS |
| worktrunk / orca | PASS / PASS / PASS | PASS / PASS / PASS | PASS / PASS / PASS |
| orca / manual | PASS / PASS / PASS | PASS / PASS / PASS | PASS / PASS / PASS |
| orca / herdr | PASS / PASS / PASS | PASS / PASS / PASS | PASS / PASS / PASS |
| orca / orca | PASS / PASS / PASS | PASS / PASS / PASS | PASS / PASS / PASS |

Host versions: Node v24.21.0, pnpm 11.7.0, git version 2.51.1.windows.1; Codex 0.172.0, Claude Code 2.1.332, Copilot CLI 1.0.116, Worktrunk 0.82.0, Orca 1.4.274, Herdr 0.9.4-preview.2026-10-14-fbd2ae23927f.

Each table entry is **lifecycle / cancellation-and-retry / supervisor-crash-and-retry**.

Lifecycle verifies implementation, an independent blocking whole-feature review, repair, a fresh review, exact final approval, archive idempotence, and cleanup. It checks accepted report/session identity and successful supervised exit, exact greeting bytes, LF attributes, and a fresh checkout with core.autocrlf=true. Saved attachment metadata is checked; automatic terminal attachment is exercised where supported, while manual mode returns its saved instructions.

Cancellation uses the exact owned Windows PID and creation identity, rejects integration and implicit replay, then completes an explicit fresh attempt with a different session. Crash tests kill the owned supervisor, prove provider termination, reconcile an unknown exit without inventing a successful completion, reject integration/replay, and complete an explicit fresh retry. Original failed receipts remain preserved alongside successful reruns.

Claude was pinned to **claude-haiku-5-5** after replenishment: 27 passing scenario cells, 54 successful sessions, all 54 reporting that exact model, and zero different observed models. Codex requested gpt-6.2-sol; Copilot CLI requested auto, with its concrete routed model not attested.

Production fixes:

- Feature review/repair prepares Orca's returned worktree path instead of the planned path.
- Orca worktrees retain the runner's private branch namespace, allowing managed Codex permissions without widening Git write access.
- Initial Orca terminal lookup waits at most five seconds for structured selector_not_found discovery lag. Runtime, host, path and repository checks remain; terminal creation is attempted only once.

Verification:

- Final pnpm test: **534 passed, 0 failed, 207 skipped, 0 cancelled; 741 total**. Build is included.
- Orca discovery regression: observed RED against the previous implementation, then isolated full Orca suite 16/16 and focused 6/6 GREEN. The final suite includes the new regressions.
- Installed Codex sandbox probe separately passed 1/1 with zero skips, including allowed Git writes and protected-path denials.
- Two independent read-only source reviews found no actionable findings; git diff --check passed.

The full suite ran through the repository's disposable privilege-reduction helper, removing backup/restore privileges from that child process. It used a short private TEMP root, a CommonJS boundary for extensionless fake tools, and the normal user TEMP DACL with inheritance protected only on the new disposable root. The setup did not edit global Git trust or credential configuration. Its ACL changes were confined to newly created disposable TEMP roots; native Codex provisioning had added inherited grants during earlier runs, whose drift failures remain preserved. Earlier long-path, ESM fixture and inherited ACL failures were preserved as setup evidence; protection checks were not relaxed.

A real dedicated Herdr server and caller panes supplied genuine caller context. Earlier VS Code Git errors came from inherited Sites-specific Git helper environment entries; a clean test editor launch completed Git/manual and Git/Herdr lifecycles before the user deferred further editor testing. Those editor results are separate from the 81 CLI cells.

Resource closure:

- All owned live workers and matrix controllers are gone; 353 attempt identities and 444 worker records were audited.
- Owned Herdr workspaces were closed and its dedicated server stopped through its API. Orca's complete local terminal inventory was empty before stopping the identity-verified test app process tree.
- No VS Code or Orca processes remain. The temporary Codex auth symlink was removed without touching its target. Final full-suite processes are gone.
- Disposable Git fixtures, original failure logs, reports, branches and integration artifacts remain as evidence. Automatic approval review blocked recursive and narrower deletion of the two test TEMP directories with �blocked by policy�; those files remain, without any running processes. No commit or publication was performed.

Evidence root: E:\workspace\openspec-runner\.live-verification\matrix-20261125. The companion JSON names the exact receipt and cleanup follow-up for each selected scenario cell.

<!-- cli-matrix-20261126:end -->

The sections below retain the earlier November 25 investigation and superseded blockers.

Native Windows, Node 24.21.0, Worktrunk 0.82.0, Orca 1.4.274.

## Original sandbox results

- TypeScript build passed using the installed compiler directly.
- Focused Windows backend/Orca/Worktrunk checks passed 15/15, no failures or skips. This includes an installed Worktrunk exact-base creation/reuse check; the other terminal checks use simulated tools and do not establish authenticated harness acceptance.
- Copilot CLI + Worktrunk/manual: attempted, blocked before inference by the VS Code shim runtime 1.0.116 extraction rename EPERM. No successful task or integration.
- Claude + Worktrunk/manual: real launcher started, provider exhausted built-in API retries and returned connection_failed / ENOTFOUND. No completed report or integration.
- Orca desktop successfully launched through computer control and its UI was inspected. The sandboxed CLI then returned runtime_access_denied / EPERM. Desktop readiness does not establish CLI connectivity. No Orca-backed live combination passed.
- Full suite ran using the installed Node test helper, but aborted when copilot-termination.test.mjs exceeded its 300000ms file watchdog. This is an incomplete failed run, not a complete suite result. The pnpm entry point stalled before output and was stopped earlier.

## Fixture environment

Sandbox TEMP redirects to a virtualized path owned by Administrators, causing Git dubious-ownership failures during fixture setup. A dedicated ignored test root under .live-verification/windows-2026-11-25 with process-scoped safe.directory entries got past Git setup. No global Git trust setting was changed. A CommonJS package boundary in that temporary root prevents fake extensionless tools from inheriting the repository's ESM package type. No production source or existing tests were changed.

## Evidence

Ignored evidence directory: .live-verification/windows-2026-11-25/

- backend-isolated.log: 15/15 pass.
- full-tests.log: watchdog abort and individual results.
- live-copilot-wt.log: native Copilot startup blocker.
- live-claude-wt.log: native Claude API connection failure.
- live-copilot-wt-*/live-result.json: separate fixture receipts (harness field distinguishes Copilot from Claude).

Historical acceptance remains scoped to its recorded versions. These runs add no authenticated combination PASS to the matrix. Review, repair, cancellation, recovery, archive and cleanup have not been established for the attempted new combinations. Orca was left open for the user; retained failed worktrees preserve evidence.

## Follow-up diagnosis

The initial blockers were investigated further rather than treated as product failures:

- `Resolve-DnsName api.anthropic.com` returns **Access is denied** in this tool environment. The actual Claude worker ultimately reports `connection_failed` / `ENOTFOUND` after ten built-in retries.
- `Get-CimInstance Win32_Process -Filter "ProcessId = $PID"` returns **Access to a CIM resource was not available to the client**. Calling the runner's actual `observeProcess(process.pid)` and `observeDescendants(process.pid)` returns undefined for both (753ms total). This is a missing prerequisite for identity-checked termination tests. It is consistent with the watchdog stalls, but does not prove every stalled test has the same root cause.
- The installed cached Copilot `1.0.116/cli-main.js` runs with Node and reports version 1.0.116. This isolates the original extraction error to the shim path; no runner SDK/direct-executable contract was weakened and no live inference pass is inferred from this version check.
- After launching the real Orca desktop via computer control, its native UI showed the openspec-runner project. The CLI then explicitly returned `runtime_access_denied`, systemCode `EPERM`, stating that the command's sandbox or OS permissions block access. Earlier shell-based desktop/headless launch attempts did not establish runtime readiness; the observed desktop launch did.

Shell escalation is disabled by this session's permission policy (`sandbox_approval: false`). No unsandboxed shell execution was claimed or attempted through an alternate mechanism. Existing network, CIM and IPC protections were not disabled.

A reviewable host-side check is provided at `test/live/windows-host-verification.ps1`. Run from a normal, non-administrator PowerShell outside the Codex sandbox:

```powershell
pwsh -NoProfile -File E:\workspace\openspec-runner\test\live\windows-host-verification.ps1 -FullSuite
```

It verifies CIM and DNS before running lifecycle checks, builds, runs the 15 focused backend checks, records Orca status, and optionally executes `pnpm test`. It does not install tools, change global trust/settings, launch inference, or change existing sessions. PowerShell parser validation passed. The script has not been executed outside the sandbox by this agent.

## Unrestricted host follow-up — 2026-11-25

The continuation ran with unrestricted host shell access. CIM process identity,
DNS resolution, the native Copilot shim, pnpm, and Orca IPC were available without
changing global trust, credentials, network protections, or tool installations.
Versions: Node 24.21.0, pnpm 11.7.0, Worktrunk 0.82.0, Copilot CLI 1.0.116,
Claude Code 2.1.332, Orca 1.4.274.

Evidence root: `.live-verification/host-20261125-220457/`.

### Build and focused tests

`pwsh -NoProfile -File test/live/windows-host-verification.ps1 -FullSuite`
passed its CIM/DNS prerequisites, TypeScript build, and 15/15 backend tests
(zero failures or skips). Orca status reported a ready, reachable, connected
local runtime. The previously stalled Copilot termination file also passed
separately through `node test/helpers/run-tests.mjs test/copilot-termination.test.mjs`:
2/2 tests, zero failures/skips, approximately 3.4 seconds.

### Full suite

The host script executed `pnpm test` to completion and exited nonzero:
706 tests, 497 passed, 1 failed, 208 skipped, zero cancelled, approximately
1112.6 seconds. The sole failure was `four-repository Store CLI lifecycle in a
standard Windows session`, at its hard-coded 590000ms child timeout. It was
still progressing: all component receipts, final review, delivery, and fresh
clones had been created before timeout. This is a completed failing suite run,
not a complete passing suite. The earlier Copilot termination watchdog blocker
did not recur.

The Store fixture then passed in isolation: 1/1, zero failures/skips, exit 0,
564.7 seconds. The rerun used the existing privilege-reduced child helper with
`OPENSPEC_TEST_TIMEOUT_MS=1200000` and `OPENSPEC_TEST_TRACE` pointing at
`store-isolated-trace.log`; its Node command was
`node test/helpers/run-tests.mjs test/store-only-multi-repo.test.mjs`.
The helper's `OPENSPEC_TEST_STANDARD_CHILD=1` selected the actual fixture rather
than nesting another hard-coded 590-second wrapper. It preserved the native
protection checks. The trace completed all assignments, implementation,
review/repair, receipt acceptance, merges, final review, fresh-clone checks,
archive preparation and archive delivery. `store-isolated.log` records PASS.

The isolated duration is close to the wrapper's 590-second limit; the parallel
suite hit that limit while still making progress. This supports a timing-budget
failure under load rather than a reproduced functional assertion failure. The
default wrapper/watchdog settings were not edited, and a repeat `pnpm test`
could hit the same limit. Original full-suite evidence is preserved in
`full-tests.log`; no complete green full-suite result is claimed.

### Live Worktrunk/manual checks

Both installed harnesses completed real inference, registered matching session
identities, submitted accepted completed reports, exited successfully, and
integrated exact `HELLO` + LF bytes into the saved integration worktree:

| Harness | Fixture | Integration head |
|---|---|---|
| Copilot CLI 1.0.116, requested auto; concrete routed model unobserved | `live-copilot-wt-BFvRBf` | `44a2d231d70d1f6ac6f6612815beae65f1057812` |
| Claude Code 2.1.332, requested sonnet; observed claude-sonnet-5-5 | `live-copilot-wt-wAom2v` | `4ad4d71f0a54621ac2bf01836e9165345c9dc499` |

The original exploratory drivers recorded FAIL after successful integration:
their final assertion read `greeting.txt` in the fixture root, although the
runner integrates into a separate worktree. Those receipts remain unchanged.
`verify-integrations.mjs` independently asserted persisted integrated phase,
accepted report, confirmed identity, successful exit, exact integration bytes,
and matching integration HEAD. Its exit was zero; `verified-integrations.json`
records the corrected scoped PASS evidence. Copilot also had a matching
process-exit completion/session and successful launcher exit. No production
source or existing test was changed to obtain these results.

### Live Orca/Orca check and cleanup

The first disposable fixture correctly failed before inference because it was
not registered in Orca (`live-claude-orca-NjdIgq`). A fresh fixture was registered
using `orca repo add --path <fixture> --kind git --json`.
`live-claude-orca-XjRGQN/live-result.json` records PASS for Claude 2.1.332,
requested sonnet / observed claude-sonnet-5-5: Orca-created exact-base worktree,
owned background PowerShell terminal, matching accepted report/session,
supervised exit 0, and exact integrated greeting bytes at
`a570b60ee276bf2aef3d6c4bbc8f714d0da48df0`.

Cleanup inspection initially refused removal because an additional Orca-created
idle shell existed in this disposable worktree. Its output was inspected and
saved to `orca-default-terminal.json`; only its exact terminal handle was
closed. Runner cleanup then verified its own terminal was closed and removed
the task worktree while retaining the branch (`orca-cleanup.json`). The fixture
repository and integration worktree remain as evidence. Unrelated Orca
repositories, sessions and terminals were not changed.

Copilot CLI 1.0.116 also passed the same Orca/Orca implementation and integration
checks in `live-copilot-orca-L0cWqW/live-result.json`, requested auto, concrete
routed model unobserved. Its accepted session matched both report and
process-exit completion; launcher and supervisor exited 0. Integrated HEAD:
`87b429926300ccc250b80466d3fd4b48115b06db`. The extra fixture-only idle shell
was inspected and closed by exact handle, then runner cleanup removed the task
worktree and retained the branch (`orca-copilot-default-terminal.json`,
`orca-copilot-cleanup.json`).
Both test-only registered repositories were subsequently hidden from Orca's
local sidebar; their data and evidence remain available (`orca-claude-hide.json`,
`orca-copilot-hide.json`).

### Scope limits

These live passes cover implementation, supervised exit and integration, plus
the stated Orca cleanup case. They do not establish review, repair, cancellation,
recovery, archive, active attachment, or other harness/backend combinations.
The main host shell has an elevated Windows token, so its direct native
delegated-component test skipped. Launching a disposable shell through
Shell.Application retained elevation and did not resolve that prerequisite.
The repository's existing `test/helpers/standard-windows-child.ps1` removes
SeBackupPrivilege and SeRestorePrivilege only from its disposable process,
verifies their absence, and passes the reduced token to Node. Through this
helper, `node --test --test-name-pattern='Windows delegated import'
test/component.test.mjs` passed 1/1, with zero skips/failures, in approximately
85 seconds (`standard-token-component.log`). This deterministic native fixture
checks protected delegated import, a simulated worker, Claude review/repair,
and export; it is distinct from authenticated live harness acceptance.
