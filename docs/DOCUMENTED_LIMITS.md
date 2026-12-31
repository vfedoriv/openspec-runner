# Documented limits

This document explains current execution and Store-linked coordination limits.
The Store-linked baseline was introduced in commit `3a86abb`; the limits below
were initially checked against source at `9b4865e` on 2026-11-03. Execution
acceptance and Windows recovery notes were updated on 2026-11-04 against
`6e52e98` plus the subsequent recovery correction. Startup notes were then
updated against `0c8fc7f` plus the registration-gated stdin correction.
Shared recovery notes reflect `a826c6b` plus the retirement and nested-archive
changes recorded in [shared recovery verification](SHARED_RECOVERY_VERIFICATION.md).
See the [maintenance priorities](maintenance-priorities.md) for recommended next work.

## Delivery evidence

[Delivery reports](delivery-summary-guide.md#inspect-delivery-evidence) expose
recorded outcomes. Missing historical policy, check receipts or explicit task
links remain gaps. A successful worker exit alone cannot establish which checks
ran. Reports omit command arguments, action prompts and free-form verification
text. Store records can establish a merged tuple without retaining local logs.

## Advisory planning conflicts

[Conflict scans](team-workflow.md#review-overlapping-changes) only compare explicit evidence. They cannot establish mergeability or detect semantic contradictions in differently worded requirements. Scans stop at 200 changes, 1 MiB per file or 32 MiB overall. Store reads include approval and freshness evidence in this budget. Legacy plans whose committed fingerprints cannot be reconstructed appear as gaps. Check coverage and rerun after changes to the plans, machine map or checkouts.

## Runner hooks — 2026-12-17

[Runner hooks](team-workflow-reference.md#optional-runner-hooks) require a
configured trigger and a verified instruction snapshot. Older approvals
do not acquire actions retroactively. Only a recorded final component merge
for a dependency-complete shared tuple supplies delivery evidence. Local
archive and branch publication remain separate operator responsibilities.

## Lifecycle receipts — 2026-12-16

The [receipt commands](team-workflow-reference.md#lifecycle-decisions-and-recovery)
operate on queues reserved by a coordinator. They do not run actions.
Handoff requires both synchronized checkouts to be accessible together.
A lost report requires inspection and explicit recovery. The runner cannot
guarantee exactly-once delivery to a tracker.

## Planning drift — 2026-12-13

[Plan diff](user-guide.md#explain-planning-drift) reports advisory impact.
Passive reads cannot establish external freshness. A mismatched historical
fingerprint or corrupt inventory leaves a visible evidence gap. Store comparisons
use committed inputs and exclude uncommitted edits in the Store checkout.

## Dedicated Store checkouts — 2026-12-16

[Binding changes](store-only-workflow.md#dedicated-planning-checkouts) require
OpenSpec 2.4.0 with both JSON commands, an explicit Git planning project and
canonical absolute paths. The project must already request a dedicated Store.
Matching metadata alone cannot prove that two clones belong to the same repository.
Check the configured repository IDs, shared Git directory or origin. Direct clones
of the registered checkout are supported. The runner uses local tracking refs for
ahead counts. It does not contact remotes or transfer a running assignment.
Other tools can change the binding outside the runner lock. Inspect partial
effects before retrying. The two-project bind and unbind exercise passed on
[Linux](verification/2026-12-16-dedicated-store-checkouts.md) and
[Windows](verification/2026-12-19-windows-roadmap.md) with OpenSpec 2.4.0.

## Nested planning preservation — 2026-12-12

Worktree cleanup inspects the filesystem independently of Git status and current
OpenSpec bindings, both during preview and immediately before removal. Ignored
or unbound Store checkouts still contain user work. Nested `.git` directories or
files, nonempty `openspec/.local` directories, redirected entries, special files,
and unreadable entries block automatic and forced removal. The registered
worktree's own root `.git` file is expected. Empty `.local` directories are allowed.
The sole exception for nonempty `.local` is a regular `.gitignore` containing
only the OpenSpec 2.4 generated asterisk and newline after unbind.
The same check protects temporary committed Store validation trees after external
OpenSpec inspection. A blocked temporary tree remains at the diagnostic path.

This is intentionally conservative: a redirected entry or ambiguous local file
can require manual preservation even when it is harmless. Inspect the reported
path, preserve independent repositories (including detached or unpushed commits),
and move local planning outside the tree before retrying cleanup. Removing a
binding or supplying force does not override this check. Do not delete metadata
just to pass the check. The pre-removal scan reduces preview drift; it cannot
provide an atomic filesystem snapshot against concurrent writers, so stop writers
before manual recovery or removal.

The disposable Store smoke driver (eight common scenarios and one 2.4-only check) records the CLI version on each
result and records Node, host platform and isolated configuration, data, cache,
registry override and home paths. Run it separately with each installed CLI on
each target platform; passing simulated tests alone does not establish upstream
or cross-platform acceptance. Its disposable fixture is retained for inspection.

## Copilot remediation boundaries — 2026-11-22

Current Linux CLI catalog and prepared late-stop recovery evidence is in the
[dated remediation record](verification/2026-11-22-copilot-remediation.md).
The optional SDK2.0.1 uses explicit spawned installed CLI1.0.114/protocol4;
there is no implicit runtime or remote fallback. Its current account catalog is
`auto` / `Auto` with effort unsupported. The user label Copilot Fusion does not
prove a concrete routed model. Saved opaque selectors are retained without
silently replacing rejected choices or inventing account entitlement.

Prepared Linux stop is available programmatically through the public Runner and
Feature APIs, with no new CLI command. It requires the existing optional Python3
stdlib pidfd APIs, coherent Linux PID/procfs namespace and strict kernel-bound
handles. Missing/unsupported helper, unreadable observations, uncertain identity,
reuse or incomplete proof fail closed for explicit stop. Ordinary worker startup
and discovery do not require this helper. Old unprepared records remain blocked.
A valid proof acknowledges failed/null exits and allows only an explicit fresh
retry; it never creates successful completion for the stopped old attempt.
Bounded census evidence does not promise arbitrary previously unobserved daemon
containment. Abrupt supervisor loss without report/root stop/proof remains blocked.

Paid non-auto and explicit effort acceptance are DEFERRED for the current Free
account. A separate entitled-account capability decision must verify advertised
selector/effort, actual startup invocation and independently observed setting
before effort can be enabled. Historical omitted-effort records keep their
meaning; CLI help alone does not authorize adding effort fields.

Store-linked Copilot CLI and VS Code Copilot are accepted by coordination
contracts as of `6d42102`. Windows simulated implementation/review/repair and
integration pass with Store-scoped hooks and runtime. This does not establish
native host access, recovery, receipts or cross-version compatibility. See the
[Store implementation record](verification/2026-11-22-copilot-store.md) and
subsequent Windows live verification results before treating a particular host
as verified. An SDK upgrade alone does not expand shared authority.

The optional VS Code discovery bridge remains DEFERRED. It requires exact
profile/extension-host identity, consent granted and denied, requested versus
observed selector, existing-chat ownership and completion receipts. CLI passes
supply no editor proof. Current authenticated editor and native Windows live
checks remain BLOCKED on this Linux host.

## Terms

| Term | Meaning |
|---|---|
| Store | The Git repository that contains the shared plan and coordination records. |
| Component | One part of a shared feature, such as API or Web. |
| Assignment | The approved work for one component and one owner. |
| Binding | The local record that connects a change to its imported assignment. |
| Independent clone | A Git clone with its own Git common directory and runner state. |
| Worktree | A checkout that shares a Git common directory with another checkout. |
| Approval | User consent for an exact plan, context, settings, and checks. |
| Tuple | The exact set of component commits used for shared verification. |
| Canonical branch | The approved branch that receives the final archive result. |
| PR | A pull request in a Git hosting service. |

## 1. Store archive location

**Type: Exact approved scope; nested roots supported.**

Store archival supports both `openspec/changes/<shared-change>` at the repository
root and nested layouts such as `planning/team/openspec/changes/<shared-change>`.
The runner selects one unambiguous approved `tasks.md` path from the pinned
contract. The archive preview binds the exact OpenSpec root, post-merge base,
canonical branch and allowed paths. There is no caller-selected root override.

OpenSpec runs from the parent of that exact `openspec` directory in a disposable
checkout. Only its active change, dated archive and canonical specs may change;
sibling trees, redirected paths, unsafe roots and altered archived planning bytes
are rejected. Recovery adopts explicitly inspected scoped output without rerunning
OpenSpec. Prepared results require exact canonical delivery before archive status
becomes `archived`; shared completion remains a separate state.

See [Post-merge archival](team-workflow-reference.md#post-merge-archival).

## 2. Approval renewal applies to the whole feature

**Type: Version 1 authority rule with a conservative scope.**

### Rule

An approval connects user consent to exact shared inputs.
These inputs include the contract, component plans, settings, and required checks.

A new approval starts a new feature-wide approval period.
The implementation calls this period an approval epoch.
Results from the old approval do not automatically become current milestones under the new approval.
This rule also applies when some component code did not change.

### Example

1. Accept and merge API and Web under approval A.
2. Change shared guidance.
3. Obtain approval B for the new shared inputs.
4. Inspect the current status of API and Web.

The runner keeps the old merge records.
It can mark an old result as `requiresReapproval`.
That result cannot authorize a new dependent assignment or current completion.

### Effect

The runner does not remove commits or undo merges.
The old records remain available as history.
Their existence does not prove compliance with the new approval.

Old combined reviews, final reviews, and completion consent do not automatically carry forward.
Version 1 has no automatic procedure to transfer unchanged component authority to a new approval.
This rule can require additional planning and coordination work.

### Procedure

1. Inspect every component blocker with `coordination status --json` and the required feature, Store, and map arguments.
2. Check the current shared inputs and component plans.
3. Resolve the reported plan and assignment conflicts.
4. Use a revised component plan and renewed approval for further work on a merged component.
5. Revoke and replace stale assignments when required.
6. Review the current exact tuple.
7. Obtain new completion consent when required.

Do not assume that every component must repeat all work.
Use the reported blockers to determine the required actions.

```mermaid
flowchart TD
    A[Results approved under approval A] --> B[Change approved shared inputs]
    B --> C[Obtain approval B]
    C --> D[Keep old merge records as history]
    C --> E[Check current authority for each component]
    E --> F{Does status report a blocker?}
    F -->|Yes| G[Revise plans and replace assignments as required]
    G --> E
    F -->|No| H[Review the current exact tuple]
    H --> I[Obtain current completion consent]
```

See [Changes, failures, and recovery](team-workflow.md#changes-failures-and-recovery).

## 3. Replacement assignments require explicit retirement

**Type: Supported local recovery with retained evidence.**

A coordinator revocation does not replace a local binding. Use `component retire`
to preview and confirm retirement of the old assignment, identifying its exact
change, assignment, owner and reason. This local operation requires a confirmation
token, not a coordination expected-head SHA. It does not revoke shared authority
or grant approval to a replacement.

Retirement refuses incomplete imports, active or uncertain workers/terminals,
pending integration, cleanup, and archival. Recover these first or use a fresh
independent clone. A worktree shares its Git common directory and binding.

Before changing active state, retirement saves the exact binding, feature and
runner bytes under `component-retirements/<feature>/<assignment>.json` in the
runner state directory. It removes only matching active feature/runner state and
leaves a retired binding. Context, worktrees, branches, reports, logs and exported
submissions remain in place. Retrying the same confirmation resumes partial
retirement; changed bytes or identity stop recovery. Keep the journal: it is
retained evidence and prevents importing the retired assignment again.

Retrieve and check out the replacement's exact approved base and committed plan,
then use normal inspect/import with a different approved assignment. Its resources
and execution state are fresh. Late commands for old attempt IDs cannot mutate
the replacement. Retirement does not clean up old resources or renew approval.
On Windows, retirement also retains the protection journal and NTFS rules.

See [Changes, failures, and recovery](team-workflow-reference.md#changes-failures-and-recovery).

## 4. Initial worker prompts wait for registration

**Type: Corrected startup ordering with bounded lock contention.**

Codex and Claude initial workers receive their task prompts on stdin only after
successful synchronous PID registration and repository lock release. Failed
registration destroys stdin without delivering the prompt. Permission preflight,
session identity, successful exit checks, and explicit retries remain required.
Interactive resume is unchanged.

The old Codex argument-prompt startup ordering is superseded by the
[startup readiness verification](WORKER_STARTUP_VERIFICATION.md). Its native
fast-child tests replace reliance on the feature fixture's saved-PID/lock polling.

The lock implementation still retries for up to three seconds when another live
local process owns it. Long contention, unreadable metadata, or unverifiable
ownership can fail. Do not remove the repository lock to force progress; inspect
status and logs before recovery. This correction does not claim to eliminate all
contention during later reporting or coordination.

## 5. Operators control Git synchronization and PR publication

**Type: Intentional design boundary.**

### Rule

The runner checks locally available Git evidence.
The operator states that the PR merged and supplies its URL and exact delivery commit.
The runner does not query a hosting service for live PR status.
A PR URL alone is insufficient merge evidence.

The runner does not automatically clone, fetch, pull, push, or publish branches.
Operators perform these actions through their normal Git workflow.

### Checks

The runner checks delivery commit reachability on the declared, locally available delivery branch.
For a normal merge, it also checks accepted commit ancestry.
For squash or rebase delivery, the operator must specify the actual merge style.
The runner compares the accepted changed-path content with the delivery commit.

A content difference requires fresh delivered-snapshot review and independent acceptance.
Changes outside the accepted paths can remain different.
Final verification uses the recorded merged tuple.

### Effect

Local status describes the retrieved Git state.
It does not prove the current state of the hosting service.
Missing or old local history can prevent the runner from finding required evidence.

### Procedure

1. Publish and merge the PR through the authorized Git workflow.
2. Retrieve the exact delivery commit and update the declared local delivery branch.
3. Inspect local differences before branch updates.
4. Supply the actual merge style, PR URL, and operator statement.
5. Preview and record the verified merge evidence.
6. Run current final verification and obtain completion consent.

If a coordination push is rejected, inspect remote history and resolve the conflict.
Do not force-push coordination history as a recovery shortcut.
A preview token does not authorize publication.

```mermaid
flowchart TD
    A[Operator publishes and merges PR] --> B[Operator retrieves exact Git evidence]
    B --> C[Operator supplies merge details]
    C --> D[Runner checks local Git evidence]
    D --> E{Does the evidence satisfy the checks?}
    E -->|No| F[Stop and report missing or different evidence]
    F --> B
    E -->|Yes| G[Record merge evidence]
    G --> H[Verify final tuple and obtain completion consent]
```

See [Team lifecycle and archival](team-workflow.md#complete-team-walkthrough).

## 6. Copilot CLI startup correction and acceptance scope

**Type: Known compatibility gap.**

The original CLI adapter reserved a session UUID and sent the prompt through
stdin. The recorded authenticated Windows run instead needed
`--trust-folder -p PROMPT` without `--session-id`.

The production adapter now uses that new prompt-mode launch and binds the actual
root session through the nonce lease. Capability checks require prompt-mode and
folder-trust support. Saved-session attachment uses `--resume` with the observed
session ID. Previously reserved attempts require inspection and an explicit
fresh retry; their identities are not rewritten.

Regression coverage preserves report-before-stop ordering, process exit, root
ownership, and legacy-attempt diagnostics. Real implementation/integration,
repair, fresh review, cancellation, and interrupted-supervisor recovery are now
recorded in the [expanded acceptance results](LIVE_ACCEPTANCE_2026-11-04.md).

A lost Windows Copilot supervisor is still unsuccessful execution. Recovery can
acknowledge its stale launcher only after a matching root stop and proof that
both saved process trees are gone. The task/job stays failed with null exit
evidence and no invented success receipt. Unknown or live identities remain
blocked. This does not establish interactive resume, credential-failure behavior,
every harness/backend combination, or final approval/archival.

## 7. Delegated execution has narrower support than local workers

**Type: Current platform and shared-record contract limits.**

Native Windows local tasks and managed features support all four harness
adapters. Windows delegated import requires a local NTFS checkout, PowerShell 7.2
or newer, a token without backup or restore privileges, and verified protection
of the pinned context. Confirmed import needs an idle
runner runtime. If protection cannot be proved or a sealed context changes,
the runner blocks execution. See the [Windows delegation guide](windows-delegation-guide.md)
for the trust boundary and recovery steps.

The version-1 shared coordination record validator accepts only `codex` and
`claude` harness settings. Copilot local worker support therefore does not imply
Store-linked Copilot assignment support, even on a non-Windows host. Extending
that contract needs compatibility tests for existing records, import, review,
repair, and exported receipts.

## Verification scope

The original Store-linked acceptance recorded 204 passing tests and a package
dry run. This is historical evidence, not a current suite count. Later
platform and harness verification is recorded in the [Windows verification
guide](WINDOWS_PORTABILITY_VERIFICATION.md) and [real harness acceptance
record](REAL_WINDOWS_HARNESS_ACCEPTANCE.md). Neither simulated tests nor the
narrow live runs extend support to excluded configurations or prove that all
startup interleavings have been tested.

## Preset instruction snapshots

Preset execution requires verified OpenSpec 2.4.0 and compatible numbered
`tasks.md` tracking. Git presets need an explicitly mapped local clone at the pinned
SHA; the runner never infers a private OpenSpec cache. Mutable folders are inspected
and rechecked locally. Portable Store folders must be committed inside their
selected planning project and resolve equivalently in scratch/archive projects.
Create, Apply and archive use [coordinator decisions](team-workflow-reference.md#lifecycle-decisions-and-recovery).
The planning session must locate the installed creation skill and report the
creation outcome. OpenSpec 2.3.0 rejects `instructions create --schema NAME`
before creation. Use the project default when appropriate or use 2.4.0 for
explicit selection. The runner preserves structured errors and never falls
back from a rejected lifecycle configuration.

External freshness is established at explicit operation boundaries. Passive views
and worker replay use captured data; they do not refresh links. All participating
runners must understand optional instruction snapshots before a project opts in.
See [the Linux verification scope](verification/2026-12-13-openspec-presets.md).

## OpenSpec dashboard health

Only explicit inspections contact OpenSpec. The cached report cannot authorize edits. Skill detection checks the project and home under `.agents`, `.claude` and `.codex`. Custom locations may require manual verification. Git-linked settings writes need a verified local source via CLI `--preset-map`. Preset handoffs show possible effects and known paths, with no prediction of the exact upstream diff. Review the real checkout after running a command.

## Execution profiles

[Execution templates](model-policy-guide.md#execution-templates) expand only during explicit planning. Model references are scoped to Codex, Claude and Copilot CLI. Concurrency is project-wide. Applying a template cannot relax managed review or replace a pinned worker's settings.

## Scenario evidence

Scenario matching uses normalized headings and explicit mappings.
A rename can appear as an omission and addition. A passing named test
cannot establish the quality of its assertions. Reporter output is supplied
by project commands. No CI attestation or JUnit import is implied.
Component runtime evidence stays local to its assignment. See the
[verification guide](delivery-summary-guide.md#scenario-verification).
