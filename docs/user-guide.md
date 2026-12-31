# User guide

Completed work receives automatic [delivery summaries](delivery-summary-guide.md); presentations are available on request.

This guide covers the current openspec-runner CLI. It takes you from installation
through planning, isolated implementation, integration, review, recovery, and
delivery. The [team workflow guide](team-workflow.md) covers implemented shared Stores and teammates on different machines.

## Contents

- [Choose a workflow](#choose-a-workflow)
- [Install and initialize](#install-and-initialize)
- [Understand the files and roles](#understand-the-files-and-roles)
- [Configure execution](#configure-execution)
- [Run a managed feature](#run-a-managed-feature)
- [Run unmanaged batches](#run-unmanaged-batches)
- [Task execution and integration](#task-execution-and-integration)
- [Read status and results](#read-status-and-results)
- [Resume, recover, and change a plan](#resume-recover-and-change-a-plan)
- [Clean up and deliver](#clean-up-and-deliver)
- [Troubleshooting](#troubleshooting)

## Choose a workflow

OpenSpec describes the intended behavior and implementation plan. The runner
executes its numbered tasks and records enough state to resume and review the
work. Your coordinating agent uses the installed skills to operate the CLI.

| Workflow | Choose it when | Approvals | Result |
|---|---|---|---|
| Managed feature | You want implementation, whole-feature review, bounded repairs, and archival tracked together | Approve the committed plan and role settings, then the exact final result and archive scope | Reviewed, archived integration branch |
| Unmanaged batches | You want to select and approve batches and integrations individually | Approve each launch and integration; archive manually | Retained integration branch with completed tasks |
| Shared Store feature | Several repositories and owners implement a Store contract | Shared snapshot approval, component acceptance, and final merged-result approval | Completion after every required component PR merges |

Managed plan approval authorizes routine execution within that approved scope.
A revised plan or execution setting requires review of a new snapshot. A preview
token identifies the snapshot you approved; it does not establish consent.

### Managed feature SDLC

```mermaid
flowchart TD
    E[Explore and prepare OpenSpec artifacts] --> P[Prepare task assignments and role settings]
    P --> A[Review, approve, and commit the plan]
    A --> R[Record exact plan approval]
    R --> I[Run and integrate ready task batches]
    I --> M{All tasks integrated?}
    M -->|No| I
    M -->|Yes| V[Fresh whole-feature review]
    V --> F{Blocking findings?}
    F -->|Yes, rounds remain| X[Isolated repair and integration]
    X --> V
    F -->|Yes, limit reached| U[User direction or revised settings]
    U --> P
    F -->|No| Q[Preview final result and archive scope]
    Q --> C[User approves exact final snapshot]
    C --> Z[Archive, synchronize specs, verify, and commit]
    Z --> B[Feature completed on retained integration branch]
    B --> D[Deliver branch through normal Git review]
```

The last delivery step is explicit. The current managed feature completion
records archival on the integration branch; it does not merge that branch into
your main branch. Shared Store features complete only after all declared merges and final merged-tuple review/approval; archival is independent.

## Shared and delegated workflows

For several repositories or independent owner machines, follow the
[complete team walkthrough](team-workflow.md#complete-team-walkthrough). The shared
coordinator runs `coordination status FEATURE --store CHECKOUT --map FILE --json`;
`--store` selects an explicit local checkout and the manifest `storeId` selects
OpenSpec context. The local machine map routes repository identities to explicit
implementation roots. It never becomes portable Store state.

An owner runs `component inspect/import/status/export` under an immutable assignment.
Use the installed `openspec-runner-component` skill; `openspec-runner --help` prints
the installed package guide/builder paths. The assignment fixes task/role settings,
checks, base and pinned Store revision; a newer mutable Store checkout does not
replace it. Existing local task integration and `feature review/fix` work within that
scope. Owners export a reviewed receipt, then explicitly publish the result branch
and receipt through Git. Imported components do not perform local final approval
or archival.

The coordinator separately imports and accepts submitted results, reviews the exact
combined tuple, records each attested PR merge on its declared branch, and obtains
final review/user consent for the merged tuple. Shared completion can have archive
`pending`; prepared post-merge archive branches must reach every approved canonical
branch before archive status becomes `archived`. Store archival supports repository-root and nested
`openspec/changes/CHANGE` selected from the exact approved contract. Idle component
bindings can be explicitly retired with retained evidence before replacement import. See [team recovery](team-workflow.md#changes-failures-and-recovery)
for revocation, exact retry identities, rejected Git publication and inspected archive
recovery. All linked previews are pure and report resolved roots, state, blockers and
next actions.

## Install and initialize

You need Linux, macOS, WSL, or native Windows x64 on local NTFS, Node.js 22.13 or newer, Git, an initialized
OpenSpec project, and an installed, authenticated Codex, Claude Code, Copilot CLI,
or VS Code Copilot harness. See the [Copilot setup and launch limits](COPILOT_SUPPORT_VERIFICATION.md).
Worktrunk, Herdr, and Orca are optional. See the [requirements](../README.md#requirements)
for supported environments and integrations.

From your openspec-runner checkout, build and expose the local CLI:

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm add --global .
openspec-runner --help
```

Then, inside the target project's Git repository:

```sh
openspec-runner init --agent all
```

Use `--agent codex`, `--agent claude`, `--agent copilot`, or
`--agent copilot-vscode` to install only that harness's skills. New Copilot
configurations also require `--default-model` with an explicit supported model.
If you prefer a local project dependency, follow the
[installation alternatives](../README.md#install-into-a-target-project).

`init` creates the runner configuration when absent and installs runner-owned
skills. Read the configuration before committing it. OpenSpec initialization and
the harness's authentication remain separate setup steps.

## Understand the files and roles

| Location | Purpose |
|---|---|
| `openspec/changes/<change>/` | OpenSpec proposal, design, specifications, and task plan |
| `tasks.md` | Numbered canonical task checkboxes |
| `execution.yaml` | Dependencies, parallel permission, and task model settings |
| `openspec/runner.yaml` | Harnesses, concurrency, setup, checks, and adapters |
| Git common directory, under `openspec-runner/` | Runtime attempts, reports, locks, and managed lifecycle records |
| Runner-owned integration worktree | Sequentially integrated results and canonical checkbox updates |
| Runner-owned task/review/repair worktrees | Isolated implementation and verification resources |

The planning artifacts may begin uncommitted. Commit the complete reviewed plan
before launching work. Runtime state is maintained by the runner outside the
versioned planning artifacts.

| Skill | Use it for |
|---|---|
| `openspec-runner-plan` | Exploring the problem and preparing artifacts, assignments, and approval settings |
| `openspec-runner-coordinate` | Selecting ready work and resuming implementation, integration, review, and repairs |
| `openspec-runner-component` | Importing a shared component assignment and exporting its handoff |
| `openspec-runner-summarize` | Enriching saved delivery summaries |
| `openspec-runner-present` | Preparing a requested presentation from delivery evidence |
| `openspec-runner-implement` | One runner-assigned task worker |
| `openspec-runner-review` | A fresh whole-feature reviewer |
| `openspec-runner-repair` | An isolated attempt to address blocking findings |

In Codex, invoke a skill with `Use $openspec-runner-plan ...`. In Claude Code,
use `/openspec-runner-plan ...`. Worker skills receive their scope and identity
through runner-generated prompts.

## Configure execution

The default project configuration is suitable for Codex batches:

```yaml
version: 2
defaultAgent: codex
agents:
  codex:
    defaultModel: session
maxParallel: 4
worktrees: auto
terminal: auto
cleanup: automatic
setup: []
verifyIntegration: []
```

Set `setup` to idempotent argument-array commands required in new worktrees.
Set `verifyIntegration` to checks that validate the merged result. For example,
a project using pnpm could configure its own install and test scripts there.
Checks must leave the integration checkout in a state the runner can verify.

Put task assignments beside `tasks.md`:

```yaml
version: 2
agent: codex
tasks:
  "1.1":
    parallel: true
  "1.2":
    parallel: true
  "2.1":
    dependsOn: ["1.1", "1.2"]
    parallel: false
```

Every checkbox requires a unique numbered identifier such as `1.1` and a
description. Assignments must cover the plan. Dependencies must exist and form
an acyclic graph. Tasks default to exclusive execution; overlapping tasks must
each permit parallel execution. Reserved attempts consume concurrency slots.

Version 2 supports registered harness configuration and change-level harness
selection. Use the [configuration reference](../README.md#configuration) for
Claude settings, model discovery, approval inputs, adapter selection, and
version compatibility. Managed role settings use explicit discovered models;
they do not adopt new session defaults when another coordinator resumes.

## Run a managed feature

The example change is `user-auth`. Run commands inside the target project unless
the runner returns a specific worker or integration path.

### 1. Register and plan

```sh
openspec-runner feature start user-auth --json
```

This can happen before the OpenSpec artifacts exist. To enroll an idle change
that already has runner task state, use `feature adopt` instead of `feature start`.

Ask the planning skill to prepare the managed feature. For example, in Codex:

```text
Use $openspec-runner-plan for user-auth as a managed feature. Prepare the OpenSpec
artifacts, task dependencies, safe parallel groups, and explicit implementation,
review, and repair settings. Save the role settings to /tmp/user-auth-settings.json.
Present the complete plan for approval before implementation.
```

Review scope, acceptance criteria, dependencies, checks, harness/model settings,
and the repair limit. Commit the approved artifacts before recording approval.
The default limit is two repair attempts.

### 2. Record the approved snapshot

```sh
openspec-runner feature approve user-auth --file /tmp/user-auth-settings.json --dry-run --json
```

Read the resolved snapshot and confirm it matches the package you approved.
Replace `PLAN_TOKEN` below with that preview's token after giving consent:

```sh
openspec-runner feature approve user-auth --file /tmp/user-auth-settings.json --confirm PLAN_TOKEN --json
```

### 3. Execute ready batches

```sh
openspec-runner feature status user-auth --json
openspec-runner launch user-auth --tasks 1.1,1.2 --dry-run --json
openspec-runner launch user-auth --tasks 1.1,1.2
```

Select only ready tasks. The example pair is valid when both are ready, both
permit parallel execution, and capacity is available. Managed launches use the
approved settings. In manual terminal mode, run each returned supervised worker
command once in its own terminal.

After the workers report and exit successfully:

```sh
openspec-runner integrate user-auth --tasks 1.1,1.2
```

Inspect status and continue with newly ready tasks. The coordinating skill can
perform this loop within the approved scope; the CLI does not run an unattended
scheduler.

### 4. Review and repair

```sh
openspec-runner feature review user-auth --dry-run --json
openspec-runner feature review user-auth --json
openspec-runner feature status user-auth --json
```

Correctness, security, spec, and verification findings block final approval.
Advisory findings remain visible. If there are blockers and repair rounds remain:

```sh
openspec-runner feature fix user-auth --dry-run --json
openspec-runner feature fix user-auth --json
```

Wait for the repair's report and successful supervised exit. Replace `REPAIR_ID`
with the returned attempt ID:

```sh
openspec-runner feature integrate user-auth --attempt REPAIR_ID --json
openspec-runner feature review user-auth --json
```

A repair makes the previous review stale. The new review determines whether the
blocking findings were resolved. Reaching the repair limit requires user
direction or reviewed settings with a larger limit.

### 5. Approve and archive

```sh
openspec-runner feature approve user-auth --final --dry-run --json
openspec-runner feature archive user-auth --dry-run --json
```

Review the exact integration commit, latest review, checks, advisory findings,
and archive scope. After approval, replace `FINAL_TOKEN` with the final preview's
token and run:

```sh
openspec-runner feature approve user-auth --final --confirm FINAL_TOKEN --json
openspec-runner feature archive user-auth --json
```

Archival synchronizes OpenSpec specs, commits the archive, and runs final checks.
The completed feature remains on its integration branch, ready for explicit
delivery through your normal Git review process.

## Run unmanaged batches

Use the planning skill to prepare and commit the OpenSpec artifacts and
`execution.yaml`. For each batch:

```sh
openspec-runner status user-auth --json
openspec-runner launch user-auth --tasks 1.1,1.2 --dry-run --json
```

Approve the preview, launch that exact batch, and inspect its reports and exits.
Approve integration separately:

```sh
openspec-runner launch user-auth --tasks 1.1,1.2
openspec-runner integrate user-auth --tasks 1.1,1.2
```

Repeat with newly ready tasks. Select the harness and any session model defaults
in the preview before approving a launch. Deliver the completed integration
branch and archive through your normal OpenSpec workflow.

## Task execution and integration

```mermaid
flowchart LR
    P[Committed task plan] --> R{Dependencies integrated?}
    R -->|No| W[Wait for dependencies]
    W --> R
    R -->|Yes| L[Preview and launch selected task]
    L --> T[Isolated worker verifies and commits]
    T --> S[Structured report and observed worker exit]
    S --> I[Coordinator selects result for integration]
    I --> C{Merge and integration checks pass?}
    C -->|No| X[Inspect pending transaction]
    X -->|Resolve and continue| I
    X -->|Abort| S
    C -->|Yes| D[Update checkbox and commit]
    D --> N[Unlock dependent tasks]
```

A worker's completed report does not satisfy dependencies. Only successful
integration updates the canonical checkbox. A failed merge or check leaves a
recoverable transaction and keeps dependent tasks blocked.

## Read status and results

For a managed feature, start with `feature status <change> --json`; it works
before artifacts exist and after archival. For unmanaged execution, use
`status <change> --json`. Look for the current phase, blocker, next action,
task readiness, attempts, integration path, review findings, and cleanup results.

Before integration, inspect the task identity, actual session, outcome, full
commit SHA, clean worktree, verification evidence, and observed supervised exit.
When a task reports `blocked` or `failed`, use its concrete reason to decide
whether to retry, revise the plan, or supply missing input.

Cleanup results are separate from integration success. A resource cleanup failure
can leave a successful task integrated and its worktree retained for inspection.

## Resume, recover, and change a plan

| Situation | Action |
|---|---|
| New coordinating session | Inspect status and resume from the recorded next action. Managed settings remain frozen. |
| Task preparation interrupted before a session starts | Use `recover <change> <task>` after inspecting the attempt. |
| Worker failed or was blocked | Inspect its report, then explicitly use `retry <change> <task>` when appropriate. |
| Task merge conflicted or checks failed | Inspect the returned integration path, resolve and stage the needed changes, then use `integrate <change> --continue`. |
| Abandon the current pending task merge | Use `integrate <change> --abort`; earlier integrations and task branches remain. |
| Repair integration interrupted | Use `feature integrate <change> --continue` or `--abort` after inspection. |
| Feature supervisor disappeared | Use `feature recover <change> --attempt ID` to record the interruption without blindly redispatching it. |
| Planning artifacts changed | Commit the revised plan, stop/report active workers, reconcile it, and obtain a new managed plan approval. |
| Archive command interrupted | Inspect its durable receipt and filesystem result, then resume with `feature archive <change>`. |

Read the [recovery reference](../README.md#recovery-and-plan-changes) for cases
involving partial archive edits, uncertain process ownership, and interrupted
commits. The repository lock records its owner; lock removal requires confirming
that owner is gone. Preserve runtime history while recovering.

### Explain planning drift

Run `openspec-runner plan diff demo --json` while work is active or before
reconciling. The command reads the recorded plan and current files without
changing approvals, task history or Git. When status detects drift, look for
`planDiff.count` and `planDiff.argv`. The dashboard shows the count and command
in Attention and feature details. An unavailable count means evidence is
missing or invalid.

An edited model assignment in a managed change produced this result.

```json
{
  "baseline": "verified",
  "external": "unknown",
  "entries": [
    { "kind": "changed", "path": "openspec/changes/demo/execution.yaml", "task": "1.1", "fields": ["assignment"] }
  ],
  "affected": ["1.1"],
  "warnings": [],
  "next": "renew-approval",
  "fingerprint": "02edd5fdf4d3a2baeb821f1d71ec0de3482a8c5f86f1ab5fa9b87fd6c8efbdcf"
}
```

Checkbox progress is ignored. The impact estimate includes dependents in both
plans. Shared inputs such as rules and model policy can affect every task.
Review warnings about removed satisfied tasks before reconciling. The estimate
does not revoke completed work or change execution gates.

- For a local preset, run `openspec-runner plan diff demo --refresh --json` to
  check effective instructions. This can invoke OpenSpec, use credentials and
  populate upstream caches. Passive reads leave external freshness unknown.
  Folder presets pin the exact bytes of the preset and schema files. If Git
  converts LF to CRLF in a new worktree, approval can fail before execution.
  For a committed collection of text files, a rule such as
  `collection/** text eol=lf` in `.gitattributes` keeps checkouts consistent.
  Verify that your working files also use LF before approving.
- For a Store assignment, append `--store CHECKOUT --feature ID --component ID --assignment ID`.
  The runner compares the imported snapshot with the committed coordination
  branch. Workers never resolve mutable presets. For Store drift, request
  renewed coordinator approval and a replacement assignment.
- For unmanaged drift, commit and reconcile the changes. For managed drift,
  reconcile committed file edits and renew approval.

A completed comparison exits 0 even when differences exist. Missing or
unverifiable history and invalid current inputs exit nonzero with JSON
diagnostics. Check `baseline`, `warnings` and `errors` before interpreting an
empty list. New local approvals and execution baselines retain a digest of a
protected inventory in the runner runtime. Older records require a matching
historical Git fingerprint. Preserve those records and runtime files.
For legacy `openspec/config.yml`, rule changes are advisory only. Rename it
to `config.yaml` and commit the file before reconciling to include those rules
in the Git fingerprint.

## Clean up and deliver

Automatic cleanup removes eligible runner-owned task resources after successful
integration. Inspect retained candidates with:

```sh
openspec-runner cleanup user-auth --all --dry-run --json
```

Dirty, locked, or otherwise reviewable resources require approval bound to the
current inspection. Use the returned attempt ID and token with the
[cleanup command](../README.md#worktree-and-terminal-cleanup). Review and repair
worktrees are retained for inspection.

Use the integration branch and full commit returned in status as the delivery
source. Your invoking checkout may still be on its original branch. Publish and
review the intended integration branch through your team's Git workflow.

## Troubleshooting

| Symptom | First check |
|---|---|
| Plan cannot launch | Confirm OpenSpec readiness, committed artifacts, task numbering, and assignment coverage. |
| Dependency still blocked | Check that the prerequisite was integrated, rather than only reported completed. |
| No worker terminal opened | Check the selected terminal adapter; manual mode returns commands to run yourself. |
| Capacity already consumed | Inspect reserved attempts before issuing another launch. |
| Model resolution failed | Use `models --agent HARNESS --json` and review the configured/approved settings. |
| Integration rejected a result | Inspect session/worktree identity, full commit, clean state, planning drift, and exit evidence. |
| Final approval unavailable | Check all tasks, the latest fresh review, blocking findings, and required checks. |
| Worktree remains after integration | Inspect the independent cleanup outcome and any confirmation requirement. |

For detailed diagnostics and all supported flags, use the
[troubleshooting guide](../README.md#troubleshooting) and
[current CLI reference](../README.md#cli-reference).

Copilot CLI (`copilot`) and VS Code Copilot (`copilot-vscode`) can execute runner-managed workers. See the [Copilot setup and verification guide](COPILOT_SUPPORT_VERIFICATION.md) for model selection, native hooks, completion evidence, and recovery.

## Model policy and planning

Use the dedicated Planning & Models page for access, catalogs, profiles, task
mappings, guidance and task/role tuples before separate approval. The
[model policy guide](model-policy-guide.md) documents CLI scopes, capability
limits, checked examples and current-v2 regeneration/reapproval requirements.
Existing attempts/imports retain approved pins after policy edits.

### Inspect OpenSpec health

Run `openspec-runner doctor --openspec --change demo --update-preview --json` for a planning-only report. Omit `--update-preview` to skip the upstream dry run. Explicit reads may populate caches or need credentials. The command never installs skills, starts agents or applies an update. Errors set exit code 1 while retaining the other rows.

Example row from OpenSpec 2.4.0 (excerpt)

```json
{"id":"update","status":"ok","summary":"0 changes, 0 failures, prompts: true"}
```

Missing `asks` means unknown. A false value can accompany failures. Use `--store PATH` and optionally `--component ID` to select a planning project. Add `--feature ID --assignment ID` for imported component evidence from the implementation checkout. Use `--preset-map FILE` for pinned Git collections. Check the reported root and run the suggested plan diff or lifecycle history command before making decisions.

### Inspect scenario changes

The JSON output of `feature approve CHANGE --file SETTINGS --dry-run --json`
and `plan diff CHANGE --json` includes `scenarioReview`. The comparison uses
the canonical specification at the reported planning revision. Plan diff
uses the current local draft or the committed Store candidate. This is
independent of the comparison against previous approval history.

An `omitted` finding means a modified requirement no longer includes an
existing scenario by name. Check for an intentional rename or restore the
missing behavior. A `changed` finding indicates different body text.
Missing or ambiguous canonical inputs produce gaps. These diagnostics
leave existing validation and approval rules intact.

See [scenario verification](delivery-summary-guide.md#scenario-verification)
for optional test mappings and named check results.
