# Model policy release verification — 2026-12-07

Candidate baseline: ca50d3cb1242b706bdb536a0262dd10a3a799460 plus the Task9B
workflow/docs/example/driver slice. No production runtime or dependency change.
This evidence distinguishes fixture checks, installed capability observations and
live inference. The final Windows full-suite gate is held for the reviewed frozen
candidate; it has not passed at this checkpoint.

## Automated and package checks

Native Windows: Node24.21.0, pnpm11.7.0, Git2.51.1.windows.1. Fresh
`pnpm run build` passed. Focused command:

```sh
node test/helpers/run-tests.mjs test/model-policy-examples.test.mjs test/model-policy-driver.test.mjs test/model-policy-package.test.mjs test/model-policy-cli.test.mjs test/model-discovery-driver.test.mjs
```

Windows:35 tests,32 pass,0 fail/cancel,3 existing POSIX process-observation skips,
33974.1709ms. Kiri native Linux:35 tests,35 pass,0 fail/cancel/skip,4143.406926ms.
A final programmatic opt-in guard was then added during self-review: Windows
driver6/6 passed (2379.3605ms), and final Kiri driver/package7/7 passed
(419.636164ms), without inference. The unchanged CLI/example files retain the
35-test results above.
The examples run actual JSON policy read/preview/confirm/check/recommend commands,
execution-settings dry-run with unchanged bytes, and independent shared/component
Store inspection. Fake driver tests perform no inference and cover explicit opt-in,
bounded budgets, same-tuple resume, deny-before-dispatch, unsupported context and
unadvertised choice without fallback. Existing CLI coverage includes immutable
snapshot/import replay, satisfied-task pins and rejected prior contracts.

`pnpm pack --dry-run` exited0 and built TypeScript. The package listing includes
the planning skill, both Codex/Claude rules, policy guide, checked input builder and
verification docs. No publish occurred. Package-root regression checks ensure these
assets remain included. Copilot rules and behavior were unchanged; Task9A's shared
current-contract fixture conversion and successful Linux lifecycle checks remain
the applicable evidence, not new Copilot provider verification.

Task9A's completed native Linux full gate used Node24.22.3, pnpm11.7.0,
unprivileged UID65534 and normal Node execPath in isolated Kiri Alpine3.24.3:
1049 tests,971 pass,0 fail/cancel,78 skips,348413.82309ms. Fifty existing
pidfd/coherent-provenance capability skips (missing machine-id),24 Windows/terminal
platform skips and4 installed-tool smoke skips are limitations, not passes.
Ubuntu's earlier run failed923 pass/20 fail/2 cancel/77 skip; its owned Node28989
remains kernel-blocked in D/__vma_start_write and poisons proc command-line scans.
No Ubuntu process scans or distro restart were retried. Task9B reused the retained
Kiri prefix with scoped PATH/library/cache/home settings, copied current assets and
ran only focused checks; this is not a repeat final full Linux suite.

## Bounded opt-in provider observations

```sh
node bin/openspec-runner.js models --agent codex --catalog --json
node bin/openspec-runner.js models --agent claude --catalog --json
node test/live/model-policy.mjs --infer --agent codex --model gpt-6.1-sol --effort low --timeout-ms 45000
node test/live/model-policy.mjs --infer --agent claude --model haiku --effort low --timeout-ms 45000
```

Installed native Codex0.172.0 and Claude2.1.332 both passed capability discovery.
Codex catalog advertised8 selectors, including the exact requested gpt-6.1-sol/low.
Claude advertised5 selectors including haiku/low, non-exhaustively. Discovery also
ran in each disposable execution scope. No host-model-to-CLI alias mapping was
invented. Lower supported effort was chosen; no global provider configuration changed.

The import-safe driver pins one allowlist policy snapshot and exact requested tuple,
uses production assertSettingsPolicy/preflightSettings and adapter capability
validation, then adapter initial invocation and exact-session resume. Codex's
interactive resume arguments are converted to its installed documented exec-resume
surface with identical model/config tuple and cwd. At most2 inference calls per
harness,45s each; no tools, files or network actions were requested from the model.
Each text task asks to remember and repeat one random token. This verifies text
startup/resume, not runner worker reporting, integration or arbitrary child containment.

