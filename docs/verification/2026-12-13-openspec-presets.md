# Preset selection and instruction snapshots — Linux verification

Host: Linux, Node v24.16.0, pnpm 11.7.0, installed OpenSpec 2.4.0.
Date: 2026-12-13. Implementation starts at `5327bd0`.

## Native CLI inspection

Executed `node bin/openspec-runner.js presets inspect demo --json` from disposable
Git projects for folder, explicit-schema and absent-preset configurations. Executed
the same command with `--preset-map FILE` for pinned Git. All four exited 0.
The selected folder/Git preset was `backend`, schema `spec-driven`, task path
`openspec/changes/demo/tasks.md`. Folder provenance used `collection:0`; Git
provenance included the exact credential-free repository identity and full commit.
The explicit-schema selection omitted `preset`; the absent-preset legacy selection
also omitted `instructionDigest`.

The fixtures copied the schema tree discovered through public `openspec schema
which spec-driven --json`. Ordered preset/project context, artifact rules and apply
guidance agreed with native instruction responses. Git was served by an isolated
local SSH fixture calling `git-upload-pack` against a temporary repository. No
external server was contacted. Configuration, home, data and cache directories were
isolated; the operator's global binary/configuration was not replaced.

## Automated behavior

Regression fixtures cover selection opt-out, duplicate/missing links and stale
roots; inherited schema edits without injecting a default; digest changes,
relocation and checkbox stability; exact pinned Git blobs and identity mismatch;
symlink and disabled-tracking rejection; stale approval without worktree allocation;
instruction-only reconciliation preserving satisfied tasks and Git HEAD; renewal
staling unfinished attempts; and second-clone Store import with protected guidance
and zero worker OpenSpec calls.

Baseline `pnpm test`: 1,202 tests, 1,174 passed, 28 skipped, 0 failed.
Focused checks and final full-suite evidence are recorded below when complete.

## Scope and rollout

Windows/macOS native preset behavior and native preset inspection with OpenSpec
2.1.1/2.3.0 were not verified here. Older-CLI rejection and portable record behavior
are covered with controlled executors. Lifecycle actions remain blocked. This is
not a claim that the entire upstream compatibility matrix passed.

Upgrade all participating runners before opting into new active snapshot fields.
Preserve old records, operation journals and branches; renew approvals when changing
effective inputs or reverting configuration.
