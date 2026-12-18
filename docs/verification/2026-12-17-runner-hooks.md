# Runner hook verification on Linux

Linux x86_64 6.8.0-155-generic, Node v24.16.0 and pnpm 11.7.0.
The implementation under test was `ec4ff34`. The initial checkout was on
`dev` with changes in the two tracked codebase memory files. Those changes
were excluded from the implementation commits.

## Native OpenSpec checks

Disposable Git repositories used manual worktrees, an isolated home and
a fake review provider. OpenSpec 2.4.0 was installed. The 2.1.1 and 2.3.0
executables came from temporary, process-local package prefixes.

| OpenSpec | Command and result |
|---|---|
| 2.1.1 | `openspec lifecycle actions --at custom.runner.review.completed --json` exited 1 with unknown command, as expected |
| 2.3.0 | The listing exited 0. The review and recovery exercise passed once with no skips |
| 2.4.0 | The listing exited 0. The review and recovery exercise passed once with no skips. A separate folder preset probe returned project and preset actions in separate ordered lists |

To run the review exercise after `pnpm run build`, set `CLI` to the absolute
OpenSpec executable path and `TEMP_ROOT` to a fresh temporary directory.

```sh
OPENSPEC_TEST_RUNNER_HOOKS_CLI="$CLI" HOME="$TEMP_ROOT" \
XDG_CONFIG_HOME="$TEMP_ROOT/config" XDG_CACHE_HOME="$TEMP_ROOT/cache" \
XDG_DATA_HOME="$TEMP_ROOT/data" OPENSPEC_TELEMETRY=0 \
node --test --test-name-pattern='two suggestions' test/runner-hooks.test.mjs
```

The native listing and `node bin/openspec-runner.js lifecycle list demo --json`
both returned the ordered IDs `one` and `two`. After the worker exited, status
and list showed one review and zero reservations. The coordinator resumed
the same operation twice, declined the first suggestion, accepted and claimed
the second, then reported evidence. History contained one sequence of
`declined`, `ready`, `claimed`, `done`. No instructions appeared in list output.

## Automated checks

The focused commands used `node test/helpers/run-tests.mjs` after a build.

| Files under test/ | Passed | Failed | Skipped |
|---|---:|---:|---:|
| runner-hook-source.test.mjs, openspec-snapshot.test.mjs | 13 | 0 | 0 |
| runner-hooks.test.mjs, lifecycle-journal.test.mjs, coordination-delivery.test.mjs | 33 | 0 | 0 |

The first full run had 1,280 passes, three failures and 28 skips. A concurrent
rebuild temporarily exposed incompatible compiled modules to creation tests.
All four creation tests passed separately. One subsequent run was interrupted.
A clean rerun had 1,284 passes, zero failures and 28 skips. Review then found
two more cases. Both failed before the fixes and passed afterward. A reviewer
editing its checkout after reporting now leaves a failed job. Reconciling an
added task retains the original integration receipt.

Native Windows and macOS, live providers, external notifications and tracker
delivery remain unverified. A local archive supplies no delivery evidence.

The final `pnpm test` exited 0 with 1,286 passes, zero failures and 28 skips
out of 1,314 tests. The shared fixture exercised approval, tuple reviews
and merge receipts. Replay with a second outstanding component suppressed
the delivery event. The local fixture exercised post-report checkout edits,
a late nonzero exit, partial integration and reconciliation.

`git diff --check` and the new Markdown link checks passed. `pnpm pack --dry-run`
exited 0 and included both hook modules and declarations, the coordinator
skill, the workflow guide and this verification record. No package was published.