Codex initial and resume both exited0 and repeated the exact token in the same
session01a24f7d-ddb7-74a2-8471-dce629d45945. Requested model gpt-6.1-sol,
effort low, context omitted. Observed model, effective effort and context were not
reported and remain unknown. No discovered capacity was advertised, so no numeric
context value was guessed. Both observed owned roots exited and were gone; no timeout
or overflow occurred. Native CLI warnings concerned plugin icon paths and unavailable
PowerShell shell snapshots, without failure of either turn.

Claude made one initial inference attempt and exited1. Initialization reported
claude-haiku-5-5 separately from requested haiku/low, then returned:
“Login expired · Run /login to sign in again, or re-authenticate your Anthropic profile”.
This was an external authentication blocker. Resume was not dispatched for that
attempt. No fallback, agent-performed reauthentication or global config edit occurred.

After the user explicitly reported reauthentication, one authorized Claude-only
retry used the same command and haiku/low tuple. Initial11116 and resume11520 both
exited0, repeated the exact token and used session
bd368d38-e8cc-4d19-923a-50d1bd2b8dce. Both initialization streams reported
claude-haiku-5-5 separately from requested haiku. Effective effort and context
remain unknown. These2 new calls completed within their45s budgets, without
timeout/overflow; no Codex repeat occurred. A follow-up saved-identity
windowsTreeIsGone audit returned true for both. Thus Claude initial text acceptance
and exact resume passed after reauthentication; the earlier failure remains history.

For both harnesses an exact denied selector failed the production structural
policy guard before inference dispatch. Claude numeric context100000 failed
production preflight explicitly: “Claude numeric context override is not verified
for this deployment; choose an advertised extended-context model selector instead”.
It was not marked successful or sent to an inference child. Catalog availability
and alias initialization do not prove authentication, entitlement or internal routing.

## Resource retention and cleanup limits

Driver processes5352 (Codex initial),10224 (Codex resume) and12844 (Claude initial)
exited normally. A read-only follow-up windowsTreeIsGone audit with each saved
creation identity returned true for all3, with no observed owned tree remaining.
Creation identities/root-gone observations are retained in sanitized local receipts. Timeout cleanup
uses only existing stopOwnedProcess identity/tree logic. Normal exit does not prove
absence of arbitrary detached descendants. No global kill or distro restart occurred.
Disposable evidence roots are retained for review:

- `C:/Users/vital/AppData/Local/Temp/runner-policy-live-7P3TCd` (Codex).
- `C:/Users/vital/AppData/Local/Temp/runner-policy-live-Za21vg` (Claude expired-login attempt).
- `C:/Users/vital/AppData/Local/Temp/runner-policy-live-zZjZ5P` (Claude authorized retry).

Six earlier ordinary temp directories had native recursive cleanup automatically
rejected with reason “blocked by policy”; no retry or alternate route was attempted:

- `C:/Users/vital/AppData/Local/Temp/runner-store-planning-jJytU2`
- `C:/Users/vital/AppData/Local/Temp/settings-race-d4VX8c`
- `C:/Users/vital/AppData/Local/Temp/dashboard-policy-Dmyce5`
- `C:/Users/vital/AppData/Local/Temp/dashboard-policy-O9axH8`
- `C:/Users/vital/AppData/Local/Temp/dashboard-policy-bGnyRI`
- `C:/Users/vital/AppData/Local/Temp/dashboard-policy-XufzsL`

Four later ordinary fixture roots remain deferred without deletion attempts:
`C:/Users/vital/AppData/Local/Temp/managed feature akK7Iu`,
`C:/Users/vital/AppData/Local/Temp/runner-store-planning-7uRt5p`,
`C:/Users/vital/AppData/Local/Temp/runner-store-planning-e5j7nH`, and
`C:/Users/vital/AppData/Local/Temp/runner-store-planning-FlfCDT`.

