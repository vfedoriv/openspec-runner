# Native OpenSpec compatibility verification — 2026-12-12

Native Windows acceptance passed for exact OpenSpec 2.1.1, 2.3.0 and 2.4.0. The retained [compact receipts](2026-12-12-openspec-compatibility-native.json) contain the actual operation outcomes, lifecycle diagnostics and eight named smoke checks per release; they do not require the disposable scratch repositories to remain available.

Host: Microsoft Windows 10.0.26300 (Windows 11 Pro), x64, PowerShell 7.7.0, Node v24.21.0, pnpm 11.7.0. Linux and macOS were not verified. These are OpenSpec/runner checks with disposable Git/manual fixtures, without real provider actions.

| Scope | 2.1.1 | 2.3.0 | 2.4.0 | Total |
|---|---:|---:|---:|---:|
| Confirmed Store operations | 6 PASS | 6 PASS | 6 PASS | 18 |
| Stale-token rejections | 6 PASS | 6 PASS | 6 PASS | 18 |
| Native Store smoke scenarios | 8 PASS | 8 PASS | 8 PASS | 24 |
| Launch guards before allocation | 1 PASS | 1 PASS | 1 PASS | 3 |
| Native ready + lifecycleError rejected by decoder | n/a | 1 PASS | 1 PASS | 2 |

Final `pnpm test` on source `654dcee` completed with exit 1 on the host above. Nine failures match the unchanged-code baseline by exact test name and distinguishing diagnostic; a tenth failure exposed outdated fake OpenSpec operation-help output in the Store settings acceptance fixture. Test-only commit `e14bd1c` corrects the fake operation help; the previously failing phased Store settings case passed on the focused rerun. The full repository gate is not green, and native passes do not establish the wider lifecycle acceptance matrix.

| Repository check | Result |
|---|---|
| `pnpm test` (includes TypeScript build) | 1145 tests; 925 pass, 10 fail, 210 skipped; 0 cancelled, 0 todo |
| `pnpm pack --dry-run` | PASS |
| Local documentation link check | 35 links resolve |

The full run took 2895240.8466 ms. The unchanged-code baseline at `ba97180e53120132451a36696db0b9d34d4e9ecc` was interrupted during `store-only-multi-repo`; its original log has no complete aggregate. The resumed tail reports 99 tests, 93 pass, 1 fail and 5 skipped. A separate direct diagnostic rerun reproduced the earlier eight failures (8 tests, 8 fail). These overlapping records establish the nine known failures below; their counts must not be added into an invented full baseline total.

| Baseline failure recurring in final run | Matching distinguishing diagnostic |
|---|---|
| current snapshots require valid policy and portable context settings | Expected `/integer/`; actual `Unsupported resolved settings; regenerate and obtain fresh approval using effort and a positive contextWindowTokens`. |
| Copilot CLI grants the selected Store runtime on launch and resume | `Unsupported Copilot model or effort`. |
| Store launch rejects hosts without scoped write-denial support before dispatch | Expected `/Store workers require --deny-tool/`; actual `Unsupported Copilot model or effort`. |
| single Fusion-labelled selector stays opaque, ignores Copilot effort metadata, and preserves stale saved choices | Actual efforts low/high, defaultEffort high, effortSupport supported; expected undefined/undefined/unsupported. |
| harness changes validate untouched overrides and never borrow another harness default | Missing expected exception matching `/task 1.1\|effort/i`. |
| shared real fixture initializes explicit Copilot model without Codex configuration | `Copilot requires an explicit model; calling-session inheritance is unavailable`. |
| hooks-disabled scenario accepts exact early launch rejection without any worker | Actual `FAIL`; expected `BLOCKED`. |
| repair acceptance fixture plants an independently reviewable LF policy defect | `Copilot requires an explicit model; calling-session inheritance is unavailable`. |
| copilot-vscode supervises implementation, review, repair and integration | `planning-rules --agent copilot-vscode --json` exits 1: `Unknown harness or planning policy excludes this harness`. |

