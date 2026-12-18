# Lifecycle receipt verification on Linux

Linux x86_64 6.8.0-155-generic, Node v24.16.0, pnpm 11.7.0,
openspec-runner 0.1.0. The installed OpenSpec CLI reported 2.4.0.
These receipt checks use disposable Git repositories and injected actions.
The lifecycle commands do not invoke upstream OpenSpec or a provider.

## Checks

Each focused run used `pnpm run build` followed by
`node test/helpers/run-tests.mjs` with the files below.

| Test files under `test/` | Passed | Failed | Skipped |
|---|---:|---:|---:|
| lifecycle-actions.test.mjs | 2 | 0 | 0 |
| lifecycle-journal.test.mjs, coordination-state.test.mjs, coordination-runtime.test.mjs | 40 | 0 | 0 |
| lifecycle-cli.test.mjs, coordination-cli.test.mjs | 10 | 0 | 0 |

The initial tests failed on missing modules and unknown CLI commands. A
cross-operation preview also incorrectly exited 0 before the selector check
was added. The regression now requires exit 1. Two processes confirming
one claim token returned one success with instructions and one failure.

`node bin/openspec-runner.js lifecycle history demo --json` exited 0 with
an empty operations array in the project checkout. In a two-action fixture
the CLI accepted a suggestion and claimed it. A fresh history process showed
the reservation. A second claim failed with exit 1. Explicit confirmation
of an existing tracker update recorded uncertainty followed by completion.
No external tracker was contacted.

The Store fixtures exercised interrupted writes on both sides of publication,
a stale clone, a synchronized handoff, dirty state, a settings guard and an
unrelated assignment. Published history omitted the private instruction path.
The checks cover the [receipt protocol](../team-workflow-reference.md#lifecycle-decisions-and-recovery)
only. Native Windows, macOS, upstream version compatibility, live tracker
delivery and automatic workflow execution were outside this run.

## Review follow-up

The first full `pnpm test` run passed 1,236 tests with 28 skipped and no
failures. Additional tests reproduced independent startup on a clone copied
before reservation, stale confirmations after a round-trip handoff, an
interrupted transfer that could not resume and a second checkpoint that
conflicted with the first. All four passed after the fixes. A separate
disposable Store exercise reserved an action, recovered to ready with
evidence, claimed and reported it, then reused the action ID at the completed
checkpoint. Both checkpoints replayed in order at revision 7.

The final combined run of all six focused files passed 55 tests with no
failures or skips. The final `pnpm test` exited 0 with 1,267 tests,
1,239 passed, 28 skipped and zero failed or cancelled. The package check
`pnpm pack --dry-run` included all three lifecycle modules, their declarations
and the operator guide. Local documentation links and `git diff --check`
passed. The pre-existing changes to the two codebase graph files were
excluded from the commits.
