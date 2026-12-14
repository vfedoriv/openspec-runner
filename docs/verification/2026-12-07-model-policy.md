# Model policy release verification — 2026-12-07

Current tested implementation: `1cf88dd` (reviewed test-only Claude fixture
acknowledgment), following `6436df1` (catalog retention) and `53a07e6` (planning
explanations, catalog scope/provenance and rule encoding). All reported UI review
findings are closed. The Linux full gate passed for `1cf88dd`. On Windows, the
user superseded the broad full-suite requirement with testing of changed scope:
completed dashboard/policy/planning/CLI/package/helper coverage was retained, and
the one missing changed Claude lifecycle case then passed separately. The broad
Windows run was interrupted and is not a full-suite pass. No further full rerun
is required under that instruction. The earlier `6436df1` Linux failure remains
recorded with its exact original lock-owner condition unresolved.

## Final review fixes and verification status

The final whole-branch review found two P2 issues and a P3 issue: task explanations
used raw assignments instead of adapter-resolved inherited/staged settings; catalog
transport dropped the selected change; saved catalog provenance mixed harnesses.
Commit `53a07e6` fixes these and restores valid UTF-8 rule separators. The shared
resolver preserves explicit defaults, inheritance and same-model dependent fields.
The private assignment read returns only default selectors, role/task tuples and
source descriptors, without opaque options or environment. A real Ink-to-settings
preview/save regression checks preservation of null effort/context fields when
pinning or restoring the same effective model. The final source/service focused
run passed 67/67 tests in 64,192.6899 ms; build and diff checks passed.

Scoped review accepted those fixes but found a new P2: unchanged two-second
collector polls erased catalog rows and picker suggestions. Commit `6436df1`
retains rows while the same-scope observation is pending and after equivalent
polls. Stable selector inputs include configured defaults and saved task/role
selectors across canonical sources; genuine source, policy, harness or selector
changes invalidate old rows without implicit discovery. Adapter capabilities stay
separate. Initial canonical-source selection survives equivalent source ordering,
and a no-change private read exposes only defaults and empty task/role arrays.
Functional RED/GREEN tests cover retention and invalidation. The final focused
run passed 67/67 tests in 90,879.4519 ms; an earlier 70/70 run included all four
guarded policy/guidance save flows before the final source-selection follow-up.
The narrow retention rereview found the P2 addressed with no new important
breakage. Admission, approval, launch, imported pins and execution-service clearing
semantics were unchanged by these review fixes.

| Gate | Tested commit | Actual result | Meaning |
| --- | --- | --- | --- |
| Historical Windows `pnpm test` | `0fd243f` | Exit 0; 1,009 tests, 799 pass, 0 fail/cancel, 210 existing skips; 2,485,597.9528 ms | Passed before both final fix waves; does not verify the current implementation |
| Historical post-fix Linux `pnpm test` | `53a07e6` | Exit 0; 1,068 tests, 990 pass, 0 fail/cancel, 78 existing skips; about 345.3 s | Passed before retention repair |
| Historical failed Linux `pnpm test` | `6436df1` | Exit 1; 1,080 tests, 1,001 pass, 1 fail, 0 cancel, 78 existing skips; 350,804.152824 ms | Failure preserved; original lock-owner condition unresolved |
| Latest Linux `pnpm test` | `1cf88dd` | Exit 0; 1,083 tests, 1,005 pass, 0 fail/cancel, 78 existing skips; 357,454.123799 ms | Passed for the reviewed fixture-handshake snapshot |
| Current Windows broad `pnpm test` | `ccebfe3` | User-interrupted after 72 completed file groups; 688 observed pass lines, 204 skips, zero failure lines; no final Node aggregate | Not a full-suite pass; scope superseded by user instruction |
| Remaining changed Windows Claude lifecycle | `ccebfe3` | Exit 0; 1 test, 1 pass, 0 fail/cancel/skip; 19,650.1787 ms | Missing changed native case passed without rerunning completed groups |

The historical Windows gate included a fresh build and native Copilot Store,
Store execution, settings, artifacts and four-repository lifecycle cases. Its
210 skips were existing: 120 POSIX delegated fixtures, 50 Linux pidfd cases,
36 without an additional reporter reason, two POSIX signal-readiness cases, one
standard-token delegation case and one native console Ctrl-C case. Its 322-file
HEAD/hash comparison showed no drift. A bounded read-only audit found no matching
live test/native processes or fresh native fixture roots in that run's audited
set. This is historical, scoped cleanup evidence, not a current global inventory.

