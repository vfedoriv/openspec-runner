# OpenSpec 2.3 and 2.4 adoption design

**Status** Proposed on 2026-12-12 against runner `b5dbf21`. Read the [implementation roadmap](../plans/2026-12-12-openspec-roadmap.md) for task order and verification. All runner options, files and types introduced here are proposals. Existing CLI syntax remains in the [command reference](../../../README.md#cli-reference).

## Why this work matters

An operator should be able to answer four questions before launching a batch. Which planning checkout did OpenSpec use? Which instructions and actions did the reviewer approve? What changed since then? Who is responsible for the next action if the process stops?

The runner already controls task attempts, integration, model policy, approval and delivery. OpenSpec supplies planning instructions and resolves project configuration. Keep these roles. Preserve the existing distinction between a worker report, a verified integration, acceptance, merge, feature completion, archive preparation and archive delivery.

### Evidence from the initial Windows investigation

- Eight existing live Store smoke checks passed on each of 2.3.0 and 2.4.0. The separate runner `store-connections` command rejected both at its exact 2.1.1 check. A disposable build with that check widened could set up a non-Git Store and unregister it on each version. Other mutations still require verification.
- A duplicate action ID in a preset and the project produced a successful process exit, `state: ready`, and `lifecycleError`. Strict validation and a runner launch preview with simulated provider discovery succeeded. The invalid actions were absent.
- A preset supplied a schema that the runner settings validator required locally. Editing the external folder changed `operationGuidance` without changing the local plan fingerprint.
- A bound checkout under `openspec/.local/` contained uncommitted work invisible to parent Git status. Unbinding left the nested repository on disk. No destructive cleanup was attempted in that experiment.
- These are reproduction targets. They establish gaps on these fixtures only. The local graph predates the Store and model-policy implementation. Use current source and tests for those paths.

### Upstream contracts

Read the [2.3.0 release](https://github.com/Fission-AI/OpenSpec/releases/tag/v2.3.0), [2.4.0 release](https://github.com/Fission-AI/OpenSpec/releases/tag/v2.4.0), [CLI reference](https://openspec.dev/docs/cli), [lifecycle guide](https://openspec.dev/docs/lifecycle-actions), [preset guide](https://openspec.dev/docs/presets) and [Stores guide](https://openspec.dev/docs/stores). Capture contracts against the named versions because online documentation can advance.

| Capability | 2.1.1 baseline | 2.3.0 | 2.4.0 |
|---|---|---|---|
| Existing local planning and shared Stores | Preserve | Verify | Verify |
| Lifecycle instructions and custom action lookup | Unavailable | Probe | Probe |
| Presets and map-form Store pointers | Unavailable | Unavailable | Probe |
| Dedicated checkout binding and update preview `asks` | Unavailable | Unavailable | Probe |

Treat absence, invalid output, an upstream failure and an empty list as different outcomes. Check flags and response shape for the requested operation. An unknown version can still support inspection of proven read contracts. Keep writes restricted to verified contracts. Older OpenSpec versions can silently ignore presets. Check current project declarations before invoking them.

## Shared rules

- Use Node.js 22.13 or newer, strict TypeScript ESM, pnpm, existing YAML and Node test tooling. Keep process and platform handling behind the system/adapter boundary.
- Preserve single-repository, linked v1 and Store-only v2 workflows. The runner's `--store PATH` and upstream `--store ID` are different selectors. Verify canonical absolute roots returned by the CLI. Never infer a Store from a folder name.
- Keep passive dashboard collection, status, history and replay offline. Explicit upstream inspection may populate OpenSpec caches or require credentials. Disclose that on the refresh action. Never install tools, fetch on behalf of a passive view, change global settings, push, or contact an issue tracker in tests.
- No dry-run starts an agent, runs an action, changes a binding, records approval or alters the canonical plan. Preserve existing documented temporary validation and CLI cache effects. Use normal project guards, closed input schemas, exact preview tokens and rereads under lock. Never hold a file lock while waiting for a person or a provider.
- Never expand agent authority through preset instructions. Keep task scope, protected paths, model policy, report-plus-real-exit, required checks, independent review, approval and Git publication boundaries. An upstream action is a request to an authorized session. It is never evaluated as shell text.
- Preserve old records byte-for-byte. Optional fields are absent for unaffected legacy inputs. Unsupported active configurations stop new work with a repair path. Status, evidence, cleanup inspection and recovery remain accessible. Never rewrite historic approval hashes to make an old approval current.

## Planning identity and drift

Use two related identities. Keep the existing file fingerprint for offline Git comparison, task normalization and reconciliation. Add a versioned instruction snapshot and digest for new effective inputs. Bind the digest to approval, assignment, batch and job identities wherever applicable. A legacy record with newly selected presets or actions requires renewed approval or an explicit unmanaged reconciliation. A missing field never implies a verified empty action list for a configured project.

For a selected change use its actual status, metadata and operation responses. The default preset can differ. Preserve ordered project and inherited guidance, schema identity, rules, applicable action text and selection. Include immutable Git source identity or content evidence for a local collection. Exclude clocks, progress counts, checkbox state, temporary roots, credentials and machine paths from portable digests. Normalize only known path fields. Treat free-form text as meaningful. Keep raw instructions in protected snapshots, show summaries and hashes in ordinary UI and reports.

Resolve mutable inputs at explicit preview and recheck before authorizing side effects. Pin instructions for the operation. Changed inputs cannot replace the list during recovery. Historical replay uses captured inputs. Offline observation can report that external freshness is unknown. A Store worker consumes only the approved snapshot and cannot re-resolve a mutable external preset. Preserve existing numbered checkbox task IDs. A schema without a compatible task source needs a diagnostic before execution.

For local folders outside the portable project, support inspection and compare actual content. Require a pinned Git reference or a committed project-contained collection for portable Store execution. Relative folder links must resolve identically in scratch and archive projects. Reject unsupported redirection with remediation. Managed local temporary worktrees must resolve equivalent content or use a reviewed isolated copy for instruction reads. Never silently substitute the primary checkout.

## Action ownership and recovery

The coordinator or planning session receives instructions. It performs work using its own authorized tools, records evidence, and resumes the operation. A command-line caller without an agent receives a structured next step. A dry-run lists actions only. The runner must distinguish invalid configuration, user consent, reported completion and independently verified runner checks.

| Checkpoint | Owner and event |
|---|---|
| Create before / completed | Planning session before creation and immediately after successful creation, before writing proposal artifacts |
| Apply before | Coordinator at a deliberate ready start or resume, before the first implementation edit for that operation |
| Apply completed | Local coordinator after canonical task integration, Store coordinator after canonical task acceptance, shared coordinator after the final tracked milestone |
| Archive before | Authorized coordinator after required approval, before sync or moving the selected change |
| Archive completed | Same coordinator after the verified move for that target. An archive branch can still await delivery |

A batch, task retry or recovery command does not implicitly start another Apply operation. An intentional new Apply session may repeat actions as documented upstream. Key receipts by scope, operation, checkpoint, trigger position and instruction digest. Repeated IDs at distinct checkpoints must remain distinct. For a suggestion stop before later actions or edits, record accept or decline and continue in trigger order. Automatic actions still observe normal permissions. A failed action follows its instruction-specific continuation rule as explicitly recorded by the coordinator. Unknown outcomes require evidence and an explicit decision before repeating. A successful integration or archive move survives a failed follow-up.

Shared coordination histories travel between machines. Persist portable decisions in the coordinator's canonical records with expected-HEAD checks. Keep machine paths, full action text, secrets and provider transcripts out of portable outcome records. Bind component permissions to the active assignment. A coordinator on a second clone must see pending actions or stop on insufficient evidence.

## Store and operator experience

Use dedicated checkouts for planning sessions that request them. Keep the current clone ownership lease and canonical Store authority for execution. A binding never selects a new coordinator, edits a machine map, rewrites a manifest or transfers an active assignment. Protect nested, ignored and unbound repositories during all worktree removal paths. A missing required binding has no shared fallback. An upstream reference can still use its registered checkout.

Make the next action visible through scoped CLI JSON and existing Ink screens. Distinguish project settings, selected preset, provenance, missing skills, stale observations, and unknown capabilities. An upstream update preview is informational even if no prompt is expected. For multi-file preset operations, guide the operator through the original OpenSpec commands and review the resulting changes. Keep automatic provisioning and synchronization outside the first rollout.

## Extensions

1. Offer six runner events after durable transitions. They reuse the action journal and have no power to turn a failed verification into a pass.
2. Explain conflicts using scoped evidence and coverage gaps. Never infer a mandatory dependency from file names or natural language.
3. Reuse model-policy profiles by reference inside execution profiles. Resolve them to concrete settings before review. Avoid a second model-policy interpreter.
4. Enrich existing summaries with stable evidence references. Keep missing coverage visible, distinguish reported from verified facts, and preserve historical narratives by digest.

## Acceptance and rollback

Run focused tests after a build, then `pnpm test` before submission. CLI changes require a JSON or dry-run exercise. Run the named upstream matrix in disposable repositories on Windows and Linux before claiming compatibility on those platforms. Preserve the exact CLI version, command, host, exits, skips, diagnostics and the tested scope. Use [the acceptance matrix](../../ACCEPTANCE_MATRIX.md) and [documented limits](../../DOCUMENTED_LIMITS.md) to avoid overstating coverage.

Deploy readers and diagnostics first. Before opting into presets or dedicated checkouts, update the CLI and refresh upstream skills on every participating machine and CI environment. Refresh runner skills separately. Keep historical runner binaries from writing new-format active state. To roll back, pause new work, finish or inspect transactions with a capable runner, preserve journals and Store branches, and restore compatible configuration in a reviewed commit. Renew affected approvals. Never downgrade an active preset project to a CLI that ignores it or delete evidence to unblock a run.
