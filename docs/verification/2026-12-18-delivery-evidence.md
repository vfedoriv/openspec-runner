# Delivery report verification

Linux x86_64 6.8.0-155-generic, Node v24.16.0, pnpm 11.7.0,
openspec-runner 0.1.0. The installed OpenSpec CLI reported 2.4.0.
These readers use existing records. Disposable Git fixtures supplied fake
upstream commands and providers. Windows and live upstream version compatibility
remain unverified. Initial `git status --short` showed modified
`.codebase-memory/artifact.json` and `.codebase-memory/graph.db.zst`.
Both were excluded from the commits.

## Commands and results

After `pnpm run build`, the three plan groups ran with
`node test/helpers/run-tests.mjs` and the files listed below.

| Test files under `test/` | Initial failure | Passing run |
|---|---|---|
| delivery-report.test.mjs, summary-evidence.test.mjs, summary-shared.test.mjs | Missing report module | 16/16 |
| delivery-report-cli.test.mjs, summary-cli.test.mjs, summary-store.test.mjs | Unknown flag | 5/5 |
| delivery-report-dashboard.test.mjs, summary-dashboard.test.mjs, summary-lifecycle.test.mjs | Missing action and panel | 6/6 |

Two runs of `node bin/openspec-runner.js summary demo --delivery-report --json`
in the same local fixture returned
`2883e7d1a6541ce5079bbccdfab34b9991876aa53fd9b58894cbeed4dd00b674`.
The CLI tests compared Markdown with the exported file, verified redaction
and rejected a stale source, existing targets and a symlinked parent.
`coordination summary feature --store PATH --map FILE --delivery-report --json`
showed a changed digest after archive delivery. The previously selected
narrative retained its original source digest and bytes.

Self-review reproduced three additional failures involving a failed process,
a stale review and an unresolved action. After correction,
`node --test test/delivery-report.test.mjs` passed 6/6 and
`node --test test/summary-lifecycle.test.mjs` passed 3/3.
`pnpm pack --dry-run` exited 0 and listed the compiled report, declarations,
delivery guide and summarization skill. No package was published.

The first `pnpm test` passed 1,320 tests with 28 skips and no failures.
A follow-up assertion found the aggregate archive stage lacked a reference
to its approval. The stage now cites current target preparations and their
delivery records as well as consent. After rebuilding,
`node test/helpers/run-tests.mjs test/delivery-report*.test.mjs test/summary-*.test.mjs`
passed 30/30. The Store-only multi-repository scenario exercises component
receipts and a report reconstructed from cloned repositories.

One `--help` invocation overlapped TypeScript output generation and reported
a missing compiled export. Running `node bin/openspec-runner.js --help` after
the build completed displayed both report forms.

The next `pnpm test` exited 1 with 1,319 passes, one failure and 28 skips.
The fake Copilot process did not reach readiness in the historical Linux
roots case (`test/helpers/copilot-recovery-fixture.mjs:90`).
`node test/helpers/run-tests.mjs test/copilot-recovery.test.mjs` passed all
29 cases separately, including that one. No recovery code or test timeouts
were changed.

The final unchanged `pnpm test` exited 0 with 1,320 passes, 28 skips and
zero failures (1,348 total). The final `pnpm pack --dry-run` and
`git diff --check` passed. The new guide and verification links resolved.