### User-directed Windows scope and timing

The current Windows run tested `ccebfe319c785d5068ead39b7c6833174dd424e8`
(the reviewed implementation plus evidence-only documentation). Fresh build passed.
The user then requested skipping unrelated tests and committing completed work to
`dev`, superseding the earlier broad-gate requirement. The owned session received
its supported Ctrl-C cancellation. The session returned 1, but the launching shell
did not reach its native pnpm exit-file statement and there is no final Node
summary. This is an interrupted run, not a full-suite pass or a test-failure verdict.

The retained log spans 17:18:26.617 to 17:43:46.322 UTC: 1,519.70 seconds
(25 minutes 19.70 seconds) before interruption. It records 72 completed file groups,
counted from actual file-start records excluding the two still active in the final
scheduler record. Completed groups include all dashboard planning/review/interaction/
acceptance and related UI files; all model-policy core, resolution, enforcement,
CLI, settings, examples, package and driver files; planning sources/rule settings;
execution settings/context; and the new Claude fixture synchronization helper.
The log also completed component/coordination, feature and harness coverage.

The 688 passing-case lines and 204 skip lines are observed partial output, including
completed cases from a partly executed file. They are not aggregate final counts.
No failure, watchdog, unhandled-rejection or uncaught-exception marker appeared.
`runner.test.mjs` and `store-archive.test.mjs` were active at cancellation; later
long Store-only/native groups had not started. All 325 tracked file hashes, full
HEAD and path set were unchanged, with a clean checkout after interruption.

Only the missing changed native case was then run, exactly once:

```sh
node --test --test-timeout=240000 --test-name-pattern="^claude supervises implementation, review, repair and integration$" test/windows-harnesses.test.mjs
```

Its durable exit was 0: one test passed, no failures/cancellations/skips. The case
took 19,448.4805 ms and the runner 19,650.1787 ms. This fake-provider lifecycle
exercised the reviewed acknowledgment join on Windows through implementation,
review, repair and integration; it was not another paid-provider probe. Completed
relevant groups were not rerun. The user-directed scope is therefore the retained
completed changed-area checks plus this single missing native case, rather than
another broad suite.

The broad command covers Git/worktree and supervised lifecycle workflows beyond
the changed dashboard/policy surface. Its 25-minute elapsed time and the roughly
20-second targeted follow-up describe verification scope, not measured product
latency. No model-policy runtime benchmark or inference-cost measurement is claimed.
The user explicitly declined further unrelated testing; no additional full Windows
rerun remains a requirement in this record.

### Historical Linux failure and bounded diagnostics

The failed `6436df1` full gate reused the owned Kiri runtime below, with a fresh TypeScript
build and no concurrent heavy Windows run. All 323 tracked files matched before
and after the run, with no primary/copy drift. The command was:

```sh
wsl -d kiri --cd /tmp/openspec-task9a-kiri.XXIHFpbF/repo --exec /bin/sh /tmp/openspec-task9a-kiri.XXIHFpbF/run-as-user.sh sh /tmp/openspec-task9a-kiri.XXIHFpbF/final-retention-full.sh
```

The wrapper ran `pnpm test`, preserving its log and exit 1 under
`/tmp/openspec-task9a-kiri.XXIHFpbF/final-retention-full/`. It ran from
09:46:34 to 09:52:30 UTC, including build. The sole failure was the fake-provider
case `claude supervises implementation, review, repair and integration` in
`test/windows-harnesses.test.mjs`. The fake printed its system session event,
then `Feature.begin` failed with `Repository is locked` during final review.
The outer supervision error was `Claude stream ended without a terminal result
event`. The observed lock path was:

```text
/tmp/openspec-task9a-kiri.XXIHFpbF/tmp/copilot-e2e-jLjnAN/repo spaces/.git/openspec-runner/lock.json
```

Fixture cleanup removed the transient state before its raw owner/start contents
were captured. The exact original lock-owner condition is unresolved: the evidence
does not establish a stale or partially published lock, deadline exhaustion,
environmental cause, harmless flakiness or a product regression. These lifecycle,
lock and stream paths were identical between `53a07e6` and `6436df1`.

