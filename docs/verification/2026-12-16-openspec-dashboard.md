# OpenSpec dashboard verification

Linux x86_64 6.8.0-155-generic, Node v24.16.0, pnpm 11.7.0. The installed CLI was OpenSpec 2.4.0. Each older binary ran on a process-local PATH. Native fixtures used disposable Git projects and isolated home, configuration, data and cache directories.

## Native diagnostic

After `pnpm run build`, each process ran `node bin/openspec-runner.js doctor --openspec --change demo --update-preview --json` using the absolute runner entry path. Each project had a spec-driven config, one numbered task and matching v2 runner and execution files. None had a prior approval or installed workflow skills. The report identified unknown baseline and missing skills.

| OpenSpec | Exit | Lifecycle | Presets | Dedicated | Changes | Failures | asks |
|---|---:|---|---|---|---:|---:|---|
| 2.1.1 | 0 | no | no | no | 0 | 0 | absent |
| 2.3.0 | 0 | yes | no | no | 0 | 0 | absent |
| 2.4.0 | 0 | yes | yes | yes | 0 | 0 | true |

All three incomplete fixtures without runner and execution YAML exited 1 with missing planning file diagnostics while retaining the preview. The automated suite covers a failing preview with `asks: false`.

## Dedicated checkout and lifecycle edit

On 2.4.0 a temporary project bound a separate clone through `store-connections --dry-run` and exact confirmation. A folder preset supplied one proposal rule group. A local journal contained a pending suggestion. Both calls to `doctor --openspec --change demo --json` exited 0. The dashboard planning transport returned identical rows before and after changing the preset. The results showed zero explicit and one effective rule group, an offered action without its private text, and a changed preset digest on refresh.

The same fixture used `store-settings --store PATH --kind openspec --file PATCH --dry-run --json` and repeated it with `--confirm TOKEN` to save one local trigger. Git HEAD stayed fixed, the tracked diff contained only `openspec/config.yaml`, and the isolated home had no generated agent skills. A separate `node --test test/live/openspec-dashboard-smoke.mjs` run on 2.4.0 passed (1 test, 0 failures, 0 skips). It resolved the shared owner and its history, blocked saving on the assigned component, and verified that a save on an unrelated component preserved the coordinator snapshot and HEAD. Delayed connection changes and interrupted publication were exercised in automated tests. No provider work, upstream preset write or real credential prompt was requested.

## Automated checks

Focused commands used `pnpm run build` followed by `node test/helpers/run-tests.mjs` with the doctor, dashboard, connection owner, settings and concurrency files named in the plan. The final Linux run of `pnpm test` on the reviewed code at `9d158b1` ran 1,306 tests with 1,278 passes, 0 failures and 28 skips. `pnpm pack --dry-run` exited 0 and included both new compiled modules and declarations. Windows and macOS were unverified.
