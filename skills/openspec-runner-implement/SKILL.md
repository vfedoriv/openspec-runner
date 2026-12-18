---
name: openspec-runner-implement
description: Implement exactly one assigned OpenSpec checkbox in an openspec-runner task worktree through the selected harness, verify it, commit it, and report a structured outcome.
---

## Store-backed assignments (version 2)

When the assignment has `planningSource.kind: store`, the approved component project is `Store/components/<component>/openspec` at the pinned Store revision. The code base is a separate code-repository commit. Read the immutable snapshot paths and absolute bundled `SKILL.md` path supplied by the runner; no skill installation or `openspec/` setup in the code repository is required.

Keep all plans, `runner.yaml`, `execution.yaml`, progress, reports, protected context and archives in the Store. Never copy them into code worktrees. Run the exact supplied worker/begin/report commands with `--store STORE --feature FEATURE --component COMPONENT --assignment ASSIGNMENT`; do not drop these flags. For manual orchestration, use the same scope on `status`, `launch`, `integrate`, `feature review`, and `feature fix`.

Worker commits contain implementation and tests. Store-mode integration records successful task evidence in the Store runtime without checking a code-local task file. Coordinator acceptance independently verifies the code and atomically updates canonical component task checkboxes in the Store. Shared milestones follow recorded deliveries/final review. Components export receipts; only the coordinator approves shared completion and archives Store projects. The ordinary single-repository workflow retains local OpenSpec files and its existing checkbox integration.



Require the change name, task number, attempt ID, harness, and registration identity supplied by the runner prompt. Begin inside the assigned worktree with the exact `openspec-runner begin ...` command in that prompt. Codex registers its actual `CODEX_THREAD_ID`; Claude registers the reserved UUID supplied with `--session`. If registration fails, stop before editing. Do not switch harnesses or inherit a Codex identity in a Claude worker.

On native Windows, execute the supplied commands in PowerShell 7 with Git/manual resources. Preserve the supplied path quoting and harness session identity. For delegated Codex or Claude work, use the exact pinned paths supplied by the runner. Windows import and dispatch require verified NTFS context protection. If process termination is uncertain, retain the worktree and stop for inspection; an accepted report alone does not authorize cleanup.

Read the change's artifacts and the assigned task. Implement only that checkbox, perform its stated verification, and commit the implementation. Do not alter tasks.md, execution.yaml, runner.yaml, other shared change artifacts, or move to another checkbox. If the task needs planning changes or cannot be completed, report blocked with the reason and stop. Do not merge or integrate your own result.

Write report JSON to a temporary path outside the worktree with these fields:

```json
{
  "attempt": "supplied-attempt-id",
  "task": "2.1",
  "session": "actual harness session identity",
  "outcome": "completed",
  "commit": "full-HEAD-commit-SHA",
  "summary": "What changed",
  "verification": ["Exact check performed and its result"]
}
```

For completed results, the worktree must be clean at the reported commit. For failed or blocked outcomes, include concrete evidence and omit commit if there is none. For ordinary local execution submit with `openspec-runner report <change> <task> --attempt <id> --file <absolute-report-path>`; for Store execution use the exact supplied report command, including all Store scope flags. For ordinary local execution the runner stores the report under Git's common directory; Store execution stores it in the selected Store runtime. Wait for the report command to return successfully, then end your turn immediately. The supervised Codex or Claude process exits naturally and preserves the session/log for review. Do not kill yourself, close terminals, remove worktrees, or continue to another checkbox. If a report is rejected, correct it before ending the turn. Never report success based solely on a commit or an idle terminal.

For the `copilot` or `copilot-vscode` harness, use the runner-provided begin/report commands in the assigned worktree. `begin` resolves the actual hook-confirmed root session; use the returned session in the report and never use CODEX_THREAD_ID or invent a session ID. Require an explicit model recognized by the selected Copilot surface, omit effort, and do not translate model selectors between CLI and editor. A requested model is not observed model evidence. For ordinary local installations, invoke installed skills with `/openspec-runner-NAME`; Store-backed assignments use the supplied absolute bundled skill paths.

Copilot completion requires matching native hook ownership and an accepted report followed by root stop evidence. CLI additionally requires successful supervised process exit. VS Code records agent-turn completion while the editor window may remain open; launcher exit alone never completes a worker. If hook delivery, supervisor recovery, or editor liveness is uncertain, retain resources and inspect the saved chat rather than redispatching. Editor attach identifies the worktree and saved chat without claiming exact chat resume. Existing approval, report, delegation, verification, and archival boundaries still apply.

For configured local Apply actions, the coordinator previews `openspec-runner lifecycle start CHANGE --kind apply --operation ID --dry-run --json` after approval and confirms the exact token. Resolve pending actions in lifecycle history before launch. Reuse this ID for every batch and retry. After a disconnect preview and confirm `lifecycle advance CHANGE --operation ID` to derive completion from integration. A deliberate new session uses a fresh ID. Workers never perform these actions.