Two authorized fake-only focused diagnostic runs both passed: one case each,
zero failures/cancellations/skips, runner times 5,137.687158 ms and 4,987.918779 ms.
Temporary isolated test instrumentation recorded three and four collisions with
a live supervisor, complete valid owner JSON and successful acquisition after
20–21 ms. Neither run reproduced the begin error, empty owner reads or the
3,000 ms deadline. Instrumentation was restored; no production source, lock guard,
timeout, skip or retry behavior changed during diagnosis. Those two successes do
not replace the failed full gate or prove its cause. The subsequent test-only join
and new Linux gate below establish a separate result without diagnosing that
original lock-owner condition.

The latest 78 Linux skips exactly match the prior inventory: 50 coherent-provenance/
pidfd capability cases, 24 Windows/PowerShell/native-terminal cases and four optional
installed-tool smokes. No new skip or relaxed guard was introduced.

### Reviewed fixture acknowledgment and latest Linux gate

Commit `1cf88dd` changes only three test files. The synthetic Claude still emits
its actual system/session event, then joins its durable acknowledgment before the
single existing `begin` call. The helper requires the matching current attempt,
harness, task/role, worktree, session, live wrapper PID and stable worker token,
ready state, persisted `observedSession` and `identityConfirmed`, and observer-lock
absence. A watcher is armed before the first check and closes with its timer on
every settled path. A bounded 3,000 ms acknowledgment deadline matches the existing
lock-wait budget. The join adds no sleep, retry of `begin`, swallowed API error, lock
removal, new skip, deadline increase or production workaround. Production admission
and the original lifecycle/report/identity/integration assertions remain intact.

A controlled RED demonstrated premature `begin` with reserved intent alone
(one failed test, 107.010781 ms). GREEN checks require no begin for reserved-only
intent, unconfirmed observation or an unreleased observer lock, then exactly one
begin after release. Mismatched session/current worker and locked-timeout cases
reject with diagnostics. Kiri helper tests passed 3/3 (128.271391 ms), its actual
fake-Claude lifecycle case passed 1/1 (4,871.098399 ms runner time), and Windows
helper tests passed 3/3 (105.3328 ms). Fresh build and diff checks passed. Independent
narrow review approved this test-only scope with no important findings. This
corrects an independently proven missing fixture join; it does not establish the
original failed gate's exact cause.

After that review, exactly one full Linux `pnpm test` ran for `1cf88dd`:

```sh
wsl -d kiri --cd /tmp/openspec-task9a-kiri.XXIHFpbF/repo --exec /bin/sh /tmp/openspec-task9a-kiri.XXIHFpbF/run-as-user.sh sh /tmp/openspec-task9a-kiri.XXIHFpbF/final-handshake-full.sh
```

The durable exit was 0 after the included TypeScript build: 1,083 tests,
1,005 passed, zero failures/cancellations, 78 existing skips, 357,454.123799 ms.
It ran from 17:09:33 to 17:15:35 UTC (362 seconds wall time including build).
All 325 tracked files on both the primary checkout and Kiri copy matched the
pre-run SHA256 manifest before and after execution, with zero drift; the tested
HEAD remained `1cf88dd3f76930f32413d419dd01dbc4eaf3feea` and the checkout was clean.
The acknowledgment helper and retained lifecycle assertions ran in this full gate.
The skip names exactly match the previous inventory: no additions or removals.
The 50 native cancellation cases remain unverified because Kiri lacks machine
identity; a green applicable suite does not turn those skips into passes.

Normal applicable fixture cleanup hooks completed without a reported cleanup-hook
failure or cancellation. No manual cleanup or independent orphan/process inventory
was performed. No provider call, environment change or concurrent heavy Windows
run occurred. This verifies the changed Linux snapshot. The Windows requirement
was subsequently narrowed by the user as recorded above; the interrupted broad
run is not represented as a pass.

## Historical Task9B automated and package checks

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
surface with identical model/config tuple and cwd. At most two inference calls per
driver invocation, 45 seconds each; no tools, files or network actions were
requested from the model.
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

The user-interrupted current Windows run left two additional ordinary fixture
roots, retained untouched:

- `C:/Users/vital/AppData/Local/Temp/runner tests j2Wjah`
- `C:/Users/vital/AppData/Local/Temp/runner-store-planning-pP3Xkj`

A bounded read-only stop audit of the known owned runner/archive/test-runner
command identities found no matching process and no component-context/delegated-
context directory in that audited set. This is not an unconditional all-host
containment claim. No raw protected cleanup, global kill, force action or retry of
the six denied directories occurred.

