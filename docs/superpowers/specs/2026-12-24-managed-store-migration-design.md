# Managed migration of existing OpenSpec projects to a shared Store

**Status** Proposed 2026-12-24 against runner `60d6933`. The selected approach is managed migration (B). Commands, record formats and screens described below are proposals. This document authorizes no repository migration.

[Walkthrough](#operator-walkthrough) · [Import policy](#import-policy) · [Evidence](#evidence-and-verification) · [Commands](#command-and-state-contract) · [Recovery](#safety-transactions-and-recovery) · [Option C](#extension-for-option-c) · [Rollout](#implementation-boundaries-and-rollout)

## Outcome and scope

A maintainer adding existing code repositories to a shared Git Store can preserve each project's specifications, history of decisions and unfinished work, review exactly what will change, then switch planning ownership once. They can stop after any repository, inspect the evidence on another machine and finish without guessing which files were copied or removed.

A migration selects **one or more repositories**. Each contributes an OpenSpec project to the Store under an operator-chosen component ID. Projects can be libraries, applications, services, datasets, infrastructure, tools, documentation or any other kind of repository. The same workflow applies when all repositories serve the same purpose. No feature, model selection, provider credentials or agent session is needed.

### Components, migrations and features

| Concept | What it identifies | Rule |
| --- | --- | --- |
| Repository | A Git history with a verified identity | Its local path comes from the machine map. Its delivery branch is chosen independently. |
| Component | A named planning project within a Store | Its ID determines `components/<id>/openspec/`. The ID carries no role, priority or dependency semantics. |
| Migration | A nonempty selection of component IDs and source revisions | It fixes the scope of one import and its evidence. Later imports can add more components to the same Store. |
| Feature | A separately approved set of component changes | It can use any subset of ready components, including components from different migrations. A component can participate in many features or none. |

Use the same nonempty component map and portable ID rules as the [v2 manifest decoder](../../../src/coordination-state.ts). Migration entries require only a repository identity and its branch. Do not require feature fields. A selection of one follows the same path as a selection of many. There is no primary repository, reserved role, fixed number of components or implicit ordering. Sort by ID for reproducible output only.

For the first release, each selected repository supplies one root `openspec/` and maps to one component. Reject multiple IDs for the same source, including an identity already owned by another live component. Multiple nested projects in one repository would need separate ownership and cleanup rules and are outside this release.

### Who changes what

| Step | Runner | Maintainer | Where planning edits belong |
| --- | --- | --- | --- |
| Inventory | Reads pinned projects and reports issues | Confirms scope and freezes changes with project owners | Source repos until the freeze |
| Import | Prepares one Store review branch | Reviews, backs up and delivers it | Selected projects frozen |
| Transition | Checks the delivered copy and prepares a separate branch per code repo | Reviews that repo's deletion list, fixes affected references and delivers the branch | Each pending component stays frozen |
| Handoff | Verifies delivery and reports exact bases | Resumes planning in the Store and creates shared features | Store for each verified component |

For **N selected repositories**, the normal path has one Store import approval and N independent cleanup approvals. Import approval grants no deletion rights. Each owner can review, deliver, retry or withdraw their component independently. Keep a single authoritative copy for edits throughout the transition.

### Approaches considered

| Approach | Benefit | Cost and decision |
| --- | --- | --- |
| A. Copy into the Store | Smallest implementation | Leaves operators to prove completeness, handle configuration drift and remove old planning files safely. |
| **B. Managed migration** | Verifiable import and separately approved transition for each source | Requires recovery across Git repositories. Selected because the current code delivery checks need a clean base and the original projects contain valuable history. |
| C. Managed migration plus AI restructuring | Can propose shared requirements, contracts and dependencies | Interpretation can change product meaning. Keep this as an optional downstream consumer of B's verified inventory. |

Use ordinary Git checkouts. Exclude continuous synchronization, history rewriting, consolidation of multiple projects into one component, switching an active v1 assignment in place and migrating runtime state. Do not change existing single-repo or v1 behavior. Do not install skills, execute project commands, fetch, push, open PRs, merge, move delivery branches, register an upstream Store or select a machine default.

### Current runner constraints

- [Store initialization](../../../src/store-setup.ts) creates missing runner settings from a v2 feature manifest. Migration must work earlier. Share its default configuration builder and path checks, without inventing a placeholder feature.
- [Planning](../../../src/plan.ts) can decode a legacy runner config but executing a plan requires v2 settings. An archived legacy assignment is historical evidence.
- [Store submissions](../../../src/store-submission.ts) check the whole code snapshot, index and post-base history for root `openspec/` and `.openspec-runner/` artifacts. Even an unrelated worker change can fail. **Finish the cleanup on the delivery branch before choosing a new assignment base.** Never exempt migration commits in worker history.
- [Store-only coordination](../../store-only-workflow.md) owns assignments, checks, acceptance and archival. Migration creates no approvals or completion credit. The existing `component import` consumes an assignment, so use a separate command family.

## Operator walkthrough

### 1. Choose repositories and destination

Start with an existing local Git Store checkout with a named branch, an initial commit (empty is fine), a verified repository identity and no in-flight work. On an unborn branch, discovery explains how to make the first commit. It cannot issue a mutation token. A Store with no component projects needs no runner manifest. If Store metadata exists, validate its ID. Missing upstream registration stays visible as a separate setup task.

Supply a **machine map** and a **migration selection**. The map follows the existing [map contract](../../../src/repository-map.ts) and stays outside portable planning paths. Each key is a verified repository identity. Relative paths resolve from the map location.

The following fictional example includes a Store and four repositories. The operator selects three for an initial import and leaves `handbook` for a later migration. The names and branches have no special meaning.

```json
{
  "team-plans": "../team-plans",
  "format-definitions": "../formats",
  "reader-lib": "../reader",
  "conversion-tools": "../tools",
  "handbook": "../handbook"
}
```

The selection in `migration.json` is a closed, versioned document. Only the keys of `components` define this migration's membership. The repository and component IDs can differ.

```json
{
  "version": 1,
  "id": "initial-import",
  "store": { "id": "team", "repository": "team-plans", "branch": "main" },
  "components": {
    "formats": { "repository": "format-definitions", "branch": "main" },
    "reader": { "repository": "reader-lib", "branch": "stable" },
    "tools": { "repository": "conversion-tools", "branch": "trunk" }
  }
}
```

Use Store-safe IDs and literal local branch names. Validate refs and repository identity syntax before resolving paths. Reject credentials and local paths in portable identities. Never infer ownership from a directory name.

1. Parse the entire map with `parseMachineMap`. Select the Store and only the repository identities required by the action before calling `resolveMachineMap`. Extra entries grant no migration scope. Unselected checkouts can be offline.
2. Require an explicit map entry for each required identity and verify the resolved Store matches `--store`. Use the existing identity checks. Reject overlapping roots, shared Git common directories, case and Unicode aliases, reserved names, duplicate keys and linked worktrees of the same clone.
3. Require the chosen branches at the mapped roots for writes. A read-only status request can report missing local observations without claiming a complete migration.

```sh
openspec-runner store migrate plan --store ../team-plans \
  --map repositories.json --file migration.json --json
```

Planning reads only. Collect all findings from reachable selected repositories, including missing or unavailable inputs. A token requires a complete, eligible selection. Create no files, Git refs, locks, journal, caches or temporary projects. Disable optional Git writes and lazy network retrieval.

For a large Store, owners can choose smaller groups for separate migrations, down to one repository at a time. Each group gets a distinct ID and receipt. If a selected project is blocked, either resolve the issue or explicitly reselect a smaller group and preview it. Never silently narrow a confirmed selection.

### 2. Review the preview

The following figures are illustrative. Recompute inventory from each selected commit on every run.

```text
Component   Specs   Active   Archived   Tracked files   Destination
formats        12        1         16             118   components/formats/openspec
reader         28        3         42             311   components/reader/openspec
tools           6        0          8              54   components/tools/openspec
Total          46        4         66             483

Generate   components/formats/openspec/runner.yaml using v2 defaults
Convert    components/reader/openspec/runner.yaml from v1 to v2
Preserve   components/tools/openspec/runner.yaml at version 2
Review     reader documentation links to formats specifications
```

Report every component independently, including projects with zero active changes. Aggregate counts are sums over the selection. Never collapse matching change names or capabilities across components.

Offer a file-level list and bounded text diffs for every generated or changed file. Show source and destination, byte totals, file modes, old and new digests, reason, affected references, exclusions and any inaccessible inputs. Present counts for current specs, active changes and archived changes independently of file counts. A task checkbox remains exactly as written. Emergency or incomplete work must be visible.

Use stable severities. A blocker denies a token for the indicated phase. A warning is listed in the approval preview and bound to its token. An informational finding explains follow-up planning. Never treat omitted or truncated analysis as a clean scan. Expose a concise human view and a complete machine-readable inventory with no raw secret values in diagnostics.

### 3. Prepare and verify the Store commit

```sh
openspec-runner store migrate import --store ../team-plans \
  --map repositories.json --file migration.json --confirm PLAN_TOKEN --json

openspec-runner store migrate verify initial-import --store ../team-plans \
  --map repositories.json --candidate --json
```

Build one local review commit with the selected projects and inventory at `refs/heads/migration/initial-import/import`. Parent it to the approved Store tip. Publish the ref only after validating the entire candidate tree. Leave the working directory, real index, selected Store branch and every source checkout unchanged. Print the full commit ID, branch and review scope. A candidate verification is useful before review and cannot authorize source cleanup.

Review and deliver this commit through the team's normal Git workflow. Keep the agreed planning freeze in effect from the approved preview through verified delivery of each component cleanup. If a planning input changes, use the drift rules below. No ongoing synchronization runs.

```sh
openspec-runner store migrate verify initial-import --store ../team-plans \
  --map repositories.json --json
```

Default verification reads the named local Store branch and original source objects. Recompute evidence independently. Require the exact receipt and imported scope on that branch before cleanup. Merge, rebase and squash are acceptable when their delivered content passes the same checks. Report local observation explicitly. Remote replication and backups remain the operator's responsibility.

### 4. Prepare source transitions independently

```sh
openspec-runner store migrate finalize initial-import --component reader \
  --store ../team-plans --map repositories.json --dry-run --json

openspec-runner store migrate finalize initial-import --component reader \
  --store ../team-plans --map repositories.json --confirm READER_TOKEN --json
```

The example selects `reader`. Repeat the same operation for each remaining component in any order. Owners can use different machines. Only the Store and the component being finalized need local checkouts. Reproduce that component’s inventory, validate the receipt and check the other inventory digests from Store Git objects. Full migration verification requires all selected source checkouts.

Each approval creates one local review branch in the selected code clone at `migration/<migration-id>/cleanup-<component-id>-<operation>`. The parent is the exact reviewed code tip. List every deletion and guidance diff, the verified Store revision and any outstanding manual work. No source file is removed in the operator's working tree. The transition takes effect when the team delivers the cleanup branch.

The cleanup commit removes precisely the inventoried files under `openspec/`, adds or updates contributor guidance and leaves all other content alone. Never delete a directory recursively, remove unrelated agent skills or prune runtime, worktrees, refs or archives. Tracked `.openspec-runner/` content requires separate recovery. Untracked, ignored or nested data is never eligible for deletion.

### 5. Check delivery and continue planning

```sh
openspec-runner store migrate status initial-import --store ../team-plans \
  --map repositories.json --json
openspec-runner store migrate verify initial-import --store ../team-plans \
  --map repositories.json --delivery --component reader --json
openspec-runner store migrate verify initial-import --store ../team-plans \
  --map repositories.json --delivery --json
```

Check each named local delivery tip and report partial completion. Accept a clean delivered tree only with proof of the transition described below. Show the verified Store and code SHAs for the coordinator. The overall migration reaches `transitioned` only after all selected components pass.

**Feature readiness is evaluated separately.** Check the components declared in the feature, looking up each one's current ownership independently. For migrated components, require verified delivery and a suitable code base. Components established directly in the Store follow existing v2 checks. Unrelated migration members impose no ordering on a feature.

| Example after `formats` and `reader` transition while `tools` is pending | Result of the migration check |
| --- | --- |
| A feature confined to `reader` | Passes |
| A feature spanning `formats` and `reader` | Passes |
| A feature requiring `reader` and `tools` | Waits for `tools` |
| A later feature spanning `reader` and a separately imported `handbook` | Passes once `handbook` transitions, regardless of `tools` |

The shared project initially contains no inferred requirements. Keep existing change IDs scoped to each component. A coordinator chooses which changes belong together, defines any dependencies, reviews execution settings and initializes a fresh v2 manifest. Prior checkboxes are inputs to normal baseline review. Prior worker evidence, permissions, approvals and assignments never transfer.

## Import policy

### Inventory and projection

Use committed Git blobs from pinned local tips. Compare the selected worktree and index to those tips, including ignored and untracked entries under affected roots. Check the entire selected project, including dotfiles, empty or malformed change directories visible on disk and unknown files. Uncommitted planning work blocks import and cleanup. Unrelated dirty paths outside affected areas are reported and never staged. Check runner activity across linked worktrees. Another clone's unpushed work cannot be detected, so the operator must coordinate a planning freeze with other owners.

The mapping is fixed. Source `openspec/<relative>` becomes `components/<id>/openspec/<relative>`. Preserve raw bytes and Git mode unless an explicit conversion rule applies. Keep identical capability names in different components separate. Never deduplicate by name or hash.

| Input | Decision |
| --- | --- |
| Canonical specifications, active proposals, designs, deltas, tasks and metadata | Copy verbatim, including checked and unchecked tasks. Surface incomplete drafts as planning warnings. |
| `changes/archive/**` | Preserve as opaque history, including legacy settings, dates and original links. Report references that may need historical context. Never run active assignment validation on archived files. |
| `config.yaml`, schemas, templates, model policy and project supplements within the source tree | Preserve. Validate structure, path containment and dependencies relevant to planning. A sole `config.yml` is offered as a byte-preserving rename to `config.yaml`. Two variants block. Missing project config is a visible setup task. |
| `runner.yaml` | Preserve valid v2. Generate missing v2 settings from the same safe defaults as setup. For valid v1, decode effective defaults, map `defaultModel` to `agents.codex.defaultModel`, set `defaultAgent: codex` and retain concurrency, worktrees, terminal, cleanup, setup and verification arrays. Show the exact conversion including comment loss and validate v2. Never run these commands. Invalid or ambiguous config blocks. |
| Active `execution.yaml` | Preserve valid v2. Validate coverage against its numbered tasks. Missing files are allowed. Unsupported versions, unknown fields or invalid coverage require a source-side fix or explicit pre-migration regeneration with review. Never guess model or dependency choices. |
| Runtime, delegated bindings, upstream Store pointers, local caches, nested checkouts and external folder dependencies | Never copy by following links. Block ambiguous ownership, redirected projects, unaccounted planning inputs or tracked runtime. Resolve separately before importing. Preserve portable pinned references with an explicit later validation requirement. |
| Other tracked files under `openspec/` | Classify and list explicitly. Ordinary portable project assets can be preserved after review. Block unclassified, sensitive or machine-specific content pending source remediation. No silent exclusions. |

For newly generated settings use Codex with session model selection, four parallel slots, automatic worktrees, terminal and cleanup, and empty setup and integration command lists. These are planning defaults. Review feature-specific settings and verification before execution.

Seed a missing shared `openspec/runner.yaml` with the same v2 defaults, once. Preserve existing valid shared settings. Leave shared schema selection, Store registration and product specifications to normal setup. A preinitialized component may contain only a valid v2 runner file if it matches the proposed effective settings. Preserve its exact bytes and record reuse. Any other populated target, conflicting settings, different repository ownership, active manifest reference to the target or untracked obstruction blocks a fresh import. Offer comparison and manual reconciliation, never a force overwrite. An exact replay is handled by migration identity.

### References and documentation

Scan both directions. Inventory relative Markdown links and known path-bearing settings leaving the project, and search tracked text in source repositories for references to the old planning roots. Include location, affected target, proposed handling and scan gaps. The scan is advisory for prose and mandatory for runner-resolved dependencies. Do not claim semantic coverage of strings embedded in code.

For example, a specification may link to a source file in its own repository while several other projects link to that specification. Group findings by referring repository, file and destination. Identify references to unselected repositories when visible in selected inputs. Do not scan unselected checkouts or infer a migration dependency from a link. For archived references retain source repository identity, path and commit so the original can be inspected. For active links, show a suggested repository-relative destination and pinned revision. Leave URL construction to maintainers if a portable web URL is unknown. Avoid machine-specific links. Missing required execution inputs block verification. Unresolved prose references are explicit review findings, including any stale links that remain after cutover.

Prepare deterministic guidance without rewriting arbitrary prose. Insert or update a uniquely marked managed block in existing root `AGENTS.md`, `CLAUDE.md` and `README.md` that discuss OpenSpec. Ensure at least `AGENTS.md` has the block, creating it if absent. Include Store repository identity, branch, component path, planning ownership and where to find archives. Preserve existing newline style and text outside the block. Malformed markers or unsupported encodings need manual resolution. Surface stale statements outside the block with line numbers for human editing in the review branch. Never auto-edit production code, tests or historical records. Confirming the cleanup acknowledges these findings. Require documentation and test review as part of normal source delivery.

## Evidence and verification

### Durable records

Store a versioned **import receipt** at `runner/migrations/<id>/import.json` in the same commit as the projects. Its location is outside feature records. Treat it as immutable. Store a separate inventory per component at `runner/migrations/<id>/files/<component>.json`. Never make a receipt a task, assignment or coordination event.

| Record | Required fields |
| --- | --- |
| Import receipt | Schema and projection versions, migration ID, Store ID, repository and branch, previous Store tip, normalized component selection, shared outputs, per-component inventory digests, findings and portable plan digest |
| Component inventory | Component ID, source identity, branch and full commit ID, source tree ID for `openspec`, destination root, counts, sorted entries and conversion rule IDs |
| Entry | Source and target relative paths, modes, byte lengths, SHA-256 content digests, disposition (`copy`, `rename`, `convert`, `generate`, `reuse`) and reason. Use explicit absence on the generated side's input. |
| Cleanup evidence | Each cleanup commit carries migration ID, component, operation ID, superseded operation ID if any, receipt digest, verified Store tip and reviewed code parent in machine-readable trailers. The managed guidance block names the same migration ID and component. |

Compute digests over stable, schema-validated canonical JSON (UTF-8, recursively sorted object keys, ordered arrays, no insignificant whitespace), with bytewise path ordering and a versioned domain per record type. Hash file contents as raw bytes. Separate content digests from Git object IDs so repositories can use different Git object formats. Exclude self-references. The parent, inventories and projected files determine the receipt. The containing Store commit ID is obtained from Git after publication. Bind reviews to the actual delivered Store commit, including when its ID differs from the prepared one.

Portable records contain no machine map, absolute checkout paths, approval tokens, user environment, raw configuration excerpts or journal paths. Source blobs remain accessible in the original Git history. Ensure the source commits remain reachable through normal retention practices. A receipt substantiates content and provenance under the team's Git review rules. A digest alone cannot prove who approved a change.

### What verification proves

1. **Candidate integrity.** Re-read the Store parent and each pinned source tree. Derive the expected projection again using the recorded rule version, including every source entry. Compare inventories, modes, file bytes and full target membership. Check candidate diff against the complete allowed output set. No extra change can ride on the review branch. Malformed evidence, missing objects or unsupported versions produce a blocked result.
2. **Store delivery.** Locate the first introduction of the receipt on the selected branch's first-parent history. Check the previous Store tip is an ancestor, inventory and projection reproduce exactly, and the receipt and inventory paths have no later changes. While preparing a component's cleanup, verify its entire imported project still matches at the selected Store tip. Validate generated shared outputs at import delivery. Allow normal later shared edits, activity in transitioned projects and unrelated work elsewhere. Local evidence, if present, must agree with portable evidence. On a fresh machine show the reconstructed identity and source pins for independent review.
3. **Source eligibility.** The current code branch must descend from the pinned source commit and still have exactly the inventoried planning tree. Recheck active work, configuration, affected guidance, ownership and working tree safety. New unrelated code commits require a new preview bound to the current parent. A changed planning tree blocks cleanup even if only one checkbox changed.
4. **Source delivery.** Locate the transition on the code branch after the reviewed parent. For a merge, inspect the reachable cleanup commit and first-parent integration result. For squash or rebase, require the trailers to survive in a delivered commit and validate that commit's parent still contains the approved source tree. Require the reviewed parent as an ancestor of the transition, receipt and component match, verified Store revision with an intact import, exact planning removal, managed guidance, and no tracked forbidden paths at transition and current tip. Recheck that no later commit reintroduced planning artifacts. Manual guidance repairs outside the block can coexist. Unexpected or missing evidence gives `delivery_unproven`. Preserve trailers during review or reprepare before merge. Never infer success from a missing directory alone.
5. **Historical verification.** After proven delivery, validate the original Store projection at the recorded revision and allow later normal Store planning edits. Verify each remaining component against its own still-frozen projection. After all deliveries report the observed bases and any independent planning prerequisites. Do not permanently pin live component files to the initial import.

**Limits of cross-repository evidence.** Each owner enforces the planning freeze for their component. Run `verify ID --component ID` against the intended branches immediately before merging its cleanup. Stop on any projected content drift. After merge, check `verify ID --delivery --component ID` and compare the current component tree with the pinned Store copy before resuming edits. Existing Git reviews can record those checks. The runner has no atomic lock across independent repositories. A later clone can prove which snapshots were imported and which cleanup was delivered, but cannot establish the order of independent edits from Git timestamps. Report a changed current tree separately from historical integrity, with both revisions and changed paths. If observed during the freeze, reconcile before handoff. Later legitimate edits do not invalidate historical delivery.

A verified import is a data preservation result. A successful transition establishes suitable code bases for Store-only planning. Feature readiness still requires the normal settings, context, approvals and assignment checks. No migration command launches work. Existing Store commands must retain their normal behavior for projects outside migration.

For a migrated component, match its Store planning root and repository identity to a unique delivered receipt. At [coordination approval](../../../src/coordination.ts) check the actual proposed base and its transition ancestry before recording it. Repeat for assignment if the base changes. Validate only the participating components. Adding more projects later cannot stall an already migrated one. Require that the proposed base contains the delivered cleanup and passes the existing clean-tree check. Deny missing, ambiguous or contradictory migration evidence for a declared migration. Do not depend on a machine's private journal or require the original migration branch to survive.

## Command and state contract

Use `openspec-runner store migrate <action>`. Every action takes explicit `--store PATH --map FILE` and supports `--json`. For plan and import read `--file FILE`. For later actions take the positional migration ID. Before delivery, locate the selection via the local journal or candidate ref. After delivery, use the canonical receipt. Reject ambiguous histories. No implicit current directory or previously selected dashboard connection can replace a required input.

| Action | Inputs and effect |
| --- | --- |
| `plan` | Read-only. Return import preview, complete findings and an eligible token. |
| `import` | Require `--confirm TOKEN`. Create the local Store candidate only. |
| `status ID [--component ID]` | Read-only. Reconcile branches, receipts, pending work and missing evidence. Show the next safe action per component. Mark missing observations as `unobserved`. |
| `verify ID [--component ID]` | Read-only. Default to Store delivery. `--candidate` and `--delivery` select candidate integrity and code transition checks respectively. Mutually exclusive. Candidate integrity always covers the full import, so reject a component filter there. |
| `finalize ID --component ID` | Exactly one of `--dry-run` and `--confirm TOKEN`. Prepare one source review branch. Optional `--supersede OPERATION` selects an earlier undelivered candidate. Cleanup authority is limited to the named component. |
| `recover ID --operation ID` | Preview with `--dry-run`, then confirm the proposed repair with a fresh token. Only reconcile or resume an exact journaled operation. Use `--abandon` on both calls to close a proven unpublished attempt instead. |

Return a versioned JSON envelope with `action`, `migrationId`, `state`, `components`, `findings`, `nextActions`, `observedHeads`, `effects` and, where applicable, `operationId`, `preview`, `token` and `receiptDigest`. Each finding carries a stable code, severity, affected phase, scope, relative path when available and remediation. Include branch and commit IDs for every known side effect, even on failure. Redact sensitive diagnostics. Return zero on successful inspection or preparation, nonzero for invalid inputs, blocked previews, failed verification, an unapplied requested mutation or an ambiguous outcome. A successful status inspection may describe blocked work.

| Observed state | Next action |
| --- | --- |
| `planned` | Confirm fresh preview. No state has been saved. |
| `import_prepared` | Verify the candidate and deliver the reviewed Store branch. |
| `store_verified` | Preview cleanup for an eligible component. |
| `cleanup_prepared` | Review and deliver that code branch. |
| `partially_delivered` | Keep completed components intact. Resolve the remaining components individually. |
| `transitioned` | All selected components passed delivery checks. |
| `unobserved` | Supply the missing checkout or evidence before claiming a result for that component. |
| `withdrawn` or `closed_with_withdrawals` | Report withdrawals separately from successful deliveries. |
| `blocked` or `uncertain` | Show the last proven step, affected scope and explicit remediation. Never infer completion from journal state. |

States are observations. Recheck on every action. No status or verification read silently writes progress. Separate `prepared` from `delivered` in every interface. Status may discover a successfully delivered change after a crash.

**Progress across repositories.** Key `components` by component ID. Each entry carries its own state, source identity and branch, observed revisions, findings and next action. Show counts by state against the immutable original selection. Each component contributes exactly once. For example, a Store can report 7 transitioned, 2 blocked and 1 unobserved out of 10. A component-scoped verification needs only its own source checkout and the Store. Report `scope` and `verifiedComponentIds` so a successful subset check cannot be mistaken for complete verification.

Derive the overall state from the full selection. A filtered view leaves it unassessed. After Store delivery apply the first matching rule below.

| Condition | Overall state |
| --- | --- |
| Shared evidence is corrupt or missing | `blocked` |
| Every selected component transitioned | `transitioned` |
| Every selected component has a verified withdrawal | `withdrawn` |
| Every component has a final result and the outcomes differ | `closed_with_withdrawals` |
| At least one result is final and others remain outstanding | `partially_delivered` |
| No result is final | First present state in order of `uncertain`, `blocked`, `unobserved`, `cleanup_prepared`, `store_verified` |

A withdrawal ends the affected component's participation without granting delivery credit. For example, nine transitions and one verified withdrawal close a ten-component migration as `closed_with_withdrawals`. A successful `status` inspection exits zero. Full `verify --delivery` still exits nonzero because the original selection was not fully delivered. It requires every original checkout, including withdrawn repositories, to validate the recorded restorations. Missing evidence leaves that component unobserved. A scoped verification of any transitioned component can pass independently.

## Safety, transactions and recovery

### Approval and concurrency

- The preview token is a domain-separated digest of the action, exact selection, normalized options, eligible operation identity, map bytes and local file identities, repository and checkout identities, selected refs and tips, guard observations, complete projected diff, findings, rule versions and relevant prior evidence. Never use an import token to authorize cleanup. A modified map, target, branch, warning or input invalidates the preview. A token is a stale-input check within the user's local authority.
- Reject pending operations, active workers or reviews, unresolved integrations, non-retired bindings, ambiguous ownership and unsafe runtime evidence in the affected scopes. Apply [Store guards](../../../src/store-settings-guards.ts) and the local activity checks, including the missing-runner-config case. Unrelated retired histories remain in place. A v1 team must explicitly finish or retire work first. The runner cannot lock another machine's Git clone.
- Respect the [Store mutation lock order](../../../src/store-settings-mutation.ts). Acquire the Store settings guard, migration operation lock, then required execution-state locks in canonical common-directory order. Re-read under lock, avoid recursive acquisition and release before human review. Keep import bookkeeping in the Store. Source locks are transient and never constitute a source edit. Repeat checks immediately before ref publication. External edits after the check cannot mutate a pinned candidate and invalidate later delivery checks.
- Validate all paths against Git and filesystem aliases, including reserved device names, case collisions, junctions, symlinks, hard-linked writable paths, nested Git metadata, traversal, invalid UTF-8, submodules and file/directory collisions. Fail closed on unreadable or ambiguous content. Bound inventory, blob, text and preview sizes. Surface a specific limit and actual count rather than dropping files. Report limits per component and for the full selection. Offer smaller explicitly selected migrations if the aggregate budget is exceeded. Preserve original blob bytes across CRLF and executable-mode differences.
- Construct review commits in isolation using explicit parent trees, raw blobs and Git plumbing behind the system boundary. Disable hooks, filters, project commands, network access and interactive prompts during migration. Use an exclusive, expected-absent ref update, never overwrite a branch or check out a generated branch. Check Git author identity and repository constraints before writing. A team requiring its own signing or delivery process reviews and delivers externally.

### Local journal and restart

Write versioned operation journals under the Store's Git common directory at `openspec-runner/migrations/<id>/<operation>.json`. Scope by migration, phase and component. Integrate pending journals with mutation guards and explicitly exempt only the exact operation being resumed. Create exclusively and update atomically. Persist the pinned inputs, proposed refs, expected absence, intended tree, exact commit metadata, observed outcomes and recovery instructions. Restrict file access and keep machine-specific data here. No journal or local token is a portable authority.

For each mutation persist intent before building objects, then the exact expected commit ID before publishing its ref, then the observed ref result and completion. A crash may leave unreachable objects. Leave normal Git garbage collection to the operator. Derive the same candidate from saved metadata on recovery. A missing or malformed journal with ambiguous effects requires inspection. Do not publish competing commits.

### Replacing an attempt

Derive a stable operation ID from the phase, migration ID, component if applicable, approved parent tips, proposed content and predecessor operation ID. Display it in the preview. Bind the resulting branch name and observed absence to the token. Serialize operations for one migration. An existing exact result is observationally idempotent. Only a new confirmed preview can create another candidate.

**Abandon before publication.** If a journal is stale, a recovery preview may offer `--abandon` after proving publication was never attempted, or after a recorded definitive failed ref transaction with no resulting ref. Persist a publishing marker before entering the ref transaction. Check actual refs and delivery history for the operation and require no pending dependent work. Under the same locks, recheck the exact journal digest, repository identities, negative evidence and absence of a running publisher. Confirmation appends a terminal abandonment reason and observation to the retained journal. Exclude this terminal operation from pending guards. Replan with a new migration ID for an import or name the abandoned predecessor for a cleanup retry. An ambiguous publishing marker and missing ref do not prove nonpublication. Require manual reconciliation of the original clone, recovered refs or backups before closing that case. Never discard a lock or journal automatically.

**Replace a prepared cleanup.** If a branch exists and the delivery branch still has the inventoried source project, explicitly supersede the undelivered operation. Verify its receipt, component, parent and review ref. Require the operator to close the earlier review outside the runner. Bind those observations and the new tip to the preview. Publish a uniquely named sibling branch, retain the first untouched and record the predecessor in the new journal and commit. Even a repeat with an identical parent has a distinct ID. Report which earlier review to leave closed. If source removal has already landed without evidence, restore the source via reviewed revert before retrying. Never layer another removal on missing files.

Only the eligible transition actually delivered on the selected branch counts, regardless of candidate creation order. A locally superseded operation that nevertheless lands requires explicit review. Competing delivered transitions, mismatched trailers or a later restoration block automatic handoff. A fresh clone can verify delivery without any unmerged siblings. For a prepared import that needs replacement, retain its branch and plan with a fresh migration ID before Store delivery.

| Situation | Behavior |
| --- | --- |
| All sources valid except one, or collision detected | Report every problem. Publish no partial Store branch. |
| Same ID and exact operation already published | Return the matching verified result with `effects: []`. Different selection or projection under that ID is a conflict. |
| Crash before ref creation | Recover after confirming the same candidate and fresh guards. If inputs drifted, stop and replan. |
| Crash after ref creation | Compare actual ref and tree to journal. Exact match allows journal completion without another commit. Missing, moved or conflicting evidence requires inspection. |
| Source or Store drift before delivery | Keep the old branch. Abandon it explicitly through ordinary Git review. Plan with a fresh ID and current tips. |
| Planning drift after Store delivery | Stop that cleanup. Preserve both versions, reconcile in reviewed Git changes and restore the approved projection for cutover, retaining additional work separately for replay. If restoration is inappropriate, withdraw that component through review and start a new migration. No overwrite mode. |
| Some source cleanups delivered | Continue from the receipt for remaining components. Never roll back a delivered component automatically. Preserve the receipt and targets already in use. |
| Rollback requested | Before delivery, decline the candidate. After delivery, use reviewed Git reverts or forward reconciliation. Restore source planning ownership before withdrawing its Store copy, retire active assignments first, preserve subsequent edits and historical evidence. |
| Machine changes | Rebuild status from retrieved Git objects and a fresh map. Unpublished local refs and unfinished journals require the original machine or explicit evidence transfer. Never infer absence of remote work from a local scan. |

### Withdrawing a delivered component

Use an explicit reviewed Git change for exceptional rollback. The runner only validates this evidence. Retire dependent assignments, close pending migration reviews and reconcile all subsequent planning edits into the restored local project. If the cleanup never landed, verify that the original planning tree is still available. Otherwise restore the project in a separate reviewed source commit. Pin the resulting named code branch revision and project tree before withdrawing the Store copy.

In a single reviewed Store commit remove only the restored component's planning tree and add `runner/migrations/<id>/withdrawals/<component>.json`. Require a closed v1 record with migration ID, component, receipt digest, repository identity, source restoration commit and tree, prior Store tree ID for that component and a reason. Retain the import receipt, inventories, shared outputs and coordination history. Verify that the recorded trees resolve at the source restoration and immediately preceding Store revisions, and that the Store transition leaves no component project or active dependency. Require a separately reviewed reconciliation if the restored tree differs from the original inventory. Represent this by a list of changed paths with before and restored digests and a reason per change in the withdrawal record. Check complete coverage of the differences. A later cleanup on the source branch cannot erase proof from the pinned restoration commit.

Resolve ownership by replaying introductions and withdrawals on the Store branch in first-parent order. A valid withdrawal ends authority only for that component. A later import uses a fresh ID and references the withdrawal digest in its inventory. Retired feature references remain historical and cannot be reused for approval. A component with live references must be retired before withdrawal. A missing or edited receipt, target deletion alone, multiple live owners, incomplete history or a malformed withdrawal blocks reuse. A fresh clone must reach the same conclusion without journals. Surface `withdrawn` distinctly in status and exclude the old receipt from future coordination eligibility.

## Extension for option C

Expose a read-only projection of the verified receipt and inventory to a future planning skill. Include version, Store revision, component IDs, source revisions, capability and change IDs, relative paths, file digests, task summaries and reference findings. Resolve content from the pinned Store tree on demand. Keep machine paths, executable commands, approvals, provider state and local journals out of this interface. Fail if content or revision is missing.

A future planner could propose shared terms, compatibility rules, reusable examples or cross-project acceptance scenarios. Each suggestion names a **set of affected component IDs** and cites its evidence by component, path, revision and digest. It can refer to projects imported at different times. A project can belong to several suggestions. The planner may also find no relationship at all.

Keep any suggested dependency edges explicit and separate from selection membership. A shared format might affect many independent libraries, or several tools might feed a single release process. Neither naming nor import order implies a dependency. Validate a proposed feature against the normal manifest rules, including cycle detection.

Mark uncertain relationships and target a separate draft. Recommendations have no migration authority. Regenerate on drift. A human promotes proposals through normal planning, review and fresh coordination approval after transition. B must operate fully offline with this consumer absent. Do not add AI calls, a provider interface, inferred task completion or feature creation to the migration path.

## Implementation boundaries and rollout

1. **Inventory and planning service.** Define strict versioned selection, inventory and diagnostic types. Reuse [repository identity](../../../src/system.ts), [planning source paths](../../../src/planning-source.ts), [committed tree readers](../../../src/openspec-context.ts) and settings validators. Separate pure projection from repository reads and all writes.
2. **Store import and verification.** Add isolated Git publication, portable records, guard integration, journal recovery and candidate/delivery verification. Provide a read-only status path independent of local execution state.
3. **Per-component transition.** Add guidance rendering, evidence checks, independent cleanup branches and migration-aware coordination preflight. Publish operator guidance with examples for initial adoption, adding a component, stale previews and recovery.
4. **Dashboard onboarding.** Expose the same services under Store settings. Use a searchable list with one row per component, selection by ID and filters for state or unresolved findings. Display selected versus mapped counts, inventory, blockers, per-file changes, approval scope and observed branch tips. Pagination must preserve the explicit selection. Each cleanup opens a single component preview. Never mutate during passive collection. CLI support is the first delivery. No separate dashboard state machine.
5. **Later planning assistance.** Consume the verified inventory under separate design and approval. No migration format change should be needed for initial read-only analysis.

Leave internal file names, UI layout, efficient batching and exact conservative size budgets to implementation. Keep TypeScript strict, Git and process calls in adapters, and use the existing Node test runner with disposable Git repositories.

### Acceptance tests for implementation

| Area | Required proof |
| --- | --- |
| First adoption | Run the same flow with 1, 2, 3 and many repositories. Include a group of identical-purpose libraries, distinct branches, missing and legacy configs, valid v2 settings, archived v1 execution, zero or multiple active changes and checked tasks. Verify bytes, modes, conversion, counts and no feature history. |
| Selection invariants | Reject an empty selection and duplicate source ownership. Permute input keys and preserve the same normalized plan. Verify that a missing unselected checkout cannot block import, while a missing selected one prevents publication. |
| Independent delivery | Transition projects in different orders across clones. Finish a subset, block one, withdraw another. Verify state totals, mixed withdrawal exit codes, scoped checks with other checkouts absent and features spanning several migrations. Distinguish current Store edits from historical delivery and block observed drift before the cleanup merge. |
| Incremental adoption | Add another repository without changing earlier projects, shared settings or receipts. Test an identical initialized runner, occupied destination, different ownership and same capability name in two components. Withdraw one component, reimport it under a fresh ID and reject missing or changed withdrawal evidence. |
| Preview and authority | Compare Git refs, real indexes, working trees and journals before and after plan, status and verify. Reject swapped tokens, stale map, changed configuration, untracked planning work, active assignments, ambiguous leases and concurrent publication. |
| Unsafe inputs | Cover aliasing, Windows paths, redirected roots, malformed YAML, nested checkouts, unsupported settings, special files, hidden data, missing Git objects and oversized inputs. Prove no command, hook or network side effects using failing sentinels. |
| Preservation and links | Verify archived bytes including legacy metadata, CRLF, inbound code/test references, outbound links, guidance outside managed blocks, unresolved required dependencies, missing tasks and drift after preview. |
| Failure recovery | Inject crashes at every journal/ref boundary, retry twice, change a candidate ref, simulate partial source delivery, verify from another clone, and confirm no duplicate publication or unintended cleanup. Exercise safe abandonment, uncertain publication, superseding an undelivered branch and independently approving a transitioned component while other components remain pending. |
| Delivery and compatibility | Exercise merge, squash with retained evidence, missing trailers, later reintroduction, ordinary post-transition Store edits and receipt tampering. Confirm pre-cleanup bases fail and post-cleanup bases pass the existing code checks. Keep legacy and unrelated workflows green. |
| End-to-end handoff | Build a fresh v2 feature from the imported projects in temporary repos. Approve and import an assignment using the delivered bases. Check the original source histories remain reachable and no planning file enters worker history. |

Run `pnpm test` and exercise the proposed CLI in JSON and preview modes when implemented. Use disposable fixtures for a single large project and for many smaller projects with the same aggregate input size. Exercise a selection of at least 20 repositories and a separate inventory of at least 1,300 tracked inputs. These sizes define test coverage only. Never use live repositories as mutation fixtures.
