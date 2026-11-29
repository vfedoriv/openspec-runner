# Store dashboard settings verification — 2026-11-28

## Scope and environment

Local Windows checkout, Node built-in test runner, compiled TypeScript modules.
All Store/code repositories, OpenSpec/Codex executables, machine maps and XDG
configuration/data used by the new acceptance fixture are disposable. No real LLM,
network lookup, user registry update, automatic commit or protection relaxation is
part of this verification. Fixture commits are explicit test lifecycle steps.

Tasks 1–8 implementation/review evidence remains in the implementation ledger.
This record describes Task 9 and separates automated native process checks from
physical terminal interaction.

## Disposable phased acceptance

`test/store-settings-acceptance.test.mjs` starts with shared/component discovery
without runner files or a feature manifest. It runs the existing public
`init --store --file --json`, adds two current features reusing the API project,
then previews/applies runner defaults, multiline OpenSpec context and task
dependencies, previews a manifest draft, validates an explicit saved machine map,
and clears/reselects the machine default in a private child process. Preview/cancel
preserves source bytes and HEAD; each planning apply changes one selected file,
without history changes until the fixture explicitly commits. Code checkouts remain
free of planning/runner files.

## Real native lifecycle and entry serialization

The lifecycle case uses `storeFeatureFixture`, real `Coordination` and `Component`
APIs, Git repositories, actual protected context import and the standard Windows
child helper. Public approval/assignment records are never synthesized. It proves
usable CLI `launch --dry-run --json` before revocation, rejection of the old scope
after public revoke, separate settings/manifest saves and explicit commits, public
renewal, rejection until explicit retirement and replacement import, and usable new
CLI launch preview afterward. Original approval/assignment and sealed context bytes
are retained. Dry-runs and failures create no attempts/jobs or code commits.

Two separate cases call actual `Component.import` and actual `Runner.launch` while
a live process holds the real common-Git Store settings guard. A narrowly scoped
`writeFileSync` observer records the OS `EEXIST` from the genuine `wx` lock attempt,
then rethrows it unchanged. After that marker, the parent manually dirties approved
planning bytes and releases the holder immediately. This models an external editor;
active assignments correctly forbid a successful settings save. Rejection must be
from fresh dirty-source validation, never lock timeout, with no new binding/import
publication, attempts, workers, worktrees or history commit. No fake lock or synthetic
binding is the sole proof. CLI dry-run is kept separate because it does not reserve.

The fixture registers the original imported binding for cleanup before replacement;
cleanup restores the old and current protected contexts using existing platform
helpers. Production ACL/mode protection remains unchanged.

## Current command evidence

- `pnpm run build`: passed before focused acceptance execution.
- Initial acceptance run: 1 native case passed, 2 test assertion/helper failures.
  The CLI task preview uses `task`, not `id`; unmanaged Feature state must be read
  through the optional state reader. These were test defects; no production fix.
- `node --test test/store-settings-cli.test.mjs`: 1 passed, 0 failed; public JSON read, bounded-stdin preview, exact-token apply and stale-preview rejection. Log: `.superpowers/sdd/store-dashboard-settings/task-9-cli-resume.log`.
- Saved fourth acceptance run: 3 passed, 1 fixture-helper failure after retirement. The no-worker assertion used guarded `readFeature` on a retired binding; fixture now reads retained state bytes for that phase.
- Resume all-four run: phased and both actual reservation-contention cases passed (3); lifecycle reached replacement then failed shared-context teardown. Existing singleton production restoration correctly rejected shared ancestors. Test-only teardown now verifies protection, uses trusted journal restoration for the newest shared disposable context (matching the existing native protection test), then restores the remaining singleton.
- Final narrow public native lifecycle + teardown: **1 passed, 0 failed**, exit 0, 98.9 seconds (`final-fix-lifecycle.log`). Node test-name pattern was passed directly through the standard-child helper. This plus the preceding three-case success establishes each case separately; a successful combined full run remains for root verification.
- Final reviewed effort-control fix: `pnpm run build` passed; `node --test test/dashboard-settings.test.mjs` **37 passed, 0 failed**. Two focused regressions failed before the fix (opaque effort and actual model restriction); final tests cover both and unsupported Copilot reset. Logs: `final-fix-red.log`, `final-fix-build.log`, `final-fix-green.log` in the plan workspace.
- `git diff --check`: passed after final source, test-budget and documentation updates. Changed-file inventory reviewed; generated dist and graph output are ignored, unrelated .idea/encodings.xml is preserved, and no changes were committed or staged.