Retained Linux runtime/cache/source/log prefixes:
`/tmp/openspec-task9a-linux.S8A2lAXH` (Ubuntu, includes kernel-blocked owned child),
and `/tmp/openspec-task9a-kiri.XXIHFpbF` (Kiri, reused focused checks).
The failed `6436df1` full-gate log, exit and timing records remain under
`/tmp/openspec-task9a-kiri.XXIHFpbF/final-retention-full/`; the snapshot manifest
is `/tmp/openspec-task9a-kiri.XXIHFpbF/final-retention-parity.json` and the tested
head is recorded in `final-retention-head.txt` in that prefix. Diagnostic logs,
raw lock-event records and restored instrumentation backup remain under
`/tmp/openspec-task9a-kiri.XXIHFpbF/lock-diagnostics/`. The original failed fixture's
transient lock contents were removed by its normal cleanup; that path is failure
location evidence, not a retained lock to delete. No manual lock removal or
independent final orphan inventory was performed in the Linux gate/diagnostics.

The successful `1cf88dd` full-gate log, exit, UTC/epoch timestamps and complete
skip inventory remain under
`/tmp/openspec-task9a-kiri.XXIHFpbF/final-handshake-full/`. Its manifest is
`/tmp/openspec-task9a-kiri.XXIHFpbF/final-handshake-parity.json`, with the tested
HEAD in `final-handshake-head.txt` in that prefix. The full log SHA256 is
`0144096acd6b64a1ccef3afdb19be05bb1c31d0255f71c927bb194ca18e4b593`.
Earlier failed-gate and diagnostic evidence remains retained alongside it.

No protected resource removal, dependency/global runtime installation, source
copyback from generated output, service or namespace changes occurred in Task9B
or the later verification/diagnostic work described here.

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
11. Use a dedicated Ink page and typed controls across all5 sections, permitting
    focused helper modules without unrelated settings refactoring. Local role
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

17. Include the newly introduced bundled-rule encoding defect in the single final
    fix wave alongside the accepted UI/catalog findings; leave other declined
    behaviors within the approved design and documented limits. Byte evidence
    later identified Windows-1252 separator bytes, corrected to UTF-8 only.
    Recorded cost if wrong: a separator-only readability change. Keep the primary
    checkout frozen until the running Windows gate finishes.
18. Permit the same fix owner to repair the newly introduced normal-poll retention
    regression despite the final-review cap: required dashboard persistence cannot
    leave known browsing breakage. Limit the change and rereview to actual source
    invalidation and unchanged-poll retention; prepare read-only while Linux runs,
    edit only after completion. Recorded cost if wrong: one extra verification
    cycle, without a second broad whole-branch review or unrelated feature work.

For completeness, the earlier watchdog decisions were staged rather than a global
increase: component initially 360 s (up to 60 s later diagnosis); Copilot 720/780 s
child/file (170 s later diagnosis); Store-only 1,560/1,620 s (670 s later diagnosis).
After causal focused checks and observed cleanup, the next full gate was allowed
instead of duplicating the long native focused run. The recorded cost was a possible
full-gate diagnostic cycle, offset by avoiding duplicate native execution. Later
measured Windows scheduling produced the final named budgets in item 13. Timed-out
runs remained failures even when cleanup was subsequently observed.

19. After the bounded investigation, synchronize only the independently proven
    unjoined synthetic Claude startup: actual matching saved `observedSession`,
    `identityConfirmed`, current worker binding and observer-lock completion must
    precede exactly one `begin`. Preserve production guards and keep the original
    full-gate lock-owner cause unresolved. Recorded cost if wrong: three test-only
    files and one reviewed verification cycle, with no production workaround.
    The recorded verification cost includes two prior diagnostics totaling
    10,125.605937 ms, controlled RED 107.010781 ms, Kiri helper GREEN 128.271391 ms,
    fake-Claude lifecycle GREEN 4,871.098399 ms and Windows helper GREEN 105.3328 ms;
    build was not separately timed. No provider calls occurred and no dollar or
    token-cost measurement is claimed.

20. The user superseded the broad final Windows test requirement: stop unrelated
    testing and commit the completed work to `dev`. Retain already completed
    changed-area results, run only the one missing changed Claude native lifecycle
    case, and do not repeat the broad suite. The broad interrupted output remains
    partial rather than a pass. Recorded verification time before interruption
    was 1,519.70 seconds; the single targeted follow-up took 19,650.1787 ms.
    The tradeoff is explicit: no completed current Windows full-suite result,
    with changed-scope coverage and the successful full Linux result retained.