The additional failure is `Store settings acceptance in a standard Windows child`, with nested `phased disposable Store settings preserve cancel bytes and isolate every save`: expected exit 0, got 1 after `OpenSpec config path capability unavailable; inspect installed help`. Its fake CLI returned generic `--json --string` help for config path/unset, which fails the new positive operation-help requirement. The child reported 4 tests, 3 pass and 1 fail; those nested counts are already represented by the outer test and must not be added to the full-suite totals. Diagnostic matching above excludes timings, absolute checkout paths and incidental asynchronous stack frames.

After `e14bd1c`, `node test/helpers/run-tests.mjs test/store-settings-acceptance.test.mjs` still exited 1: its outer standard-Windows-child test failed, with nested 4 tests, 3 pass and 1 fail. The original phased Store settings case, renewal/import replacement case and launch contention case passed. The import contention case instead received `Repository is locked` where it expected `/committed|planning.*bytes|dirty|changed/i`. A subsequent standard-Windows-child run selecting that import contention case passed: 1 test, 1 pass, 0 fail, 0 skipped in 30269.8188 ms. This records an observed lock-timing flake; synchronization was not changed or established fixed. No further full-suite run was performed after the fixture-only change, so the last whole-suite result remains 1145/925/10/210, not a claimed nine-failure rerun. Production code was unchanged by the fixture repair; focused evidence covers the corrected fake-help case, while the repository release gate remains non-green.

## CLI provenance and isolation

2.1.1 used the existing global `@fission-ai/openspec` package, without changing its installation or configuration. 2.3.0 and 2.4.0 were extracted offline from existing npm cache tarballs into separate scratch package roots. Cached exact `cross-spawn@7.1.2` and `skills@1.9.0` were extracted and linked locally; neither substituted the global tree's `cross-spawn@7.0.6` / `skills@1.8.1`. Their transitive dependencies resolved through installed compatible packages: path-key 3.1.1, shebang-command 2.0.0, which 2.0.2, nostics 1.4.0, tar 7.5.23 and yaml 2.9.1. Other direct dependencies resolved to @inquirer/core 12.1.0, @inquirer/prompts 8.8.0, brace-expansion 5.0.13, chalk 6.0.1, commander 14.0.3, diff 9.0.0, ora 9.4.1, picomatch 4.0.7, tinyglobby 0.2.17, yaml 2.9.1 and zod 4.6.7. Both newer manifests require Node >=22.20.0; host Node met that requirement.

Every child used a process-local PATH with an `openspec` Node entry shim importing the exact selected package. Private home, APPDATA, LOCALAPPDATA, XDG config/data/cache/state, npm cache, Git config and temp roots prevented access to operator state. Registry/config paths were checked inside the private root before confirmation. No network fetch, global install/config change or real provider action occurred.

## Reproduction commands

Build the reviewed checkout first when reproducing. Select one exact local package per child process, verify its version, and use fresh private roots for every release. The following commands are the actual CLI interfaces exercised; `<runner>` is the absolute checkout `bin/openspec-runner.js`, and `<package>` is the selected local OpenSpec package. Run them inside the isolated child environment described above, not against the operator's normal registry.

```powershell
node <package>/bin/openspec.js --version
node <runner> store-connections --json
node <runner> store-connections --file operation.json --dry-run --json
node <runner> store-connections --file operation.json --confirm <preview-token> --json
node test/live/openspec-store-smoke.mjs
```

For Windows discovery, place an extensionless `openspec` file containing `#!/usr/bin/env node` followed by `import "file:///C:/absolute/package/bin/openspec.js";` in the private PATH directory. The runner resolves that shim to Node. Use the exact selected release's package path. The tracked smoke driver creates its own isolated config/data/cache/home/registry roots; the caller's private TEMP keeps its disposable files in a selected evidence directory.

Store `operation.json` inputs, in order, were:

```json
{"kind":"setup","id":"runner-acceptance","path":"C:/private-run/store","initGit":false}
{"kind":"default-store","id":"runner-acceptance"}
{"kind":"default-store","id":null}
{"kind":"unregister","id":"runner-acceptance"}
{"kind":"register","id":"runner-acceptance","path":"C:/private-run/store","createMetadata":false}
{"kind":"unregister","id":"runner-acceptance"}
```

Each input was previewed, then its confirmation token was tested after appending a harmless space to the observed config file (or creating `{}` if absent). Confirmation exited 1 with a stale-preview error. Exact original bytes/existence were restored; the renewed preview token matched, and confirmation exited 0 with `applied: true`. Final registry count was zero, defaultStore was unset, and unregister retained the Store files. The receipts retain these outcomes for every operation.

