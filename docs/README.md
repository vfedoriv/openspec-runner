# openspec-runner documentation

[Delivery summaries and requested presentations](delivery-summary-guide.md) explains automatic completion summaries, narrative enrichment, export and slide-provider setup.

Start with the guide for the workflow you want to use.

| Guide | Audience | Availability |
|---|---|---|
| [Model policy guide](model-policy-guide.md) | Planners choosing task/role tuples | Current v2 and checked examples |
| [User guide](user-guide.md) | People installing the runner and executing changes in one repository | Current CLI |
| [Dashboard guide](dashboard-guide.md) | People monitoring features, sessions, and shared assignments in the terminal | Current CLI |
| [Team workflow](team-workflow.md) | Users, coordinators, and component owners | Roles, approval steps, process diagrams, and status explanations |
| [Team operator reference](team-workflow-reference.md) | Agents and operators running the CLI directly | Command sequences, checked schemas, Git handoffs, and detailed recovery |
| [Linked input builder](examples/linked-feature-inputs.mjs) | Coordinators preparing full manifest/settings/map/scope files | Checked by CLI integration tests |
| [Command reference](../README.md#cli-reference) | Users looking up current command syntax | Current CLI |
| [Configuration reference](../README.md#configuration) | Users configuring tasks, harnesses, checks, and local tooling | Current CLI |
| [Recovery reference](../README.md#recovery-and-plan-changes) | Users recovering an interrupted execution | Current CLI |
| [Documented limits](DOCUMENTED_LIMITS.md) | Operators checking execution and shared coordination boundaries | Current limits and historical evidence scope |
| [Expanded live acceptance](LIVE_ACCEPTANCE_2026-11-04.md) | Maintainers checking real lifecycle evidence | 2026-11-04 results and remaining scope |
| [Startup readiness verification](WORKER_STARTUP_VERIFICATION.md) | Maintainers checking worker dispatch ordering | Fast-child tests and native CLI acceptance |
| [Shared recovery verification](SHARED_RECOVERY_VERIFICATION.md) | Maintainers checking assignment retirement and nested Store archives | Retained evidence, interruption/race tests and exact archive scope |
| [Maintenance priorities](maintenance-priorities.md) | Maintainers choosing the next fixes | Current required gates and deferred work |

## Proposed improvements

The [OpenSpec 2.3 and 2.4 adoption roadmap](superpowers/plans/2026-12-12-openspec-roadmap.md) links the design, feature plans, dependencies and release checks. Its proposed commands and settings describe future work.

## Verification maintenance

- [Dated acceptance evidence](verification/2026-11-21-acceptance.md)
- [Scenario acceptance matrix](ACCEPTANCE_MATRIX.md)
- [Current coverage plan](superpowers/plans/2026-11-20-verification-coverage.md)
- [Model discovery and dashboard assignment evidence](MODEL_DISCOVERY_VERIFICATION.md)

The November 14 mixed checklist was replaced by these documents. Historical
records retain their original measured scope; later evidence is linked where it
supersedes an older pending status.

## Start here

1. Read the [workflow comparison](user-guide.md#choose-a-workflow).
2. [Install and initialize](user-guide.md#install-and-initialize) the runner in a target project.
3. Follow the [managed feature walkthrough](user-guide.md#run-a-managed-feature), or use
   [explicit unmanaged batches](user-guide.md#run-unmanaged-batches).
4. Read [reports and status](user-guide.md#read-status-and-results) before integrating results.
5. For shared Store mode, start with [roles and ownership](team-workflow.md#roles-and-ownership)
   and the [complete team walkthrough](team-workflow.md#complete-team-walkthrough).

## Diagram map

| What you want to understand | Diagram |
|---|---|
| Current managed feature SDLC | [User guide lifecycle](user-guide.md#managed-feature-sdlc) |
| Current task execution and integration | [Task loop](user-guide.md#task-execution-and-integration) |
| Where shared and local resources live | [Repository and machine setup](team-workflow-reference.md#prepare-the-repositories-and-machines) |
| Shared feature SDLC | [Team walkthrough](team-workflow.md#complete-team-walkthrough) |
| How people exchange assignments and results | [Team interaction](team-workflow.md#team-interaction) |
| Full team workflow, decisions, and repair loops | [Team workflow and recovery](team-workflow.md#complete-team-walkthrough) |

## Terms that affect completion

| Term | Meaning |
|---|---|
| Task completed | A worker submitted an implementation result; integration may still be pending. |
| Task integrated | The local runner merged the result, passed checks, and updated its canonical checkbox. |
| Current managed feature completed | The runner reviewed and archived the feature on its retained integration branch. Delivery to the main branch is a separate action. |
| Component accepted | The coordinator accepted an exact component commit for the shared feature. |
| Component merged | The coordinator recorded the reviewed implementation on the declared delivery branch, with merge evidence. |
| Shared feature completed | Every required component PR merged, merged-component verification and review passed, and final approval was recorded. |
| Archive delivered | An archive result reached its canonical branch; a prepared archive branch is still pending delivery. |

For third-party behavior, consult the current [OpenSpec documentation](https://github.com/Fission-AI/OpenSpec/tree/main/docs).
Project-specific behavior is described in this repository's guides and design.

Copilot CLI (`copilot`) and VS Code Copilot (`copilot-vscode`) can execute runner-managed workers. See the [Copilot setup and verification guide](COPILOT_SUPPORT_VERIFICATION.md) for model selection, native hooks, completion evidence, and recovery.

For existing repositories, follow the [managed Store migration guide](store-migration.md) before creating fresh assignments.