## Final root verification

- Full `pnpm test` (build included): **621 passed, 28 failed, 210 skipped**, 859 total, exit 1, 1,178,964 ms (19 min 39 s). This ran before the final UI/lazy-import corrections. The new standard-Windows-child Store settings acceptance passed **4/4** in 240.2 s. A green unfiltered rerun has not been claimed.
- Final rebuilt `pnpm pack --dry-run`: **passed**, exit 0; new compiled modules, dashboard guide and verification document are included (`final-pack-after-fixes.log`). No tarball was created by the dry run.
- Final whole-branch review and scoped re-review completed. Both documentation findings were corrected. Root checked the residual effort-reset and lazy-loader diffs and ran their covering tests after rebuilding. Root final changed-file/diff check passed after the finite test-deadline adjustment.
- Native ConPTY smoke (root observed, 80×24; `task-9-native-tty.md` in plan workspace): `g` → Store settings → shared runner → Parallel workers 4→3 → stage/preview/confirm; actual runner YAML became 3 and `q` exited 0. `m` opened THIS MACHINE read-only, without a machine operation. This is partial native-terminal evidence.
- Additional root native ConPTY stale-preview/cancel smoke: previewed parallel 3→2; an external edit set actual bytes to 5; confirmation reported “Settings preview is stale; review again”, retained draft 2 and actual bytes 5. Escape cancelled and `q` exited 0.
- Remaining terminal checklist: PENDING; multiline editing, unknown model, resize/scroll and other unobserved interactions are not established by this smoke or automated fixtures.

Physical checklist: fresh Store open; select shared/component scope; edit and
restore defaults; multiline paste/edit and full diff navigation; enter an unknown
model; scroll a short/narrow terminal; cancel without writes; invalidate a preview
by external edit; inspect unavailable OpenSpec diagnostics; explicitly confirm one
save; switch a saved map and verify collector replacement; inspect an isolated
machine operation disclosure. Record actual terminal dimensions and outcomes.

The unchanged preimplementation baseline had one `copilot-vscode` Store lifecycle
failure (`Stale stop before report acceptance`). Retain its distinction from new
acceptance results; it is not permission to claim a green final suite.

## Operator screen examples

