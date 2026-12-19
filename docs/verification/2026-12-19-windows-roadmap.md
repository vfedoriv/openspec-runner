# OpenSpec roadmap verification on Windows

Tested the [roadmap](../superpowers/plans/2026-12-12-openspec-roadmap.md)
on Windows x64 build 26300 with Node 24.21.0, Git 2.51.1.windows.1,
pnpm 11.7.0 and npm 12.2.3. The starting revision was `4cc98e0`.
The only initial working tree change was a staged IDE file.

## Native OpenSpec checks

The global CLI stayed on 2.1.1. For each newer version, I installed
`@fission-ai/openspec` at the exact version with `npm install --prefix`
in a separate temporary directory and prepended its `node_modules/.bin`
to the test process PATH. Tests used disposable repositories, isolated
configuration and home directories, and disabled OpenSpec telemetry.

| Exercise | 2.1.1 | 2.3.0 | 2.4.0 |
|---|---|---|---|
| Store smoke checks shared by all three versions | 8 passed | 8 passed | 8 passed |
| Dedicated checkouts | Unsupported | Unsupported | Passed |
| Default Create workflow | Passed | Passed | Passed |
| All-done Apply preview | Untested | Passed | Passed |
| Review hook recovery with a fake worker | Unsupported | Passed | Passed |
| Shared dashboard history and settings | Untested | Untested | Passed |
| Folder preset and conflict scan | Untested | Untested | Passed |
| External folder preset approval and plan diff | Untested | Untested | Passed |

After building, `node test/live/openspec-store-smoke.mjs` exercised project
skill installation, registered and missing roots, project pointers, stale
selectors, strict validation, archive and collision handling. The 2.4.0
exercise also previewed and confirmed binding and unbinding two checkouts.
The nested checkout retained its unpushed commit.

For Create, I previewed and confirmed `lifecycle start demo --kind create`
with a fresh operation ID, ran `openspec new change demo` once, and advanced
with `--outcome created`. On 2.1.1 the workflow cleared without actions.
On both newer versions I declined the before and completion suggestions
individually. After committing completed tasks and runner settings,
`lifecycle start demo --kind apply --operation apply1 --dry-run --json`
returned `all_done`, an empty before list and one completion action.

For the review check, set `OPENSPEC_TEST_RUNNER_HOOKS_CLI` to the absolute
path of the installed package's `bin/openspec.js` and run
`node --test --test-name-pattern="two suggestions" test/runner-hooks.test.mjs`.
The coordinator resumed twice, declined one suggestion and accepted, claimed
and reported the other. The history contained one sequence of transitions.

The elevated host triggered the expected delegated-context guard. Run the
dashboard check in a standard Windows session or use the repository's helper
from PowerShell with 2.4.0 on PATH.

```powershell
@{ node = (Get-Command node).Source; args = @("--test", "test/live/openspec-dashboard-smoke.mjs") } |
  ConvertTo-Json -Compress |
  pwsh -NoProfile -NonInteractive -File test/helpers/standard-windows-child.ps1
```

In a project with spaces in its path, `presets inspect demo --json` selected
the folder preset `backend` and the packaged `spec-driven` schema. Checking
task 1.1 preserved the instruction digest. Changing only preset context
changed it. `conflicts demo --json` scanned the single change with no gaps
or matches. `summary demo --delivery-report --json` rejected this unlaunched
change because it had no execution state.

In a separate managed project, editing the external folder preset's context
invalidated a preview token before worktree allocation. A fresh approval
succeeded. The delivery report rejected the incomplete managed lifecycle.
In the plan diff exercise, `plan diff demo --json` returned zero entries
after approval and one after a task model edit. After an additional external
preset edit, the passive comparison still showed one entry and unknown
external freshness. Adding `--refresh` showed two entries, changed external
instructions and affected task 1.1. Runtime file names and contents matched
the approved state after every comparison.

## Windows fixes

The original resolver rejected the npm 12.2.3 launchers before reading
the CLI version. The new template recognizes the placement of PATHEXT
after endLocal. All eight platform command tests passed, including literal
argument handling and rejection of a modified wrapper with fixed arguments.
The review hook test previously failed with `spawnSync openspec ENOENT`
on both newer versions. It now uses the runner's platform-aware command
resolver to read the upstream listing.

The creation tests used a POSIX shell executable. A Node fixture now covers
the same four cases on Windows. The Codex resume test now runs the real
runner method with a legacy state that has no captured instructions.
Six Store tests use the existing restricted Windows child process to exercise
delegation without changing the parent token. All 18 tests in those three
files passed in a separate standard session.

With `core.autocrlf=true`, three contained preset tests failed on the first
approval. Git changed the fixture's LF schema bytes to CRLF when populating
the integration worktree. All three passed with process-local conversion
disabled. The fixture now pins LF for its text collection, preserving the
byte-level approval check. See the [user guide](../user-guide.md#explain-planning-drift).

## Repository checks

The first `pnpm test` ran while fixes were in progress. It recorded 1,081
passes, 12 failures and 215 skips. Ten failures involved the six Store cases,
three preset cases and Codex resume described above. Two others passed on
focused retry and in the clean run. The review exit-code scenario saw
`write EPIPE` during a concurrent rebuild, and the Claude raw-NUL rejection
test saw `EPERM` during temporary directory cleanup.

The clean `pnpm test` built TypeScript and exited 0 in 707 seconds.
Of 1,308 tests, 1,093 passed and 215 were skipped. None failed, were
cancelled or remained marked todo. The skips covered 124 POSIX delegation
fixtures, 52 Linux process or signal checks, 37 generic skips including the
separate Store smoke exercise, one standard-token case and one console
Ctrl-C case. The native checks above are separate from these totals.

After the full run, I repeated the skipped Windows delegated import case
from `test/component.test.mjs` with `standard-windows-child.ps1`. The
fixture initially treated `codex --version` as a worker launch. After a
test-only change to reuse the original fake for discovery, this case passed
independently (1 pass, 0 skips). It exercised import recovery, an NTFS
write denial, simulated Claude review and repair, and submission export.

`pnpm pack --dry-run` included the Windows command resolver, delivery report
module and user guide. No package was published. No live provider sessions,
external tracker actions or manual console Ctrl-C checks were performed.