Retained Linux runtime/cache/source/log prefixes:
`/tmp/openspec-task9a-linux.S8A2lAXH` (Ubuntu, includes kernel-blocked owned child),
and `/tmp/openspec-task9a-kiri.XXIHFpbF` (Kiri, reused focused checks).
No protected resource removal, dependency/global runtime installation, source
copyback from generated output, service or namespace changes occurred in Task9B.

## Chronological architecture and behavior rulings

These preserve decisions and costs from the implementation ledger. The final
review/integration decision remains with the coordinating reviewer.

1. Use an isolated worktree and native PowerShell/Node for workspace artifacts;
   copy only approved design/plan at setup. Cost: isolated checkout management.
2. Run focused checks per slice and a full integration gate, avoiding repeated
   18-minute baselines. Cost: integrated failures are resolved at the gate.
3. Establish effort at the adapter boundary first; remove repository aliases in
   the contract slice. Cost: temporary staged interface work.
4. Keep context capability optional generally so Copilot is unchanged; Codex uses
   per-process numeric config, Claude numeric rejects until proven. Explicit Claude
   effort overrides child environment, omission retains defaults. Cost: honest
   unsupported context rather than speculative flags.
5. Profiles may reference explicit manual selectors without metadata rows; validate
   named references. Cost: manual choices can remain capability-unverified.
6. Recommend typed rule before role rule before role default, intersect restrictions,
   retain blocked recommendations and alternatives. Cost: planners resolve blockers.
7. Require runner/execution-v2 and explicit modelPolicy snapshot/null on executable
   paths; reject old contracts with regeneration guidance, retain unrelated legacy
   parsers without a compatibility promise. Cost: regeneration and reapproval.
8. Keep structural status read-only/unverified, mandatory asynchronous provider
   preflight at approval and launch before allocation. Discover outside locks and
   revalidate exact authority/settings before reservation. Cost: discovery latency
   and async API changes; no optional verification bypass.
9. Pin satisfied-task baseline IDs plus accepted/merged receipt identity/commit and
   validate unchanged scope/ancestry; imports use only pins. Cost: additional durable
   contract fields and negative tests, prevents re-dispatch of accepted work.
10. Explicit Store/component/feature/assignment inspection resolves imported pins;
    canonical Store defaults remain live and independent. No auto-Store routing.
    Supplement creation/pointer activation are separate typed reviewed mutations.
    Cost: explicit scope and two saves; catalog retains overlapping provenance.
11. Use a dedicated Ink page and typed controls across all5 sections. Local role
    choices remain unsaved future drafts passed to separate approval; Store roles
    save canonical manifests then require commit/reapproval. Cost: no extra draft
    persistence design, preserves save-never-approves invariant.
12. Split Task9 into current-contract fixture restoration9A then docs/live/package9B;
    default live-helper imports may be converted without inference. Fix ignored
    CLI flags in9A. Cost: coherent review slices rather than weakened coverage.
13. Preserve native assertions but adjust narrowly named finite watchdogs from
    measured progress: component540s, delivery600s, runtime480s, settings360s,
    runner/feature600s, Store settings660/720s child/file, Store execution540/600s,
    artifacts420/480s, Copilot720/780s and Store-only1560/1620s. Windows file
    concurrency2, POSIX4; default300s unchanged. Cost: later named diagnostics,
    no assertion/coverage reduction. Timed-out runs remain failures even when later
    observed cleanup completed.
14. Verify skipped POSIX paths before the final frozen Windows gate; use official
    task-owned runtimes only, never global installation or distro restart. Ubuntu
    D-state blocks proc scans; use existing Kiri namespace and signed Alpine packages
    in an isolated prefix, normal Node executable, existing unprivileged UID65534.
    Cost: extra setup and retained resources, no guard bypass or spoofed execPath.
15. Where real Linux provenance is absent (Kiri machine-id missing), assert the exact
    earlier refusal and unchanged/no-dispatch state; retain original missing-root
    negative where provenance exists. Cost: native cancellation remains unverified,
    never claim capability skips as passes.
16. Final Windows full-suite gate follows9B review/freeze. Reuse retained Kiri runtime
    for new focused examples with explicit source parity; do not repeat long suites
    for prose alone. Cost: final integrated Windows result remains a separate gate.
