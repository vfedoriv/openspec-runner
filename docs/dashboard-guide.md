# Dashboard guide

Feature and task actions can open saved summaries, refresh them, export evidence,
publish a narrative from JSON, or create a presentation brief. Export and brief
actions show the destination before confirmation and require a new directory.
See the [delivery summary guide](delivery-summary-guide.md).

The console dashboard shows runner progress, blockers, worker sessions, and
shared assignments in your terminal. Use it to inspect evidence and preview
next steps while your coordinating session operates the runner.

Browsing leaves the project unchanged. Selected actions can focus an existing
terminal, run checks and previews, and perform confirmed project setup and
local task and managed feature operations.

## Contents

- [Open the dashboard](#open-the-dashboard)
- [Choose a view](#choose-a-view)
- [View gallery](#view-gallery)
- [Navigate and filter](#navigate-and-filter)
- [Follow a worker session](#follow-a-worker-session)
- [Inspect actions and previews](#inspect-actions-and-previews)
  - [Manage a feature](#manage-a-feature)
- [Choose models and effort](#choose-models-and-effort)
- [Monitor shared assignments](#monitor-shared-assignments)
- [Read progress correctly](#read-progress-correctly)
- [Troubleshooting](#troubleshooting)
- [Store settings](#store-settings-phase-1) · [Screen examples](#store-settings-screen-examples)
  - [Planning & Models](#planning--models)
  - [Manual terminal checklist](#manual-terminal-checklist)
  - [OpenSpec configuration and supplements](#openspec-project-configuration-and-planning-supplements)
  - [Change execution settings](#change-execution-settings)
  - [Coordination manifest drafts](#coordination-manifest-drafts-in-store-settings)
- [Machine Store connections](#machine-store-connections)
- [Settings precedence and compatibility](#settings-precedence-and-compatibility)
- [OpenSpec health](#openspec-health)
- [Local actions and preset review](#local-lifecycle-declarations-and-preset-review)
- [Preview an execution template](#preview-an-execution-template)

## Open the dashboard

Use Linux, macOS, WSL, or native Windows with Node.js 22.13 or newer. Native
Windows supports Git, Worktrunk, and Orca worktrees plus manual, Herdr, and
Orca terminals; run returned commands in PowerShell 7. Windows Codex and Claude
delegation requires [verified NTFS context protection](windows-delegation-guide.md).
Follow the
[installation guide](../README.md#install-into-a-target-project) first if the
runner is not available. From the target project's Git repository:

```sh
cd /path/to/target-project
openspec-runner dashboard
```

To concentrate on one local OpenSpec change and its associated imported assignments:

```sh
openspec-runner dashboard --change user-auth
```

The interactive display requires both terminal input and terminal output. It
refreshes every two seconds; press `r` to request a refresh sooner. Press `?`
for help and `q` or Ctrl-C to exit.

For a single snapshot, or output to a file:

```sh
openspec-runner dashboard --once
openspec-runner dashboard --json --change user-auth > dashboard.json
```

`--once` prints plain text. `--json` emits one version-1 JSON snapshot. Without
a terminal on both input and output, the default is a single plain snapshot,
so piping the command does not start the interactive display.

Open a local feature's details to see suggested launch previews, integration
candidates, and the first blocker. The same guidance appears in `--once` and
under `nextAction` in `--json`. Run the displayed commands from your coordinating
session after inspecting the current evidence.

With `--once`, look for the change name and its indented task rows.

```text
Repository: /work/app
Features: 1  Tasks: 4  Sessions: 2
user-auth: implementing (1/4 tasks satisfied)
  …
  1.3: ready
  1.4: Dependency 1.2 is not integrated or satisfied
```

Run without `--once` in a terminal to select those rows and open details.

## Choose a view

**First run** on Overview shows the next setup step. Press Enter to choose a
harness for project setup, create starter settings for a numbered task list,
or validate the current plan. Setup and file creation require confirmation.
A successful validation clears its prompt for that plan during the current
dashboard session. If a check fails, its output stays available to inspect.

On a fresh checkout, the selected row can be the setup step itself.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ [Overview] │ Attention │ Features │ Sessions │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 0/0 · slots 0/unknown · attention 0 · list                                             │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ▸ First run · Set up the project (choose a harness)                                          │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ Tab Enter / r ? q · a actions · g project                                                 │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Enter opens the harness choices. Escape backs out before setup.

Overview puts **Needs you** items first, including conflicts, failed attempts,
approvals, and ready integrations. Press Enter to inspect the evidence or open
the indicated review flow. Writes still require confirmation. Accepted reports
that are waiting for worker exit evidence appear under **In progress**.

Use the left and right arrow keys to move between seven views.

| View | Use it to |
|---|---|
| Overview | Check feature progress, current sessions, task counts, occupied slots, and the attention count. |
| Attention | Find blockers, missing evidence, and data collection errors that need investigation. |
| Features | Inspect local task dependencies, readiness, execution settings, and managed lifecycle evidence, alongside shared feature summaries when available. |
| Sessions | Inspect implementation, review, and repair attempts, process observations, reports, session identities, saved terminals, and activity. |
| Assignments | Inspect component owners, coordination revisions, and assignment, submission, acceptance, and delivery evidence. |
| Planning | Inspect model policy, edit guidance, and assign task and role settings. |
| Store | Edit explicit Store scopes, review exact previews, and manage independent THIS MACHINE connections. |

A useful routine is to start in Overview, inspect Attention, then open the
relevant task in Features or attempt in Sessions. Use Assignments when the work
belongs to a shared Store workflow.

## View gallery

Jump to [Overview](#overview), [Attention](#attention), [Features](#features),
[Sessions](#sessions), [Assignments](#assignments), [Planning](#planning) or [Store](#store).

The screens use fictional data. Gallery frames are 96 columns wide and 18 rows
high, or 22 rows for Store. Every interactive example uses the dashboard frame.
Plain CLI output has no border. IDs and timestamps are shortened, and an
ellipsis marks omitted text.
Borders and padding are produced by the same layout function used by the UI.
The dashboard shows one pane at a time; details and activity replace the list
when opened.

The local example is a managed `user-auth` change with four tasks. Task `1.1`
is integrated, attempt `a02` for `1.2` reported a blocker and exited, `1.3` is
ready, and `1.4` depends on `1.2`. No workers currently occupy the two available
slots. The Assignments example adds a shared Store context; the later activity
example shows a new retry of the blocked task.

### Overview

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ [Overview] │ Attention │ Features │ Sessions │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · list                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ▸ Needs you · user-auth · Inspect blocked implementation attempt a02                         │
│   Needs you · user-auth · Preview launch for tasks 1.3                                       │
│   a01 · implementation · phase integrated · process exited · report completed                │
│   a02 · implementation · phase blocked · process exited · report blocked                     │
│   user-auth · implementing · 1/4 tasks satisfied                                             │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ Tab Enter / r ? q · a actions · g project                                                 │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

The header separates satisfied tasks, occupied slots, and attention items. A
blocked attempt can coexist with an `implementing` feature phase. Press `→`
to inspect Attention, or select a row with `↑`/`↓` and press Enter for evidence.

### Attention

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ [Attention] │ Features │ Sessions │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · list                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ▸ Attempt a02 is blocked                                                                     │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ Tab Enter / r ? q · a actions · g project                                                 │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Select the blocker and press Enter to inspect the associated attempt. Attention
also shows collection errors and approval or recovery gates when present. Its
count does not count every task waiting on a dependency.

### Features

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ [Features] │ Sessions │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · list                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├─────────┬───────────────────────────────────┬────────────────────────────────────────────────┤
│ Task    │ Description                       │ State / reason                                 │
├─────────┼───────────────────────────────────┼────────────────────────────────────────────────┤
│   1.1   │ Add login endpoint                │ Task is already satisfied                      │
│   1.2   │ Add token validation              │ Existing attempt is blocked; select explicit … │
│ ▸ 1.3   │ Add login form                    │ Ready                                          │
│   1.4   │ Add integration tests             │ Dependency 1.2 is not integrated or satisfied  │
│         │ user-auth                         │ implementing · 1/4 tasks satisfied             │
├─────────┴───────────────────────────────────┴────────────────────────────────────────────────┤
│ ↑↓ Tab Enter / r ? q · a actions · g project                                                 │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Task `1.3` can be considered for launch while `1.4` waits for integration of its
dependency. Press Enter on a task to read its settings and dependency evidence,
or `a` to inspect its available actions. Task rows and the feature summary are
sorted by name; the feature summary occupies its own table row. The `▸` marker
identifies the selection. Each column truncates independently so its vertical
dividers stay aligned.

### Sessions

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ [Sessions] │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · list                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:codex o:all c:false v:false z:name                                                 │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│   a01 · implementation · phase integrated · process exited · report completed                │
│ ▸ a02 · implementation · phase blocked · process exited · report blocked                     │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ Tab Enter / r ? q · a actions · g project                                                 │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Here `h`, `codex`, Enter has narrowed the list to Codex attempts. The runner
phase, observed process state, and report outcome are separate fields. Press
Enter for details, then Enter again for activity; use `v` to include older
attempts after a retry. To clear the harness filter, press `h`, select **Any**, then press Enter.

### Assignments

This example extends the scenario with an imported `auth-api` component owned
by `alex`. Its local import binding is ready; that does not establish acceptance
or delivery. Supply `--store` and `--map` to inspect current locally available
shared authority, as described in [Monitor shared assignments](#monitor-shared-assignments).

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ Sessions │ [Assignments] │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · list                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:alex c:false v:false z:name                                                  │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ▸ auth-api · owner alex · ready                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ Tab Enter / r ? q · a actions · g project                                                 │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Use `o`, `alex`, Enter to select this owner's work, then Enter on the assignment
to inspect its pinned revision and available status evidence. Clear the owner
filter with `o`, Enter before returning to other work.

### Planning

Press `5` for **Task & role assignments**. Here the local project and Codex
are selected. The filled circle marks the active section. The `>` marks the
row that Enter will open.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ [Planning] Planning & Models                                                                 │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Local project · codex · current                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Task & role assignments                                                                      │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│   ○ 4 Profiles & mappings                                                                    │
│   ● 5 Task & role assignments                                                                │
│ > Change: user-auth                                                                          │
│   Task type filter: all                                                                      │
│   Select all unfinished visible tasks (0 selected)                                           │
│   Bulk apply complete profile tuple · model + effort + context                               │
│   Implementation harness (change-wide)                                                       │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ Enter · 1–5 sections · s scope · h harness                                                │
│ ←→ tabs · r persisted refresh · Esc back · q quit                                            │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Press Enter on **Change** to pick a different change. Check the selection
count before applying a profile. Here it is zero, so select tasks first.
See [Planning & Models](#planning--models) for the policy and guidance controls.

### Store

<a id="store-settings-screen-examples"></a>

These **illustrative terminal frames** use the shared dashboard renderer at 96 columns.
They are fixture examples, not screenshots or evidence of a physical terminal run.
Paths, values, feature names and registry observations are disposable examples.
Select **Store** with ←/→; `g` → **Store settings** opens the same view.
The Store tab stays selected through scope, editor, preview and THIS MACHINE.

Without an explicit Store selection, this view shows **No Store selected** and
`--store PATH` onboarding (`--map PATH` is optional). It does not initialize or infer a Store.
Press `m` to open the independent machine connection form.

#### Scope picker

Choose a shared or component scope; missing files carry an inspect-only reason.
An explicit machine map appears only when selected.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ Sessions │ Assignments │ Planning │ [Store]                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Store settings · scope                                                                       │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ E:\demo\store                                                                                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ > shared · runner · E:\demo\store\openspec\runner.yaml                                       │
│   api · runner · E:\demo\store\components\api\openspec\runner.yaml                           │
│   api · Change demo · execution · E:\demo\store\components\api\openspec\changes\demo\execut… │
│   shared · openspec · E:\demo\store\openspec\config.yaml                                     │
│   shared · metadata · E:\demo\store\.openspec-store\store.yaml                               │
│   shared · machine-map · E:\demo\machine-map.json                                            │
│   Feature product · coordination · E:\demo\store\runner\features\product\manifest.yaml       │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ o OpenSpec health · ↑↓ Enter · p Planning & Models · m machine                               │
│ ←→ views · r refresh · q exit · m THIS MACHINE · i pinned evidence                           │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

#### Runner editor

Select the component runner and Parallel workers, then Enter. Type `2` and Enter
to stage a draft; source and current effective values remain separate in the field list.
Literal text, including `q`, belongs to the editor; arrows select choices or move
the multiline cursor. Escape returns through fields to scopes.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ Sessions │ Assignments │ Planning │ [Store]                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Store settings · edit                                                                        │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ E:\demo\store\components\api\openspec\runner.yaml                                            │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Parallel workers                                                                             │
│ Value: 2                                                                                     │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Type · ↑↓ choose · Enter · Esc back                                                          │
│ Type value · ↑↓ choose · Enter stage · Esc cancel                                            │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

#### Exact preview

Press `p` from fields. Scroll to inspect every wrapped diff and impact line.
Blockers remove confirmation. Enter saves only the reviewed file after revalidation;
commit, reapproval, retirement and replacement import remain separate lifecycle steps.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ Sessions │ Assignments │ Planning │ [Store]                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Store settings · preview                                                                     │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ E:\demo\store\components\api\openspec\runner.yaml                                            │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ E:\demo\store\components\api\openspec\runner.yaml                                            │
│ - maxParallel: 4                                                                             │
│ + maxParallel: 2                                                                             │
│ Feature product · api · demo                                                                 │
│ Commit required                                                                              │
│ Reapproval required                                                                          │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ scroll · Enter save · Esc cancel                                                          │
│ ↑↓ scroll · Enter confirm exact preview · Esc cancel                                         │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

#### THIS MACHINE

From scopes, `m` opens the independent registry form. Enter on kind cycles
register → setup → unregister → default-store → bind → unbind. Other fields edit literal values;
`p` previews the command and effects, then Enter confirms that exact fresh preview.
Blank default Store ID clears the default. Setup adds remote and explicit Git
initialization consent. Registry/default changes affect this machine.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ Sessions │ Assignments │ Planning │ [Store]                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ THIS MACHINE · Store connections                                                             │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Independent machine registry · explicit preview before apply                                 │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Registered: team → E:\demo\store                                                             │
│ Default Store: team                                                                          │
│ Doctor: {}                                                                                   │
│ Other global preferences: inspect only via openspec config list --json                       │
│ > kind: register                                                                             │
│   id: team                                                                                   │
│   path: E:\demo\store                                                                        │
│   Create identity metadata if missing: false                                                 │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ fields · Enter · p preview · Esc                                                          │
│ Esc returns to Store scope · r refresh (form)                                                │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

## Navigate and filter

The first five views have a list and a details pane. Planning and Store have their own navigation. Session rows also have an activity pane.
The header identifies the current pane. Unicode borders separate navigation,
progress, filters, content, and keyboard hints. Features uses a task table when
there is enough room. Terminals narrower than 70 columns or shorter than 18 rows
use a compact bordered list with fewer header and footer lines.

At 60 columns and 12 rows, the [Features table](#features) becomes a list.
Press Enter on a clipped row to inspect its details. Widen the terminal
if the reason still runs past the edge.

```text
┌──────────────────────────────────────────────────────────┐
│ Features / list · ←/→                                    │
│ Tasks 1/4 · slots 0/2 · attention 1 · list               │
│ / s:all h:all o:all c:false v:false z:name               │
├──────────────────────────────────────────────────────────┤
│   1.1 Add login endpoint · Task is already satisfied     │
│   1.2 Add token validation · Existing attempt is blocke… │
│ ▸ 1.3 Add login form · ready                             │
├──────────────────────────────────────────────────────────┤
│ ↑↓ Tab Enter / r ? q · a actions · g project             │
└──────────────────────────────────────────────────────────┘
```

1. Select a row with the up and down arrows.
2. Press Enter to open details. For a session, press Enter again to open activity.
3. Use Tab to cycle through the available panes.
4. Use the up and down arrows to scroll the focused details or activity pane.
5. Press Escape to return to the list, close help or actions, or cancel an action.

| Key | Effect |
|---|---|
| `/`, text, Enter | Search visible row labels; in the activity pane, search loaded activity instead. |
| `s` | Open the status picker. |
| `h` | Open the harness picker. |
| `o` | Open the owner picker. |
| `0` | Reset filters, sorting, and visibility switches in the current view. |
| `c` | Include or hide completed work. |
| `v` | Include or hide older session attempts. |
| `z` | Switch between name and attention sorting. |
| `r` | Refresh observations. |
| `?` | Toggle help. |
| `q` / Ctrl-C | Exit. |

Type to search picker choices, use the arrows to select one, and press Enter
to apply it. Counts show how many rows each choice would display. Choose
**Any** to clear that filter, or press Escape to cancel. Each view remembers
its own filters and selection for the current dashboard session.

In Sessions, press `s` and move down to **blocked**.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ [Sessions] │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · list                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Filter by status · type to search                                                            │
│   Any (2) · current                                                                          │
│ ▸ blocked (1)                                                                                │
│   integrated (1)                                                                             │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ choose · Enter apply · Esc cancel                                                         │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

**Any** is still active. Enter applies the highlighted choice. The filter
line changes to `s:blocked` and only attempt `a02` remains. Press `0` to
restore both rows before following a retry.

Completed work and older attempts are hidden by default. If a finished feature
or earlier attempt seems missing, toggle `c` or `v` before investigating further.

## Follow a worker session

Open Sessions, select an attempt, and press Enter twice to reach its activity.
The details pane contains the saved attempt and report evidence; the activity
pane helps you understand what the worker is doing.

On the first Enter, compare the session details with the selected list row.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ [Sessions] │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · details                                                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Requested model: demo-code                                                                   │
│ …                                                                                            │
│ Phase: blocked                                                                               │
│ Report Outcome: blocked                                                                      │
│ Process: exited                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ Tab Enter / r ? q · a actions · g project                                                 │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

The process exited and the report describes a blocker. Reading the log can
help explain the blocker. It cannot restart this attempt.

After the blocker has been addressed and task `1.2` explicitly retried outside
the dashboard, its new attempt `a03` might show activity like this:

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ [Sessions] │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 1/2 · attention 1 · activity                                               │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ 14:21:03 message [codex/a03] Checking token validation requirements                          │
│ 14:21:05 command [codex/a03] Read src/auth/token.ts                                          │
│ 14:21:12 file-change [codex/a03] Updated src/auth/token.ts                                   │
│ 14:21:18 command [codex/a03] Run authentication checks                                       │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ normalized · PAUSED — f resume · w raw p pause b older x expand                              │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

This example is paused after scrolling. Press `f` to follow the newest output,
`w` to compare the raw log, or Escape to return to the session list. The progress
counter remains `1/4` while the worker edits files; only integration satisfies
the task. The attention count can still include the older blocked attempt even
when the session list hides it.

Activity follows new output by default. Use these controls while reading:

| Key | Effect |
|---|---|
| Up/down arrows | Scroll activity and pause following. |
| `p` | Toggle following on or off. |
| `f` | Resume following at the newest activity. |
| `b` | Load an older page and pause following. |
| `x` | Expand or collapse activity text; pauses following. |
| `w` | Switch between normalized activity and the original raw log. |
| `/`, text, Enter | Search the activity currently loaded. |

Normalized activity prefers the runner's `.activity.jsonl` sidecar and falls
back to existing logs. Raw mode reads the original worker log. Older sessions
may have only the original log, and an attempt may have no recorded log at all.

History is paged and bounded: the reader retains up to 1,000 entries for the
selected session. Search applies to loaded entries, so use `b` to inspect older
history. Long records can be truncated, and terminal control sequences are
stripped. Consult saved logs and authoritative reports when the visible activity
does not contain enough evidence.

Quiet output does not establish that a worker stopped. Likewise, a successful
harness turn does not complete a runner task. Check the process observation,
report, and integration evidence in details before deciding what to do next.

Recovery guidance pairs the attempt and saved log with any missing worker exit
or stop evidence. For an interrupted merge, it shows the integration worktree.
Resolve and stage conflicts there before using the displayed continue command.
The same entries are available in the CLI's status JSON.

## Inspect actions and previews

Use **Open integration worktree** on a feature or recovery item, or open the
saved attempt's worktree or log from Sessions. Task rows use the latest saved
attempt. Each path also has a **Copy** action. In a remote terminal or when a
desktop helper is unavailable, the result shows the path for manual selection.
The dashboard checks the current saved target before opening or copying it.

On a local feature row, choose **View timeline** from the action menu. Use the
arrow keys to browse milestones and Enter to open the selected evidence.
Escape returns to the timeline and then to the original view. Use `r` to
refresh while keeping the selected milestone. The timeline includes older
attempts and labels events whose times were never recorded as **Undated**.

For example, the timeline can show a report and an exit as separate events.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ [Features] │ Sessions │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · list                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Timeline · user-auth                                                                         │
│   14:12:09 · Worker exit recorded · Task 1.2 · a02                                           │
│   …                                                                                          │
│   Undated · Task 1.2 attempt recorded · a02                                                  │
│ ▸ Undated · Report accepted (blocked) · Task 1.2 · a02                                       │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ browse · Enter evidence · Esc back · r refresh                                            │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Press Enter to read the blocked report for `a02`. The exit has a timestamp,
but the report has no recorded time on this timeline.

Press `g` for project actions, including when the dashboard has no rows. You
can check the project, list models for the default harness, read harness
planning guidance, or set up the project for a selected harness. Setup shows
the checkout and the skill files it can install or refresh before you confirm.

A local change with a numbered task list and missing `execution.yaml` shows a
blocker in Features. Open its row actions to preview starter settings or create
the file. Press Enter on the review screen to apply the change or Escape to
cancel. After reviewing and editing the file, use **Validate change** to run
OpenSpec validation. **View saved summary** opens an existing local summary.

Select a feature, task, session, or assignment and press `a`. Use the up and down
arrows to choose an action and Enter to select it. Unavailable entries explain
their reason. Escape closes the menu or cancels a running action.

For the ready task `1.3` in the Features example, scroll to **Preview launch** in the menu:

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ [Features] │ Sessions │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · list                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│   Publish summary narrative                                                                  │
│   Display summary inspection command                                                         │
│   Display summary refresh command                                                            │
│   Display summary export command                                                             │
│   Open integration worktree                                                                  │
│   Copy integration worktree path                                                             │
│ ▸ Preview launch (select exact tasks and settings)                                           │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ Tab Enter / r ? q · a actions · g project                                                 │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Press Enter on **Preview launch** to review the prefilled task `1.3` and inspect a dry run.
If you scroll down in the menu instead, the retry row explains why it is unavailable.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ [Features] │ Sessions │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · list                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│   Display summary refresh command                                                            │
│   Display summary export command                                                             │
│   Open integration worktree                                                                  │
│   Copy integration worktree path                                                             │
│   Preview launch (select exact tasks and settings)                                           │
│   Display launch command                                                                     │
│ ▸ Preview retry (select this task) — unavailable: Retry requires an unsuccessful attempt     │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ Tab Enter / r ? q · a actions · g project                                                 │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Press Escape to close the menu.

The actions depend on the selected row:

| Action | Result |
|---|---|
| Inspect evidence | Shows the selected item's recorded details. |
| View saved attempt diff | Shows the attempt's diff when its saved worktree and base are available. |
| Focus saved terminal | Focuses an eligible existing terminal in the matching backend context. It does not create or resume a session. |
| Preview launch or retry | Runs a supported CLI dry run after you enter the exact task IDs and any required settings. |
| Launch or retry | Reviews the resolved batch and requires confirmation before starting workers. |
| Recover preparation | Continues the selected interrupted attempt. Setup commands may run again. |
| Integrate selected tasks | Reviews exact task and attempt IDs before integration. Continue and abort are separate actions on a pending transaction. |
| Reconcile committed plan | Reviews the recorded integration head and the current plan before applying committed edits. |
| Inspect and clean this attempt | Reviews one saved worktree and terminal before removal. Branches and reports are retained. |
| Preview review or repair | Uses approved managed settings and retains coordination authority checks. |
| Display command | Shows a CLI command for you or your coordinating session to review and run outside the dashboard. |

For a launch preview:

1. Select a local feature or ready task in Features and open `a`.
2. Choose **Preview suggested batch** when available. Press Enter to accept the
   IDs, edit them, or press Ctrl+U to clear the field and enter your own. If the
   menu shows **Preview launch**, enter the task IDs when the field is blank.
   Select a feature row for a batch or a task row to preview that task alone.
3. For an unmanaged change, answer the model and effort prompts. If the plan
   inherits settings, leave the fields blank to use the runner's available
   defaults, or choose a model and effort. Explicit
   settings already recorded in the plan can be used without overrides.
4. Read the preview output in details and scroll with the arrow keys.

For task `1.3`, compare the task ID and resolved settings before pressing `l`.
This excerpt shows the preview and its keyboard hint.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ [Features] │ Sessions │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · details                                                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ …                                                                                            │
│     "task": "1.3",                                                                           │
│     "settings": {                                                                            │
│       …                                                                                      │
│       "model": "demo-code",                                                                  │
│       "effort": "medium"                                                                     │
│     }                                                                                        │
│ …                                                                                            │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ l review launch/retry · Esc back                                                             │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

The slot count is still zero. Escape returns without starting a worker.

A managed preview uses the approved settings without overrides. A retry targets
exactly the selected task and requires a stopped unsuccessful attempt. Executable
previews use `--dry-run --json`, have a 30-second timeout, and limit output to
1 MiB. For unmanaged changes, leave the harness and base fields blank to use
the defaults, or enter explicit overrides. After a successful launch or retry
preview, press `l` to review the operation. Confirm with Enter or cancel with
Escape. The runner checks the reviewed state and resolved settings again
before reserving attempts. For manual sessions, use the returned worker command
or open the saved session's actions to inspect its worker or resume command.

If integration stops on a conflict, use the reported worktree to resolve it,
then select **Continue integration** or **Abort integration** on the feature
row. Automatic cleanup can run during integration when configured. To review
cleanup separately, inspect candidates from Features, then confirm the exact
attempt from Sessions. Cleanup inspection can acquire a runner lock.
Review displayed commands and replace placeholders or supply required arguments
using the [CLI reference](../README.md#cli-reference).

### Manage a feature

Open the feature's row actions to **Start managed feature** or **Adopt existing
work**. After registration, **Check plan for approval** asks for an existing
settings JSON file. It runs OpenSpec validation and shows the plan fingerprint,
base, resolved settings, and repair limit before you confirm. If the file or
feature state changes, run the check again.

On a managed feature, open details to compare the approved roles before dispatch.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ [Features] │ Sessions │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · details                                                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Approved implementation model: demo-code · effort medium                                     │
│ Approved review model: demo-review · effort high                                             │
│ Approved repair model: demo-code · effort high                                               │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ Tab Enter / r ? q · a actions · g project                                                 │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Here repair uses the same model as implementation with a higher effort.
If these settings need to change, return to plan approval before starting a job.

Use **Start review** and **Start repair** on the feature row. Their review
screens show the approved role settings and repair round before dispatch.
Select a job in Sessions to inspect its report, integrate a completed repair,
or record a stopped job. An interrupted repair integration has separate
continue and abort actions on the feature row.

Use **Run final checks** to inspect the integration head, review findings,
and intended archival scope. Final checks can write to the integration worktree,
and approval reruns them. After final approval, choose **Archive** separately.
If archival was interrupted, use **Resume archive**. Delegated changes retain
their existing coordinator approval and archive requirements.

## Choose models and effort

Open Project actions with `g` and choose **Models** to start with the project
default harness, or choose **Browse models** for a specific harness.
In the Models panel, type to search by selector or display name, use the
left and right arrows to switch harnesses, and use the up and down arrows
to scroll. Press Ctrl+R to refresh and Escape to return.
Codex lists its visible models and their advertised effort levels. Copilot CLI
queries its catalog through the optional Copilot SDK. An account that exposes
only Copilot Fusion can return a single `auto` entry. Compatible Claude Code
versions report model selectors and advertised effort levels during CLI
initialization. The dashboard shows example aliases if that query fails.
Use a selector from the authenticated Copilot CLI or VS Code model
picker when discovery is unavailable.

For example, typing `demo` in Models narrows this fictional catalog.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ [Overview] │ Attention │ Features │ Sessions │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · list                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Models · codex · Search: demo                                                                │
│ demo-code · discovered · effort low, medium, high · default medium                           │
│ demo-review · saved · Absent from returned results                                           │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ←→ harness · ↑↓ scroll · type to search · Ctrl+R refresh · Esc back                          │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

The catalog advertises three efforts for `demo-code`. The saved selector
`demo-review` was absent from this response. Refresh before relying on it.

In a model or effort field, type a value or use the arrow keys to select a
catalog match. Press Ctrl+R to refresh the choices. Recent results are reused
within this dashboard session, and a failed refresh labels retained results
as cached. In unmanaged launch and retry forms, choose the harness first
or leave it blank to use the plan's harness. Preview the effective settings
for each task before launching.

From a task, choose **Edit model and effort**. From a feature, choose **Assign
models to tasks** and enter the exact task IDs. Leave a field blank to keep
its value, or type `:inherit` to remove the override. Review the proposed
changes before confirming. If `execution.yaml` is missing, confirmation
creates it from the starter settings with your selected assignments. Commit
the updated `execution.yaml`. If execution
already exists, reconcile the committed plan. Reconciliation marks all
unintegrated attempts stale. Managed features also require plan reapproval.

After approval, press Enter on task `1.3` in Features to check what it inherited.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ [Features] │ Sessions │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · details                                                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Configured model: Inherit                                                                    │
│ Configured effort: Inherit                                                                   │
│ Approved model: demo-code · effort medium                                                    │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ Tab Enter / r ? q · a actions · g project                                                 │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Both task overrides are absent. The approval records the resolved model
and effort for this task.

Choose **Choose model settings for approval** on a managed feature to enter
implementation, review, and repair settings in the dashboard. The existing
approval check shows the previous and proposed settings for each task, including
which models come from the implementation default. Enter an explicit effort for
Codex. Leave Claude effort blank to use its CLI default where the task has no
effort override. The preview also displays the form JSON for reuse with
`feature approve --file`. Press `y` on the confirmation preview to copy
the reviewed JSON. If the clipboard is unavailable, select it in the preview.

## Monitor shared assignments

With a Store and map selected, use shared feature actions to inspect Store
status or an exact record, import a receipt, or accept a submission by ID.
Use assignment actions to inspect or import the selected assignment, inspect
the local binding, export a component receipt, or retire the local assignment.
Optional resource, provider, and asset files can be left blank.

Review the Store revision, owner, inputs, and destination before confirming a
handoff. The dashboard checks local Store history again before applying it.
After a failed receipt export or acceptance, confirm again to retry with the
same operation ID if the reviewed inputs still match. Advanced coordinator
operations remain available through the contextual CLI commands.

To include shared Store authority, supply both a local Store checkout and a
machine map:

```sh
openspec-runner dashboard --store ../coordination-store --map ./repositories.yaml
```

Both paths resolve from the current directory. The map must match the repository
identities; see the [team operator reference](team-workflow-reference.md) for
Store and map setup.

With these options, the dashboard inspects locally available committed manifests
and authoritative branch/history status, including shared components associated
with the current repository. It does not fetch or pull Store updates, and it
does not monitor workers running in other repositories.

Select `auth-api` in Assignments and press Enter. Scroll past the binding to compare revisions.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ Sessions │ [Assignments] │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · details                                                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Component Id: auth-api                                                                       │
│ …                                                                                            │
│ Owner: alex                                                                                  │
│ Assignment Id: assign-07                                                                     │
│ …                                                                                            │
│ Imported Revision: 8fa132b                                                                   │
│ Inspected Revision: 94c20de                                                                  │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ Tab Enter / r ? q · a actions · g project                                                 │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

The import was pinned at `8fa132b`. The dashboard inspected a later local
Store revision, `94c20de`. Check the assignment ID and status there before
a handoff. A different revision alone does not establish revocation.

Without a Store, imported assignments show their pinned revision. That is useful
local evidence, but it does not establish current shared authority. Use Assignments
to inspect the revision and ownership before acting on a delegated component.

## Read progress correctly

These states describe different milestones:

| State | What it means |
|---|---|
| Task completed | The worker submitted an implementation result; integration may still be pending. |
| Task integrated | The runner merged the result, passed checks, and updated the canonical checkbox. |
| Managed feature completed | Review and archival finished on the retained integration branch; delivery to the main branch remains separate. |
| Component accepted | The coordinator accepted an exact component commit. |
| Component delivered | Delivery evidence was recorded for the shared component; acceptance alone does not establish delivery. |

Suppose retry `a03` succeeds. Compare Overview before and after integration.

**Before integration**

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ [Overview] │ Attention │ Features │ Sessions │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · list                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ▸ Needs you · user-auth · Integrate tasks 1.2                                                │
│   a03 · implementation · phase completed · process exited · report completed                 │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ Tab Enter / r ? q · a actions · g project                                                 │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

**After integration**

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ [Overview] │ Attention │ Features │ Sessions │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 2/4 · slots 0/2 · attention 1 · list                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ▸ a03 · implementation · phase integrated · process exited · report completed                │
│   user-auth · implementing · 2/4 tasks satisfied                                             │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ Tab Enter / r ? q · a actions · g project                                                 │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

The report stays `completed` in both snapshots. The phase changes to
`integrated` and the satisfied count increases. Check Features again to see
whether task `1.4` now meets all its prerequisites. The older blocker on
`a02` still contributes to the attention count.

If a source cannot be read after a successful observation, the dashboard retains
that observation marked **STALE**, with its original collection time. Stale tasks
are not ready; process and terminal observations become unknown. Investigate the
error in Attention, correct the underlying access or data problem, and refresh.
Browsing does not recover, migrate, or rewrite the underlying state.

## Troubleshooting

If a Sessions search looks empty, read the filter line first.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ [Sessions] │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · list                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ /a03 s:blocked h:all o:all c:false v:false z:name                                            │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ No matching rows · 0 reset                                                                   │
│ c show completed · v show older attempts                                                     │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ Tab Enter / r ? q · a actions · g project                                                 │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Here `a03` has already integrated. The `blocked` filter excludes it. Press
`0` and search again for `a03`.

| Symptom | What to check |
|---|---|
| The command prints text and exits | Both input and output must be terminals for interactive mode. Remove pipes/redirection and omit `--once` or `--json`. |
| No matching work | Clear search and exact filters; toggle `c` for completed work and `v` for older attempts. Check `--change` and the current repository. |
| Activity appears frozen | Look for `PAUSED`; press `f` to follow newest activity, then check process and report evidence if output remains quiet. |
| Activity is missing or incomplete | Try `w` for the raw log and `b` for older pages. Check details for a saved log path and activity errors. |
| Terminal focus is unavailable | Read the action's reason. Finished or ambiguous sessions, missing worktrees, and mismatched backend context cannot be focused. |
| A row is stale or reports unknown process state | Inspect Attention and the collection error, restore access to the source, and press `r`. |
| Shared options are rejected | Supply `--store` and `--map` together and check their paths and repository identities. |
| Lines are cut off | Widen the terminal. Narrow or short terminals use a compact bordered list and truncate displayed lines. Use `--json` for a full snapshot of collected evidence. |
| A preview is rejected | Read its blocker, check exact task IDs and approved settings, and inspect current CLI status before retrying. |

A collection failure looks different from a filter that matches no rows.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ [Features] │ Sessions │ Assignments │ Planning │ Store                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Tasks 1/4 · slots 0/2 · attention 1 · list                                                   │
│ STALE local:user-auth: Permission denied                                                     │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ / s:all h:all o:all c:false v:false z:name                                                   │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Timeline · user-auth · STALE · observed 14:12:09                                             │
│ ▸ 14:12:09 · Worker exit recorded · Task 1.2 · a02                                           │
│   …                                                                                          │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ browse · Enter evidence · Esc back · r refresh                                            │
│ s status h harness o owner c completed v older z sort · 0 reset · ←→ views                   │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

The timeline time belongs to the last successful observation. Restore access
and refresh with `r` before acting on that evidence.

For execution problems after leaving the dashboard, use the
[recovery reference](../README.md#recovery-and-plan-changes) and
[CLI troubleshooting](../README.md#troubleshooting). To return to the documentation
index, see [all guides](README.md).

Copilot CLI (`copilot`) and VS Code Copilot (`copilot-vscode`) can execute runner-managed workers. See the [Copilot setup and verification guide](COPILOT_SUPPORT_VERIFICATION.md) for model selection, native hooks, completion evidence, and recovery.

## Store settings (phase 1)

See the [scope picker](#scope-picker) for an example of the available files.

Open `openspec-runner dashboard --store /absolute/Store` from a code repository,
then select the **Store** tab (or press `g` and choose **Store settings**). A manifest, machine map, task, or
code-local `openspec/` directory is not required. Opening this panel never
initializes a project. Missing runner files show a separate initialization
command.

Choose the shared project or an explicit component scope. The panel shows the
absolute target path and referencing features. Runner fields show saved values
separately from their current effective defaults. Arrow keys select a field;
Enter edits it. Integer fields validate bounds; enum fields use arrows. Model
fields support typed selectors and lazy, scope-specific catalogs, including saved
selectors absent from partial catalogs. `session` remains available only where
the runner adapter supports it. Unconfigured harnesses and unsupported adapter
policies remain disabled with a reason. Effort has no runner-default setting;
change execution and coordination forms provide harness/model-aware effort
controls, with typed opaque fallback when discovery imposes no restriction.
Unsupported effort can be cleared with `d`.

After editing **Parallel workers** in the [runner editor](#runner-editor), return to the field list.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ Sessions │ Assignments │ Planning │ [Store]                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Store settings · fields                                                                      │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ E:\demo\store\components\api\openspec\runner.yaml                                            │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│   Default harness: "codex" · current effective "codex"                                       │
│ > Parallel workers: 2 · current effective 4                                                  │
│   Worktrees: "git" · current effective "git"                                                 │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ fields · Enter edit · Esc back                                                            │
│ ↑↓ field · Enter edit · d restore default · p preview · a separate approval/roles · n artif… │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

The draft requests two workers. Four is still in effect. Press `p` to
[compare the diff and affected feature](#exact-preview) before saving.

For tool lists and command arrays, Enter opens an item/argument editor. `n` adds
a row, `a` adds a command argument, `x` removes a row, `z` removes an argument,
and `s` stages the collection. Enter edits the selected cell; Escape cancels.
Arguments retain spaces and shell metacharacters literally. Editing never runs
a setup or verification command. `d` stages removal of a field to restore its
default. `p` previews the draft; Escape cancels the preview without losing it.

The preview shows before/after values, affected features, blockers, and ordered
commit/reapproval instructions. Enter applies exactly that preview using the
service token. Empty previews cannot be confirmed. Active assignments and other
service blockers prevent confirmation. Checks/setup disagreement is a warning
that permits saving a draft; approval still requires matching committed plans.
A stale confirmation requires a new preview, retaining the draft. Saving runs to
completion before close/repeated confirmation is enabled. Collector refreshes
retain drafts; closing the panel discards them.

Press `i` at the scope picker to inspect pinned imported approval/assignment
evidence. These values are read-only and remain distinct from future defaults.
Execution, coordination, OpenSpec guidance, supplements, canonical remote and
machine-map forms are available in their explicit scopes. Identity/membership
changes remain inspect-only; use their separate migration workflows.
Stale settings inventory disables editing until fresh observations arrive.

### Planning & Models

Open the top-level **Planning** tab, Project actions → **Planning & Models**, or
press `p` in the Store scope picker. A Store policy row opens this same page with
its shared/component project selected. No change, task or Store is required.
Use `s` to cycle projects and `h` to switch between Codex, Claude Code and
Copilot CLI. Keys `1`–`5` open Rules,
Models, Access, Profiles & mappings, and Task & role assignments. Arrow keys
visit every field; `g` returns to the top. Long fields and evidence wrap and scroll.

Press `1` on the [Planning tab](#planning) to inspect guidance for the selected project.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ [Planning] Planning & Models                                                                 │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Local project · codex · current                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Rules                                                                                        │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│   Inspect ordered effective guidance · structured restrictions win                           │
│   Edit project guidance · no active supplement [read-only]                                   │
│ > Create retained supplement (save 1 of 2; does not activate)                                │
│   Activate separately created supplement (save 2 of 2)                                       │
│   Restore bundled guidance · remove pointer, retain file                                     │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ Enter · 1–5 sections · s scope · h harness                                                │
│ ←→ tabs · r persisted refresh · Esc back · q quit                                            │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Here **Edit** is read-only because there is no active supplement. Create and
save the document first. Then choose **Activate** to review the pointer change.

Enter edits a typed value, arrows choose known values, and manual model selectors
remain available offline. List and guidance editors use one item per line and
Ctrl+S to stage; Ctrl+U clears the editor. Typing never triggers page shortcuts.
Named collection rows have explicit add/delete actions and editable selector/ID
fields. Rename/delete never repairs references automatically; repair referencing
profile IDs, task types and rules in the draft before previewing. Declared capacity
is metadata; runtime context overrides and observed attempt context are separate.
Blocked catalog entries remain inspectable and cannot be selected for execution.

Policy previews save one file with the exact reviewed token. Guidance Create
saves retained content only; Activate previews/saves the runner pointer separately.
Restore bundled guidance removes that pointer and retains the content file.
Refresh rereads persisted values and keeps policy drafts separated by project/harness.
Task drafts follow the selected project's change-wide implementation harness,
independently of the policy harness being browsed; role drafts also retain their
canonical source. Explicit task/role capability refreshes use their own harness.
Known unsupported context overrides show their reason, while saved tuples remain
inspectable. A stale
save retains its draft and requires a fresh preview. Approved snapshots, satisfied
tasks and active work are inspect-only.

Select a discovered change to classify/filter unfinished tasks, select tasks and
apply complete profile tuples. An omitted profile effort/context explicitly clears
the task override to the harness default. Individual fields accept `:default` for
effort/context and `:inherit` to remove an override. Implementation harness is
change-wide; review and repair harnesses are independent. Explain selection shows
the requested/effective tuple, sources, rules, diagnostics and alternate profiles;
Check policy inspects affected tasks and roles with canonical Feature context.
Planning-session recommendations are advice only.

Local Feature role choices are unsaved drafts until the distinct **Review plan
approval separately** action invokes the existing disclosed approval flow.
An unmanaged local change explains the managed Feature setup requirement.
Local role drafts survive refresh and remain separate from approved roles. They
have no persistence file and require the separate approval action.
Canonical Store role choices instead preview/save the selected Feature manifest;
commit/reapproval remains separate. Saving policy, guidance or task settings never
approves or launches work. Existing attempts and imported assignments retain pins.

### Manual terminal checklist

Automated Ink tests use synthetic streams. Before relying on a new terminal or
host configuration, verify these steps in a real interactive terminal:

- Open a Store-only dashboard with no manifest/map and choose shared/component scopes.
- Use only the keyboard to edit an enum, integer, model, tool item, and command argument.
- Type spaces, `q/r/g/p/d`, and shell metacharacters in a value; check that dashboard shortcuts do not fire.
- Restore a default, preview before/after and affected features, then cancel and reopen the preview.
- Resize to a small terminal, scroll fields/preview, then restore the original size.
- Save, wait for completion, refresh the collector, and check the new explicit value.
- Keep an unsaved draft through a collector refresh and scope round trip; verify that component drafts and catalogs stay separate.
- Change the file in a second editor after preview; confirm stale rejection retains the draft and requires a fresh preview.

### OpenSpec project configuration and planning supplements

Choose the shared or component OpenSpec scope to edit its installed schema,
context, artifact rule lists, apply/archive guidance, references or integration
preferences. Schema choices come from public OpenSpec CLI discovery in that
selected project. Missing or unsupported OpenSpec disables these controls with
an actionable reason; runner defaults remain independently usable. `n` on the
OpenSpec field screen adds a custom artifact rule ID. Unknown existing upstream
fields and comments are retained; unknown patch paths are rejected. The fallback
`store` pointer is inspect-only: a registered Store ID is separate from the
selected checkout path.

Multiline context, guidance list items and supplement text support bracketed
paste, arrow-key cursor movement and a scrolling viewport. Enter inserts a
newline; Ctrl+S stages text and Escape cancels. Terminal control sequences are
sanitized for display only; saved UTF-8 content is preserved. Context permits
51,200 UTF-8 bytes; documents and supplements permit at most 1 MiB. Reference
rows contain an ID and optional remote cell (`a` adds that cell). Empty text,
empty lists and restoring an omitted setting remain distinct.

For example, open **Context** in the shared OpenSpec scope and enter two lines.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ Sessions │ Assignments │ Planning │ [Store]                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Store settings · edit                                                                        │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ E:\demo\store\openspec\config.yaml                                                           │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Authentication uses short-lived tokens.                                                      │
│ Keep the login form accessible by keyboard.▏                                                 │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Arrows move · Ctrl+S stage · Esc back                                                        │
│ Type/paste · arrows move · Enter newline · Ctrl+S stage · Esc cancel                         │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

The bar marks the cursor. Enter adds another line. Press Ctrl+S to return
to the field list with both lines staged, then `p` to inspect the file diff.

A planning-rules scope edits only the selected harness's configured supplement.
Change its project-relative path separately in runner defaults. Missing,
redirected and protected sources have diagnostic reasons; bundled harness rules,
configuration and runtime evidence cannot be selected as supplement files.
Config `.yml` is inspect-only: normalize it separately to `.yaml` so the current
runner fingerprint selects it. Simultaneous `.yaml`/`.yml` blocks edits. Creating
`config.yaml` requires an explicitly chosen valid schema and exclusive file
publication. Preview confirmation rechecks both file names, supplement pointer
bytes, source bytes and Store authority. Commit/reapproval remain separate.

Saving skills/cloud-agent preferences performs no generation and runs no
init/update command. Reference health is a local OpenSpec context observation;
no clone/fetch or remote worker inspection is performed. Public CLI examples:

```sh
openspec-runner store-settings --store CHECKOUT --kind openspec --json
openspec-runner store-settings --store CHECKOUT --component api --kind planning-rules --agent codex --json
```

For either kind, use `--file PATCH --dry-run` to preview and the same patch with
`--confirm TOKEN` to save. Supplements accept only one `content` field edit.


### Change execution settings

Open Project actions → Store settings → shared or component **Change NAME · execution**.
Ordinary `openspec/changes/<id>` directories are discovered even when no change was selected on the dashboard; `archive` is excluded. Scope selection never initializes a project.
Choose **Change harness** and use the arrow keys to select a harness, or `d` to restore the project default. Version 1 retains Codex and requires an explicit separate migration for another harness.
Each task has model, effort, dependencies and parallel permission fields. Dependencies use the existing list editor: `n` adds a task ID cell, Enter edits it, `x` removes a row, and `s` stages the list; an empty list clears dependencies. Parallel uses the true/false picker, including an explicit false. `d` clears model/effort overrides. Preview validates the entire dependency graph and every task against a changed harness; incompatible untouched overrides name the task requiring correction.

To make the integration tests wait for token validation, open the dependency list for `1.4`.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ Sessions │ Assignments │ Planning │ [Store]                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Store settings · collection                                                                  │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ E:\demo\store\components\api\openspec\changes\user-auth\execution.yaml                       │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Task 1.4 · dependencies (task IDs)                                                           │
│ > ["1.2"]                                                                                    │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ ←→ · Enter edit · s stage · Esc                                                           │
│ ↑↓ row ←→ argument · Enter edit · n add row · a argument · x remove row · z argument · s st… │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

The brackets mark the selected cell. Stage with `s` and check that the field
for **1.4** now lists **1.2**. Reversing those IDs would make validation wait
for the tests.

`p` previews the draft and Enter confirms the exact fresh server token. Saving edits only canonical execution.yaml. Commit it, reconcile existing execution, then obtain a fresh separate managed approval. Existing imported approvals and worker assignments retain their frozen settings. Delegated workers receive “Obtain revised settings from the coordinator”; canonical coordinator drafts become editable after assignments and pending work are quiescent.

In an execution scope, `a` opens the matching managed feature's existing implementation/review/repair/maxFixRounds forms. Those forms retain their own preview, disclosed validation effects and approval token. Saving Settings never approves a plan. Pinned evidence remains available with `i` from the scope picker.

The existing CLI accepts `{agent?: string|null, tasks?: [{id, model?: string|null, effort?: string|null, dependsOn?: string[], parallel?: boolean}]}` through `execution-settings CHANGE --file PATCH --dry-run|--confirm TOKEN --json`; prior model/effort patches remain supported. Empty patches report no change. The Settings transport is `store-settings --store PATH [--component ID] --kind execution --change CHANGE --file PATCH --dry-run|--confirm TOKEN --json`, with typed `{changes:[{path:["tasks","1.2","dependsOn"],value:["1.1"]}]}` paths. Task IDs are complete array segments, never split on dots. Its translator delegates publication to the existing execution editor.


Canonical Store checkouts require an explicit `--store PATH` for `execution-settings`, including when the command runs from the Store directory. Store metadata or committed coordination manifests identify that boundary; project names do not. This prevents the ordinary code-local editor from bypassing Store assignment/runtime checks. Ordinary code repositories keep the existing unscoped command.

### Coordination manifest drafts in Store settings

Open Project actions → Store settings → Feature coordination. Existing committed
features are discovered without selecting a dashboard execution row. The form has
component role/task harness, model and effort controls, repair limits, literal
setup/check argv rows, dependency component/milestone rows, shared task milestones,
verification owner/argv rows, and eligible delivery branches. Press `n` to add a
shared task mapping ID. Identity, membership, planning selections and completion
policy remain inspect-only. History-referenced delivery branches are frozen.

For a web component that depends on API acceptance, open the web dependency row.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ Sessions │ Assignments │ Planning │ [Store]                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Store settings · collection                                                                  │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ E:\demo\store\runner\features\product\manifest.yaml                                          │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ web · dependencies (component, accepted/merged)                                              │
│ > "api"  ["accepted"]                                                                        │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ ←→ · Enter edit · s stage · Esc                                                           │
│ ↑↓ row ←→ argument · Enter edit · n add row · a argument · x remove row · z argument · s st… │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

The first cell names the prerequisite component. The selected second cell
sets its milestone. Choose `merged` if web must wait for the API merge,
then stage with `s` and check the manifest preview.

`p` previews one manifest draft; Enter saves that exact preview. Saving does not
commit, approve or assign. It requires the current coordination branch and fresh
HEAD, quiescent authoritative assignments/operations, replayable history and
settings matching committed component plans. A changed source, head, map or
assignment invalidates confirmation. Existing imported assignments retain their
old pinned settings.

After saving and committing the draft, `a` opens a separate approval-check screen.
It discloses OpenSpec validation/readiness command effects before Enter runs
`coordination approve --dry-run --json`. Open the dashboard with an explicit
`--store PATH --map FILE`; missing maps show the CLI alternative. Dirty drafts
block this check. A changed head or input bytes discard the check result. Actual
approval and fresh assignments use the exact existing CLI commands shown in the
save preview, with separate IDs, operation IDs, expected heads, tokens and approver.

CLI inspection and preview:

```sh
openspec-runner store-settings --store STORE --kind coordination --feature FEATURE --json
openspec-runner store-settings --store STORE --kind coordination --feature FEATURE --map MAP.json --file PATCH.json --dry-run --json
```

Use `--confirm PREVIEW_TOKEN` instead of `--dry-run` to save the reviewed draft.
V1 manifests require an explicit map for component plan validation. Missing
manifests stay inspect-only and show the existing `coordination init --file`
workflow. Settings never creates history.

## Machine Store connections

Open **Store settings**, then press `m` for **THIS MACHINE**, including on a fresh Store without feature history. The form selects register, setup, unregister, default-store, bind or unbind, with typed ID/path/remote fields. Enter cycles the operation or edits a field; `p` previews; Enter confirms the exact fresh preview. A blank default Store ID clears the selection.

From the [THIS MACHINE form](#this-machine), cycle **kind** to `default-store` and edit the ID.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ Sessions │ Assignments │ Planning │ [Store]                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ THIS MACHINE · Store connections                                                             │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Independent machine registry · explicit preview before apply                                 │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Registered: team → E:\demo\store                                                             │
│ Default Store: unset                                                                         │
│ …                                                                                            │
│   kind: default-store                                                                        │
│ > Store ID (blank clears default): team                                                      │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ fields · Enter · p preview · Esc                                                          │
│ Esc returns to Store scope · r refresh (form)                                                │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

The checkout is already registered. The machine still has no default.
Press `p` to review the selection. Escape leaves the default unset.

Register's metadata toggle explicitly permits creating identity metadata. Setup requires a new ID and absent destination; its Git toggle discloses initialization and initial commit. Remote records metadata only. Unregister keeps checkout files and does not repair default selection or local references. Other machine preferences remain inspect only (`openspec config list --json`).

The corresponding public boundary is `openspec-runner store-connections --json`. Supply one typed operation in `--file INPUT --dry-run --json`, then repeat with `--confirm TOKEN`. Operations are `register` (`path`, optional `id`, `createMetadata`), `setup` (`id`, `path`, optional `remote`, `initGit`), `unregister` (`id`) and `default-store` (`id`, or null to clear). Paths must be absolute. This boundary works outside Git and requires supported OpenSpec 2.1.1 public command capabilities.

Previews bind machine registry/config bytes, selected operation, capabilities, target identity and metadata/Git observations. Runner operations serialize and recheck immediately before invoking OpenSpec; unrelated external processes do not share that lock. Upstream operations are not atomic: results reread actual observations after success or failure and report possible partial effects, without automatic retries or rollback. No Store remove, fetch, pull or reconnect occurs.

## Settings precedence and compatibility

The shared planning project and each component planning project have independent
runner defaults; editing shared defaults does not rewrite component defaults.
Within the selected project, execution task overrides resolve over project defaults.
An imported assignment retains its approved planning snapshot and resolved role
settings. A new default never silently changes an existing import or attempt.
The form labels explicit and current effective values separately; removing an
override restores inheritance after the next read.

Compare the component field after pressing `d` with the evidence opened by `i` at the scope picker.

**Draft override**

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ Sessions │ Assignments │ Planning │ [Store]                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Store settings · fields                                                                      │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ E:\demo\store\components\api\openspec\changes\user-auth\execution.yaml                       │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ > Task 1.3 · model: restore default · current effective "demo-code"                          │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ fields · Enter edit · Esc back                                                            │
│ ↑↓ field · Enter edit · d restore default · p preview · a separate approval/roles · n artif… │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

**Pinned evidence**

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ Sessions │ Assignments │ Planning │ [Store]                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Store settings · evidence                                                                    │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ E:\demo\store\components\api\openspec\changes\user-auth\execution.yaml                       │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Pinned imported settings · read-only evidence                                                │
│ Future defaults do not replace approvals or assignments                                      │
│ local:user-auth · pinned approval                                                            │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ↑↓ scroll · Esc back                                                                         │
│ ↑↓ scroll · Esc scopes                                                                       │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

The first screen shows a draft removing an override. The second shows what
was approved earlier. Saving a new default leaves that approval intact.

OpenSpec project edits require recognized 2.1 public schema/context capabilities
and a root matching the selected planning project. Machine connection operations
require verified OpenSpec 2.1.1, 2.3.0 or 2.4.0 and the public CLI help contract for the selected operation. Missing or incompatible
OpenSpec leaves runner settings independently available and reports the blocked
upstream operation. Existing unknown upstream keys are retained; unsupported
harness options cannot be edited. Legacy runner/manifest formats are not silently
migrated. An existing `config.yml` requires explicit normalization to `config.yaml`
outside the editor; conflicting spellings and unsafe files remain blocked.

Preview is cancellable without changing source bytes. External edits, changed
Git heads/branches or authoritative records invalidate confirmation. The Store
common-Git mutation guard serializes participating runner publication/reservation
boundaries across linked worktrees. External editors and independent upstream
processes do not acquire it; publication rechecks their observable inputs.
Reference and cross-feature authority discovery is local to available repositories
and refs: it neither fetches remote evidence nor proves globally complete health.

After a revoked import, a renewed approval or assignment alone does not reopen
launch. Explicitly retire the old local assignment, then inspect the replacement
for a fresh token, import it, and review `launch ... --dry-run --json`. Retirement retains
old binding/context evidence and resource history; do not remove sealed snapshots
or worktrees by hand to force a replacement through.

See the [model policy guide](model-policy-guide.md) for CLI scoping, access and
mapping precedence, catalog provenance and current-v2 regeneration.


OpenSpec Store discovery runs help only and does not execute configured actions or
change global settings.

| OpenSpec release | Store operations |
| --- | --- |
| 2.1.1 | List, doctor, register, unregister, setup, select/clear default |
| 2.3.0 | Same verified contracts as 2.1.1 |
| 2.4.0 | Same verified contracts as 2.1.1 |
| Other releases | Inspection with proven read contracts; mutations blocked |

Each mutation checks its own flags, binds version, help, executable and project
identity to its preview, then validates response JSON and observed postconditions.
Missing setup flags block setup without disabling unrelated default selection.
Native platform verification is reported separately; this table describes runner
contract checks. Configured presets, lifecycle actions and new map-form Store
pointers are unsupported for new runner operations until consumers are implemented.
Remove unsupported declarations in a reviewed change or use upstream OpenSpec.
Resolve conflicting config.yaml/config.yml files first. Passive dashboard views
and recovery records remain available; doctor reports problems without running actions.

## OpenSpec health

In Store settings press **o** for OpenSpec health. **Tab** cycles projects and known changes, including imported scopes. **r** explicitly inspects the selected scope. **u** includes an informational update preview. Either may warm upstream caches or need credentials. **↑↓** scroll and **Esc** closes and cancels. Newer collector observations mark the cached report stale.

After `r`, check the project path and the capabilities reported for that checkout.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ [OpenSpec health]                                                                            │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Cached observation · read only                                                               │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Local project · /work/app · user-auth                                                        │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Local project · /work/app · user-auth                                                        │
│ Explicit inspection may populate caches or require credentials.                              │
│ ok · version · 2.4.0                                                                         │
│ ok · features · Lifecycle: true, presets: true, dedicated: true                              │
│ …                                                                                            │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ r refresh · u update preview · Esc back                                                      │
│ p presets · Tab scope · h history · ↑↓                                                       │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

If the header changes to `STALE · refresh before review`, press `r` again
before using the file inventory.

Use **h** to read lifecycle history for a local change, a refreshed shared feature or an imported assignment. Imported health shows current checkout settings alongside the assignment comparison. This never claims actions. The summary omits action text. Review evidence before deciding through the CLI. For binding repairs use **m** in Store settings, cycle to bind or unbind, enter absolute paths, press **p** to preview, and confirm only that preview with Enter.

## Local lifecycle declarations and preset review

Open an **openspec** settings target for the planning checkout. Choose **New local action** and enter a JSON object such as `{"id":"review","instructions":"Review the proposed scope"}`. Existing actions show their ID in the field label, so omit `id` when editing one. **Ordered local triggers** replaces the complete local list. For example, enter `[{"on":"change.apply.before","action":"review","mode":"suggest"}]`. Press **Ctrl+S** to stage each field, **p** to review the diff and affected approvals, then **Enter** to save. Leaving the OpenSpec editor discards unsaved drafts. Saving changes the local declaration only. A stale preview requires a new review.

In **New local action**, the editor contains a single object.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Overview │ Attention │ Features │ Sessions │ Assignments │ Planning │ [Store]                │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Store settings · edit                                                                        │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ E:\demo\store\openspec\config.yaml                                                           │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ {"id":"review","instructions":"Review the proposed scope"}▏                                  │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
│                                                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Arrows move · Ctrl+S stage · Esc back                                                        │
│ Type/paste · arrows move · Enter newline · Ctrl+S stage · Esc cancel                         │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Stage this object separately from the trigger array. Review both in the same file diff.

In OpenSpec health, refresh first for the current file inventory. Press **p** and enter a JSON argument list such as `["add","team","../collection"]`, `["update"]` or `["extract","team","../collection"]`. Enter shows the quoted upstream command and possible impact. The dashboard never runs it. See [team workflow guidance](team-workflow-reference.md#reviewing-preset-changes) before changing an upstream source.

For example, entering `["update"]` in preset review produces this handoff.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ [OpenSpec health]                                                                            │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Cached observation · read only                                                               │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Local project · /work/app · user-auth                                                        │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Local project · /work/app · user-auth                                                        │
│ Explicit inspection may populate caches or require credentials.                              │
│ Review only · run manually in the selected project                                           │
│ 'openspec' 'preset' 'update'                                                                 │
│ May change config, collection files and multiple active changes. Check these paths:          │
│ openspec/config.yaml                                                                         │
│ …                                                                                            │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ r refresh · u update preview · Esc back                                                      │
│ p presets · Tab scope · h history · ↑↓                                                       │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Check the affected paths before deciding whether to run the displayed
command yourself. Escape closes the review.

## Preview an execution template

In **Planning & Models → Task & role assignments**, select a current change and, for a Store component, the canonical feature role source. Choose **Select execution template** and enter a catalog ID or use the arrow keys. This is separate from the per-harness model profiles. Save and commit task and policy edits before previewing. Explicit role edits take precedence.

Inspect the catalog digest, roles, task settings, diagnostics and project impact. Esc cancels without changing your draft. Enter opens the next review when available. Confirm one file at a time and commit project edits before selecting again. Local approval and coordination approval remain separate actions. Pinned assignments are inspect-only. See the [sample and CLI workflow](model-policy-guide.md#execution-templates).

Here the template proposes a review model for a local managed change.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ [Planning] Planning & Models                                                                 │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Local project · codex · current                                                              │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Task & role assignments                                                                      │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Execution template balanced · 3eb8…d21f                                                      │
│ Project scope · user-auth                                                                    │
│ …                                                                                            │
│ review (codex/checks) "unset" → {"harness":"codex","model":"demo-review","effort":"high"}    │
│ …                                                                                            │
│ Fix rounds · 2                                                                               │
│ Enter · Review local approval separately                                                     │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Enter review · Esc cancel                                                                    │
│ ←→ tabs · r persisted refresh · Esc back · q quit                                            │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Read the review row from left to right. The role had no draft value and
the `checks` profile proposes `demo-review` at high effort. Enter opens
the approval review. If the review instead offers a project-wide
`runner.yaml` patch, inspect that file and its project scope first.

### Inspect delivery evidence

Select a completed feature or task, open row actions with `a`, and choose
**Inspect delivery evidence**. The details show the exact scoped command,
archive stage, saved summary freshness, verification sources, coverage gaps
and reference IDs. **Display delivery report command** gives the JSON command
for use outside the dashboard. Reopen inspection after a Store delivery.
Changing connections clears the previous details.

Passive refresh reads summary handles. Inspection runs only when selected.
If a report export fails, retry the scoped command with `--export` and a fresh
directory. Leave implementation, review and archive untouched.
See the [delivery summary guide](delivery-summary-guide.md#inspect-delivery-evidence).

## Migrate existing projects

On the **Store settings** scope screen, press `g` (**Migrate projects**).
Connect an explicit `--store PATH` and `--map FILE` first; `m` opens THIS MACHINE
if a connection is missing. Opening the migration screen performs no migration
reads or writes. Parent settings shortcuts are suspended while it is open.

Press `f`, type a selection file path and Enter, then `p` to plan the entire
selection. Alternatively press `i`, type an existing migration ID and Enter,
then `x` for status. The selection file controls membership: `/` search, `t`
state filters and arrow navigation only change what you see. Up/down selects
IDs; left/right moves a page in stable ID order. Counts describe the selected
group, available mapped observations and observed components, not unrelated
entries in your machine map. Scoped observations retain the other listed IDs.

Press `l` for findings, file summaries, redacted diffs, reviewed targets,
revisions and next actions; arrow keys scroll even at 40×10. `?` lists all keys.
Read the details and resolve findings before refreshing the preview with `p`.
Enter confirms its exact file and token once. Navigation, edits, filtering,
cancellation, a refreshed dashboard observation or connection changes discard
confirmation. The CLI independently checks revisions when confirming; a file
edited on disk requires a fresh preview.

For an existing migration, `v` verifies Store delivery and `e` verifies the
candidate. Highlight a visible component and use `d` for its delivered cleanup
verification. Set a fully qualified review ref with `r`, then use `w` to verify
that component's review ref. `c` previews cleanup only for the highlighted
visible component; Enter confirms that component alone. An import approval
never authorizes cleanup. `s` supplies an optional superseded **operation ID**.

Set an operation ID with `o`, then `k` previews recovery or `b` previews
abandonment. Review and Enter confirm separately. A lost mutation response or
cancellation after launch has an unknown outcome: inspect `x` status or matching
recovery before another write. The dashboard never retries a mutation. Large
responses and truncated output require the CLI for complete inspection.

Prepared refs and verified delivery appear separately. Deliver review branches
outside the dashboard, preserve trailers, keep planning frozen while peers are
pending, and verify each component before starting new work. See the full
[operator migration workflow](store-migration.md) for backups, delivery,
withdrawal and recovery responsibilities.

### Scenario evidence

Inspect delivery evidence to see scenario rows by target and the associated
test identities. Reviewed and archived revisions have separate rows.
See [scenario verification](delivery-summary-guide.md#scenario-verification).
