# Dedicated Store checkout verification

Tested implementation `0b4cb83` on Linux x86_64 6.8.0-155-generic with Node
v24.16.0 and pnpm 11.7.0. The system OpenSpec was 2.4.0. Temporary installation
prefixes supplied 2.3.0 and 2.1.1 on process-local paths. Each native run used
isolated home, configuration, data and cache directories. No provider ran.

## Native commands

Run `pnpm run build` before these checks. Use one CLI version per process.

```sh
node test/live/openspec-store-smoke.mjs
OPENSPEC_CONNECTION_SMOKE=1 node --test --test-name-pattern='optional installed OpenSpec' test/store-connections.test.mjs
```

| OpenSpec | Smoke passed | Failed | Unsupported | Connection test |
|---|---:|---:|---:|---|
| 2.1.1 | 8 | 0 | 1 | 1 passed |
| 2.3.0 | 8 | 0 | 1 | 1 passed |
| 2.4.0 | 9 | 0 | 0 | 1 passed |

Only the dedicated scenario was unsupported on the two earlier versions.
The separate connection tests had no failures or skips.

The Store smoke test creates a clone under the first project and an external
linked worktree for the second. It runs the following CLI sequence with each
operation file and a fresh token from its own preview.

```sh
node bin/openspec-runner.js store-connections --file bind.json --dry-run --json
node bin/openspec-runner.js store-connections --file bind.json --confirm TOKEN --json
node bin/openspec-runner.js store-connections --file unbind.json --dry-run --json
node bin/openspec-runner.js store-connections --file unbind.json --confirm TOKEN --json
```

On 2.4.0 each confirmation returned `"applied": true`. Project-local
`openspec context --json` and runner status resolution selected distinct roots.
From inside the linked worktree, `openspec context --json --store runner-live`
selected that worktree. A third project's reference used the registered checkout.
The first unbind preserved the only copy of a commit and its file, blocked parent
cleanup and left the second root unchanged. The second unbind preserved HEAD.
The separate connection check covers setup, setting and clearing the default,
unregister, register and a final unregister.

## Regression checks

The unchanged baseline passed 1,252 tests with 28 skipped. The focused cleanup,
ownership and three-repository delivery run passed all 11 tests. One repeat
overlapped the package prepack build and a worker reported a missing export
from `dist/codex.js`. Running against stable compiled output passed all 11 again.
A development suite run saw the new fallback regression before its fix and
reported 1,263 passes, one failure and 28 skips. The focused regression passed
after the status reader began checking the declared checkout.

Native Windows cleanup, path handling and CLI behavior remain unverified.

## Final release checks

- `pnpm test` completed in 217.2 seconds. Of 1,294 tests, 1,266 passed,
  28 skipped and none failed or were cancelled. The optional connection test
  skipped by default ran separately for all three versions above.
- `pnpm pack --dry-run` rebuilt the package and included both Store modules,
  their declarations and both updated guides.
- `git diff --check` and local link validation passed.