The [Store settings screen examples](../dashboard-guide.md#store-settings-screen-examples) show source-verified illustrative scope, draft, preview and THIS MACHINE frames, with example values and current key bindings. They are illustrations, not screenshots or additional terminal-test evidence. README links directly to this section.

## Final integration findings and follow-up

The full-suite run exposed 25 discovery failures caused by the new static
coordination-settings import in dashboard-action-runner. Claude/Copilot import
that module for the shared child-process helper; isolated probes intentionally
copy compiled modules without YAML. A temporary-copy A/B diagnostic removed only
that static import and ran both unchanged discovery files on the same Windows
host: 37 passed, 0 failed, 17 skipped. This corrects the initial, premature
Windows-fixture hypothesis. The source fix loads coordination settings only inside
the approval-check branch. Compiled output stayed frozen during that run. After it exited, the final build
and covering tests passed as recorded below.

Scoped re-review accepted both documentation corrections and fixture cleanup.
It found stale catalog restrictions after resetting a task model. Root confirmed
the same issue for coordination roles. Both descriptors now use only the candidate
explicit model; an omitted/inherited unknown model uses opaque capability fallback,
with service/adapter validation still authoritative. Four keyboard regressions
were kept outside the active suite until it exited; three task variants and a
coordination descriptor reproduction failed against the old compiled output.
They were restored and all 41 final UI tests passed after rebuilding. Root independently inspected these
small follow-up diffs; no further broad review wave was dispatched.

## Rebuilt covering results and native timeout diagnosis

- `node --test test/claude-model-discovery.test.mjs test/copilot-model-discovery.test.mjs test/dashboard-settings.test.mjs test/dashboard-actions.test.mjs test/store-settings-cli.test.mjs`: **102 passed, 0 failed, 18 skipped**, 120 total, exit 0, 110.7 s (`final-fixes-covering.log`). This includes all 25 formerly failing discovery cases and all four model-reset regressions.
- `node --test --test-name-pattern='separate approval check' test/coordination-settings.test.mjs`: **2 passed, 0 failed**, exit 0 (`final-approval-check.log`). This exercises the actual lazy-loaded approval branch and stale-input rejection.
- The full-run remaining failures were one Copilot lifecycle stale-stop error and two child deadlines (270 s Store execution; 590 s four-repository lifecycle). The stale-stop error class was already present at baseline; its affected surface differs between runs (baseline copilot-vscode, current copilot). No production hook checks were relaxed.
- Store execution diagnostic: original assertions with opt-in phase stamps in an ignored copy, invoked directly through the same standard-Windows-child helper with a 900 s Node test bound: **2 passed, 0 failed**, exit 0, 188.1 s (`final-store-execution-isolated.log`). No assertion lines differ; no Windows protection checks were bypassed. The large lifecycle reached implementation, review/repair, export, retirement, replacement import and cleanup. This supports concurrent-load timing as the earlier deadline cause; it does not turn the failed full run into a pass.
- The additional helper-only dirty-planning test was removed because the real Task 9 launch-contention case exercises the same gate with stronger no-side-effect assertions. This reduces duplicate fixture cost. It is not claimed as the timeout fix: the captured timeout happened inside the preceding large case.
- Four-repository diagnostic with existing phase tracing and the same 900 s native bound: **1 passed, 0 failed**, exit 0, 548.2 s (`final-multi-repo-isolated.log`). This runs the original test body through the standard-child helper: all three components were accepted, merged, reviewed, completed, cloned and archived. Trace confirms progress rather than a silent hang. Both timeout scenarios therefore pass with unchanged behavior assertions. Finite native test headroom was then adjusted: Store execution child/file limits 390/420 s, multi-repository child/file limits 890/900 s. Root inspected the exact three-file patch and all three files pass node --check. No assertion, privilege or production safety check changed. The adjusted unfiltered suite has not been rerun.
- Measured clean-planning guard cost in a separate five-file fixture: mean 355.7 ms over five calls (eight Git subprocesses per call). This is measurable cumulative overhead, not proof of the exact timeout cause; no unverified optimization was introduced.

The disposable native terminal fixture remains in the OS Temp directory because tool policy rejected its recursive cleanup. No real machine registry/configuration or user repository was modified by those smoke checks.

## Store navigation and gallery correction — 2026-11-29

User clarified that Store must appear in the top navigation and examples should
match the existing framed Overview gallery. Store is now the sixth view; the
Project actions entry opens the same tab. Store scope/editor/preview and THIS
MACHINE retain the shared frame. Empty selection has explicit onboarding, while
Store-only selection without a map displays its observed Store root rather than
misstating that no Store was selected. No configuration backend or authority
interface changed in this amendment.

The gallery contains four illustrative Store frames generated with dashboardFrame,
validated at 96 columns × 22 rows, with Store selected and the existing anchor
preserved. All other gallery tab strips and the six-view documentation were updated.
These frames remain illustrations, not native screenshots.

Root verification:

- Selected `pnpm test` for dashboard-ui/settings/layout/cli/connection-owner:
  **113 passed, zero failed**, 35.9 s (`task-10-root-pnpm-final.log`).
- After the final Store-only header correction, `pnpm test test/dashboard-settings.test.mjs`:
  **47 passed, zero failed**, 21.2 s (`task-10-root-settings-final.log`).
- Independent task review and scoped re-review approved the fixes, including the
  long multiline cursor, documentation count, target reasons/references, and final
  display-only no-map header correction.
- Native Windows ConPTY at 80×24: Store appears in the Overview tab strip; left
  wraps to Store; the frame stays selected during shared runner field editing,
  preview and THIS MACHINE. Preview/apply changed disposable runner concurrency
  from 4 to 3, verified by independent file read. Machine form was read-only in
  this smoke; no registry mutation. Escape returned to scope and q exited 0.
- Final native recheck with --store and no --map displayed the selected Store
  root in the scope header and q exited 0. No broad physical-resize check is claimed.
- Final gallery shape/selected-tab validation and git diff --check passed. No
  generated dist or unrelated IDE changes were staged or committed.

The earlier unfiltered full-suite failures and broad host-manual checklist are
still qualified above. This presentation-only amendment used selected dashboard
checks rather than claiming that the entire integration suite was rerun.
