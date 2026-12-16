# Lifecycle workflows on Linux

Linux x86_64 6.8.0-155-generic, Node v24.16.0, pnpm 11.7.0,
openspec-runner 0.1.0. OpenSpec 2.4.0 was installed. The 2.1.1 and 2.3.0
processes used isolated temporary package prefixes. Git fixtures used fake
provider discovery and disposable worktrees. No tracker was contacted.

## Automated checks

Focused commands used `pnpm run build` and `node test/helpers/run-tests.mjs`.
The final suite includes additional regression tests added after the focused runs.

| Files under test/ | Passed | Failed | Skipped |
|---|---:|---:|---:|
| lifecycle-create, lifecycle-cli | 8 | 0 | 0 |
| lifecycle-apply, runner, store-execution, openspec-snapshot | 65 | 0 | 1 |
| lifecycle-archive, feature, store-archive | 25 | 0 | 0 |
| store-settings-concurrency, lifecycle-apply after publication fix | 7 | 0 | 0 |

The first full run caught an assignment check ahead of the settings guard.
The corrected path rechecks the prepared observation before opening Apply
and before publishing the assignment. The review regressions exercise a
supervised reviewer after two local integrations, a premature archive commit
while a decision is pending, and a missing completion after canonical acceptance.

`OPENSPEC_TEST_LIFECYCLE=1 node test/helpers/run-tests.mjs test/store-only-multi-repo.test.mjs`
passed with three implementation repositories and two concurrent workers.
The coordinator declined the API suggestion before assigning and saw the
completion suggestion only after canonical acceptance. Archive inspection
preceded explicit delivery. The archive interruption fixture separately verified
one move, a paused journal and no delivery on declining the suggestion.
The same multi-repository command with `OPENSPEC_TEST_LIFECYCLE=shared`
passed with one shared suggestion before the assignments and one after the
last mapped component merge.

## Native checks

`node test/live/openspec-store-smoke.mjs` passed all eight checks on each of
2.1.1, 2.3.0 and 2.4.0, including real Store archival and collision handling.
These checks cover the underlying CLI and Store adapter.

In disposable Git projects with process-local home, configuration and cache
directories, the planning session used `lifecycle start CHANGE --kind create
--operation ID --dry-run --json`, confirmed each token, performed
`openspec new change` once and advanced with `--outcome created`.

| OpenSpec | Runner exercise |
|---|---|
| 2.1.1 | Legacy creation without actions completed after the verified missing-create diagnostic |
| 2.3.0 | Default creation passed with both suggestions declined. Explicit schema selection failed with the upstream missing-change diagnostic |
| 2.4.0 | Creation passed with explicit schema and both suggestions declined. Separate linked folder preset selection passed |

On 2.3.0 and 2.4.0, `lifecycle start CHANGE --kind apply` on committed
all-done tasks returned only `change.apply.completed`. The 2.4.0 ready preview
listed both actions. `lifecycle history demo --json` stayed empty after preview
and `feature status demo --json` showed the approval boundary.

Windows, macOS, live provider sessions and external action delivery were
not verified by these runs. Missing upstream skills and user cancellation are
planning-session responsibilities. The runner does not launch an upstream agent.

## Release checks

`pnpm test` exited 0 on the final implementation at `3cdfbfb` with 1,251
passed, 0 failed and 28 skipped out of 1,279 tests. The initial run had
1,247 passed, 1 failed and 28 skipped. The concurrency regression above
accounted for that failure. `git diff --check`, the changed Markdown links
and `pnpm pack --dry-run` passed. The package includes the workflow module,
declarations, operator guide and updated skills. No package was published.
