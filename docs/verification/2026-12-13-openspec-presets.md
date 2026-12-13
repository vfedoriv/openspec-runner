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
Final `pnpm test` at production tip `af19c80`: 1,239 tests, 1,211 passed,
28 skipped, 0 failed (198.8 seconds), exit 0. This includes the final validation-JSON
redaction and captured-action rollout guard. `pnpm pack --dry-run` and
`git diff --check` also passed. Source fixtures verify renamed template paths,
changed schema defaults and both Git inventory/aggregate-byte limits.

An intermediate concurrent run exposed `terminal closure failure and edits during closure preserve the worktree` returning `confirmation-required`; it passed in isolation and the subsequent full production suite. Introduced archive recovery regressions and the captured-action RED case were corrected before final validation.

The fresh whole-branch review found shared consent, stale review/repair, contained
source transfer/protection, portable scope, resume/archive/pre-spawn, diagnostics,
response validation, source bounds, JSON disclosure (including validation readiness), legacy YAML and operation-cache
gaps. One regression-driven fix pass addressed every Critical/Important finding.
The shared-preset fixture now covers approval, assignment, execution, acceptance and
tuple review, and asserts that OpenSpec resolution precedes publication locks.
Restoring the old lifetime cache makes the upstream-only drift test fail.

Implementation rulings: tasks 1–2 were grouped so inspection and source verification
share one reader; tasks 3–4 were grouped to keep local/imported record contracts in
agreement. Both choices enlarge their review units. Selected committed collection
files join the offline Git inventory, enabling transfer and worker/repair protection;
legacy and external-only fingerprints retain their behavior. A contained source edit
therefore requires renewed approval.

Deferred minor findings: optional batch-level digest metadata (attempt and launch
identities already bind the authoritative digest); more specific inherited-schema
settings catalog/provenance and dashboard wording; an unused test binding. Strict
execution resolution still verifies the selected source before authorizing work.

## Scope and rollout

Windows/macOS native preset behavior and native preset inspection with OpenSpec
2.1.1/2.3.0 were not verified here. Older-CLI rejection and portable record behavior
are covered with controlled executors. Captured lifecycle actions remain readable as evidence but are blocked at delegated execution, resume, pre-spawn and prompt boundaries. This is
not a claim that the entire upstream compatibility matrix passed.

Upgrade all participating runners before opting into new active snapshot fields.
Preserve old records, operation journals and branches; renew approvals when changing
effective inputs or reverting configuration.