The eight smoke scenarios per release were project-scope Copilot skill installation; explicit registered Store context; missing planning root without local creation; project Store pointer; stale Store selector without fallback; strict validation; disposable Store archive plus strict archived validation; and archive collision preserving canonical spec bytes. All three smoke processes exited 0 with exactly eight PASS checks each.

## Lifecycle guards and decoder evidence

Each committed disposable project had a `demo` change with proposal/design/spec/tasks artifacts, `execution.yaml` version 2 assigning task 1.1, and `runner.yaml` version 2 using a fixed `fixture-model`, Git worktrees and manual terminals. Fake Codex discovery was present and refused provider actions; no calls reached it in the final fixtures.

```powershell
node <runner> launch demo --tasks 1.1 --dry-run --json
node <package>/bin/openspec.js instructions apply --change demo --json
```

For 2.1.1, `openspec/config.yaml` contained `schema: spec-driven` and `preset: team`; launch exited 1 with the configured-preset unsupported diagnostic. For 2.3.0/2.4.0, the valid YAML below follows the exact local upstream lifecycle action/trigger contracts:

```yaml
schema: spec-driven
lifecycle:
  actions:
    check:
      instructions: Never execute this fixture action.
  triggers:
    - on: change.apply.before
      action: check
      mode: suggest
    - on: change.apply.before
      action: check
      mode: suggest
```

Both launch commands exited 1 at the earlier unsupported-lifecycle declaration guard. Worktree listings stayed unchanged, no `.git/openspec-runner` state directory appeared, and no provider calls occurred. This establishes launch safety; it does not claim launch reached the instruction decoder.

Separately, native `instructions apply` on both newer versions exited 0 with `state: ready` and `lifecycleError.issues` containing `lifecycle.triggers[1] duplicates an earlier trigger for action 'check' on 'change.apply.before'.` Passing each exact native JSON object to the compiled exported `decodeInstructions` threw that diagnostic. This proves decoder rejection despite successful upstream exit/readiness. It can be reproduced by importing `decodeInstructions` from `dist/openspec-instructions.js` and supplying the parsed native stdout.

## Exploratory failures retained separately

Four initial 2.1.1 Store driver attempts failed during preparation; only the subsequently completed six-operation PASS run is counted. Initial lifecycle fixtures used a session model and stopped at fake-provider version discovery, or asserted the wrong diagnostic. A duplicate action-map-key fixture made native 2.3.0/2.4.0 return ready plus `Duplicate action id 'check' in lifecycle.actions.`, because upstream deliberately parses with `uniqueKeys: false`; runner launch rejected it earlier at YAML uniqueness parsing. That exploratory case is distinct from the final valid-YAML duplicate-trigger decoder proof. An intermediate one-trigger fixture did not reproduce lifecycleError and was superseded. None of these exploratory failures is counted as an acceptance pass.

## Execution rulings and deferred minor finding

The following ledger entries preserve the implementation decisions, costs and deferred finding verbatim.

```text
Ruling: Use PowerShell to generate briefs, review packages and ledger — bundled bash resolves as WSL and cannot access Windows skill paths — equivalent artifacts retain all requirements.
Ruling: Use isolated worktree at declared desktop location — authorized implementation requires isolation and preserves unrelated staged IDE files in original checkout.
Ruling: Baseline suite runs in unchanged original checkout, log in plan scratch — avoids compiled-output races while implementation builds in worktree. Initial worktree baseline was interrupted before implementation builds.
Task 2: minor (deferred): host-dependent Git line-ending warnings in final passing fixture output; isolate fixture Git configuration.
Ruling: Resume interrupted unchanged-code baseline from store-only-multi-repo onward in baseline-tail.log — usage-limit interruption killed original run; prior log preserves earlier named failures, tail covers interrupted/unstarted files. Final full pnpm test remains required; aggregate baseline counts cannot be claimed.
Ruling: Extend Task 3 to planning-source scratch teardown and regression — external OpenSpec reads can create nested planning data before rmSync; cost is retained temporary trees and a preservation diagnostic potentially replacing the upstream error.
```


