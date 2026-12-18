# Advisory conflict scans on Linux

Linux x86_64 6.8.0-155-generic, Node v24.16.0, pnpm 11.7.0, openspec-runner 0.1.0. The installed OpenSpec CLI reported 2.4.0. Conflict detection reads local files and Git history and does not invoke OpenSpec. No Windows run or upstream version matrix is claimed.

## Command checks

- `pnpm run build && node test/helpers/run-tests.mjs test/change-conflicts.test.mjs` passed after the initial missing-module failure.
- `node bin/openspec-runner.js conflicts demo --json` returned identical JSON twice in a temporary Git repository with matching API deltas. Git status stayed unchanged. The [team guide](../team-workflow.md#review-overlapping-changes) includes this output. The local CLI test also ran with an empty PATH.
- `node bin/openspec-runner.js conflicts --feature feature --store "$STORE" --map "$MAP" --json` returned identical JSON twice for two approved features in a disposable Store. Removing the mapped checkout discarded component matches and reported missing coverage. The coordination tests compare approval records, dependencies, Store HEAD and assignment preview tokens across reads.
- `node bin/openspec-runner.js conflicts demo --store . --json` and an absent local target returned errors as expected.
- `pnpm pack --dry-run` included the compiled scanner, updated team guide and planning skill. Relative links in the edited guides resolved.

A separate approved feature scan ran twice with only Git available on PATH. It reported `feature/api` and `feature/shared` with no gaps or matches. Store and implementation HEADs and porcelain status stayed unchanged.

## Regression coverage

The initial focused integration run passed 41 tests with no skips after the missing CLI, dashboard transport and approval-preservation tests first failed. The command was `pnpm run build && node test/helpers/run-tests.mjs test/conflicts-cli.test.mjs test/dashboard-planning.test.mjs test/coordination-acceptance.test.mjs`.

Four review regressions failed before the fixes and passed afterward. They exercise quoted Markdown fences, a committed peer missing from the working tree, an oversized replacement delta during Store freshness validation, and changes to unregistered sibling artifacts or mapped checkout HEADs. The focused rerun included the unchanged dashboard poll regression and passed all five cases.

## Final release checks

`pnpm test` exited 0 after review fixes on Linux. Of 1,323 tests, 1,295 passed, 28 skipped and none failed or were cancelled. The skipped cases include Windows and opt-in installed-tool checks. The earlier run before review fixes passed 1,293 with 28 skips and no failures. The final `pnpm pack --dry-run` and `git diff --check` both exited 0.
