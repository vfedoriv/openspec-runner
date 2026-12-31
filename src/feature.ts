import { readingList, projectCoverage, scenarioIndex } from "./scenario-coverage.js";
import { verify } from "./verification-runs.js";
import { executionDraftDigest, readExecutionProfiles } from "./execution-profiles.js";
import { localRunnerReferences, localRunnerGate, localRunnerFollowup } from "./runner-hooks.js";
import { localOwner } from "./lifecycle-journal.js";
import { requireClear, archiveGate, assertArchiveDestination, hasActions, workflowStatus } from "./lifecycle-workflow.js";
import { saveInventory } from "./plan-diff.js";
import { scopedInstructionPrompt } from "./openspec-snapshot.js";
import { readOperation } from "./openspec-instructions.js";
import { withOptionalStoreSettingsMutation } from "./store-settings-mutation.js";
import { assertSettingsPolicy, assertObservedModelPolicy, preflightSettings, createPolicyPreflight } from "./model-policy-enforcement.js";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Runner, decodeState, integrationRecovery, workerRecovery } from "./runner.js";
import { loadPlan, assertCommitted, readiness, type Plan } from "./plan.js";
import { atomic, clean, git, json, run, shellCommand, quote, attempt, workerRunnerCommand } from "./system.js";
import { createWorktree, startTerminal, terminalAdapter } from "./adapters.js";
import { superviseWorker, type SupervisedSession } from "./worker.js";
import { processStart } from "./processes.js";
import { linuxProvenance, processIsGone, windowsTreeIsGone } from "./platform-process.js";
import { getHarness } from "./harnesses/registry.js";
import { preparedCopilotStopIsGone, prepareCopilotStop, validateLinuxWorker, completionProblem, agentMayBeActive, refreshCopilotEvidence, recoverCopilotLauncher } from "./harnesses/lifecycle.js";
import { safeSummary } from "./summary-service.js";
import { validateResolvedSettings, type CopilotContextTier, type HarnessSettings } from "./harnesses/types.js";
import { assertStoreCodeHistory, assertStoreCodeIndex } from "./store-submission.js";
import type { ExecutionContext } from "./execution-context.js";
import type { StoreTaskEvidence } from "./coordination-state.js";
import {
  readFeature, saveFeature, featurePath, featureActive, activeFeatureJobs, blocking, digest,
  approvedFeature, validateFeatureReport, settingsIdentity, type FeatureState, type FeatureJob, type FeatureReport, type FeatureApproval,
  pinnedPrompt, type DelegatedBinding,
} from "./feature-state.js";

export interface FeatureSettings {
  executionProfile?: { id: string; sourceDigest: string; digest: string };
  implementation: { harness: string; model: string; effort?: string; contextWindowTokens?: number; contextTier?: CopilotContextTier };
  review: { harness: string; model: string; effort?: string; contextWindowTokens?: number; contextTier?: CopilotContextTier };
  repair: { harness: string; model: string; effort?: string; contextWindowTokens?: number; contextTier?: CopilotContextTier };
  maxFixRounds?: number;
}
const now = () => new Date().toISOString();
const nonempty = (v: unknown): v is string => typeof v === "string" && !!v.trim();
const taskActive = (s: ReturnType<Runner["read"]>) => s?.attempts.some(a =>
  ["preparing", "manual", "launching", "running"].includes(a.phase) || agentMayBeActive(a));

export function resolveFeatureApprovalSettings(options: { plan: Plan; input: { implementation: HarnessSettings; review: HarnessSettings; repair: HarnessSettings; tasks?: Record<string, HarnessSettings> }; satisfied?: (task: string) => boolean; historical?: Record<string, HarnessSettings> }) {
  const p = options.plan, input = options.input;
  const resolveRole = (role: "implementation" | "review" | "repair") => {
    const spec = input?.[role];
    if (!spec || !nonempty(spec.harness) || !nonempty(spec.model) || spec.model === "session" ||
        (spec.effort !== undefined && !nonempty(spec.effort)) ||
        (spec.contextWindowTokens !== undefined && (!Number.isSafeInteger(spec.contextWindowTokens) || spec.contextWindowTokens <= 0)) || Object.hasOwn(spec, "reasoningEffort"))
      throw new Error(`${role} requires an explicit harness/model and optional effort`);
    validateResolvedSettings(spec);
    const adapter = getHarness(spec.harness);
    const settings = adapter.resolveSettings({ model: spec.model, effort: spec.effort, contextWindowTokens: spec.contextWindowTokens, contextTier: spec.contextTier, dependsOn: [], parallel: false },
      spec.harness.startsWith("copilot") ? spec : undefined, p.config.agents[spec.harness]);
    if (spec.harness === "codex" && !settings.effort)
      throw new Error("Resolve an explicit Codex effort before plan approval");
    assertSettingsPolicy({ settings: { ...settings, ...spec }, modelPolicy: p.modelPolicy, role, subject: "role" });
    return { ...settings, ...spec, harness: spec.harness };
  };
  const implementation = resolveRole("implementation"), review = resolveRole("review"), repair = resolveRole("repair");
  if (implementation.harness !== p.agent) throw new Error("Implementation harness must match execution.yaml/config");
  const tasks = Object.fromEntries(p.tasks.map(t => {
    const historical = t.completed || options.satisfied?.(t.id);
    if (historical && options.historical?.[t.id]) return [t.id, structuredClone(options.historical[t.id])];
    const resolved = getHarness(p.agent).resolveSettings(p.assignments[t.id], implementation, p.config.agents[p.agent]);
    const supplied = input.tasks?.[t.id];
    if (supplied) validateResolvedSettings(supplied);
    const settings = { ...resolved, ...(implementation.options ? { options: implementation.options } : {}), ...(supplied ?? {}) };
    if (settingsIdentity(settings, p.modelPolicy) !== settingsIdentity({ ...resolved, ...(implementation.options ? { options: implementation.options } : {}) }, p.modelPolicy))
      throw new Error(`Task ${t.id} settings differ from committed plan resolution`);
    if (!historical && p.agent === "codex" && !settings.effort)
      throw new Error(`Resolve explicit effort for task ${t.id} before approval`);
    if (!historical) assertSettingsPolicy({ settings, modelPolicy: p.modelPolicy, subject: "task", role: "implementation", taskType: p.assignments[t.id].taskType });
    return [t.id, settings];
  }));
  if (Object.keys(input.tasks ?? {}).some(task => !tasks[task])) throw new Error("Task settings contain unapproved task scope");
  return { implementation, tasks, review, repair };
}

export class Feature {
  runner: Runner;
  constructor(cwd = process.cwd(), expectedState?: string, execution?: ExecutionContext, presetMapPath?: string) { this.runner = new Runner(cwd, expectedState, execution, presetMapPath); }
  get repo() { return this.runner.repo; }
  read(change: string) {
    const s = readFeature(this.repo.stateDir, change);
    if (!s) throw new Error("Feature is not managed; use feature start or adopt");
    return s;
  }
  private save(s: FeatureState) { saveFeature(this.repo.stateDir, s); }
  bindAssignment(options: { change: string; approval: FeatureApproval; delegated: DelegatedBinding }) {
    const saved = this.runner.lock(() => {
      const old = readFeature(this.repo.stateDir, options.change);
      if (old && old.delegated?.assignmentDigest !== options.delegated.assignmentDigest)
        throw new Error("Existing managed feature differs from delegated assignment; reconcile before import");
      if (old) return old;
      if (this.runner.read(options.change)) throw new Error("Existing local execution cannot be replaced by assignment import");
      const plan = this.runner.plan(options.change);
      resolveFeatureApprovalSettings({ plan: { ...plan, modelPolicy: options.approval.modelPolicy }, input: options.approval,
        historical: options.approval.tasks, satisfied: task => options.approval.satisfiedTasks.some(done => done.task === task) });
      if (!this.runner.execution) assertCommitted(this.repo.root, plan, options.approval.base);
      if (git(this.repo.root, "rev-parse", "HEAD") !== options.approval.base || plan.fingerprint !== options.approval.fingerprint)
        throw new Error("Component plan/base differs from delegated assignment");
      const state: FeatureState = { version: 1, change: options.change, planningRoot: this.runner.execution?.planningProjectRoot ?? this.repo.root,
        phase: "implementing", jobs: [], fixRounds: 0, approval: structuredClone(options.approval),
        approvalHistory: [structuredClone(options.approval)], delegated: structuredClone(options.delegated) };
      this.save(state);
      return state;
    });
    let r = this.runner.lock(() => {
      const current = this.read(options.change);
      if (current.delegated?.assignmentDigest !== options.delegated.assignmentDigest) throw new Error("Delegated binding changed during import");
      const existing = this.runner.read(options.change);
      if (existing) return existing;
      const p = this.runner.plan(options.change), id = options.delegated.assignmentId;
      this.runner.save({ version: 2, change: options.change, ...(saved.approval!.instructions ? { instructions: saved.approval!.instructions } : {}), fingerprint: saved.approval!.fingerprint, head: saved.approval!.base,
        integration: { branch: `openspec-runner/${options.change}/delegated-${id}/integration`,
          path: resolve(options.delegated.resources.worktreeRoot, `${options.change}-delegated-${id}-integration`), base: saved.approval!.base },
        baseline: [...new Set([...p.tasks.filter(t => t.completed).map(t => t.id), ...saved.approval!.satisfiedTasks.map(task => task.task)])], planTasks: p.tasks.map(t => t.id), attempts: [], batches: [] });
      return this.execution(current);
    });
    const exclude = resolve(this.repo.common, "info/exclude"), text = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    if (!this.runner.execution && !text.split(/\r?\n/).includes(".openspec-runner/")) writeFileSync(exclude, `${text}\n.openspec-runner/\n`);
    const workspace = createWorktree(this.repo.root, { ...r.integration, base: r.head }, options.delegated.resources.worktrees);
    this.runner.lock(() => {
      const current = this.read(options.change);
      if (current.delegated?.assignmentDigest !== options.delegated.assignmentDigest) throw new Error("Delegated binding changed during import");
      const state = this.execution(current); state.integration = workspace; this.runner.save(state); r = state;
    });
    if (git(r.integration.path, "symbolic-ref", "--short", "HEAD") !== r.integration.branch || git(r.integration.path, "rev-parse", "HEAD") !== r.head || !clean(r.integration.path))
      throw new Error("Delegated integration reservation changed; inspect before recovery");
    return this.runner.execution ? { change: options.change, phase: "prepared", integration: r.integration } : this.status(options.change);
  }
  private update(change: string, fn: (s: FeatureState) => void, skipUnchanged = false) {
    return this.runner.lock(() => {
      const s = this.read(change), before = skipUnchanged ? JSON.stringify(s) : undefined;
      fn(s);
      if (!skipUnchanged || JSON.stringify(s) !== before) this.save(s);
      return s;
    });
  }
  start(change: string, adopt = false) {
    if (this.runner.execution) throw new Error("Store features enroll through an approved component assignment import");
    featurePath(this.repo.stateDir, change);
    return this.runner.lock(() => {
      this.runner.assertActionIdentity(change);
      const existing = readFeature(this.repo.stateDir, change);
      if (existing) return existing;
      const execution = this.runner.read(change);
      if (execution && !adopt) throw new Error("Existing runner state requires feature adopt");
      if (adopt && !existsSync(resolve(this.repo.root, "openspec/changes", change)))
        throw new Error("Adoption requires an existing active OpenSpec change");
      if (taskActive(execution) || execution?.transaction)
        throw new Error("Finish active tasks and integration before adopting");
      const s: FeatureState = { version: 1, change, planningRoot: this.repo.root,
        phase: "planning", jobs: [], fixRounds: 0, approvalHistory: [] };
      this.save(s);
      return s;
    });
  }
  private execution(s: FeatureState) {
    const r = this.runner.read(s.change);
    if (!r) throw new Error("Approve the plan to prepare its integration branch");
    return r;
  }
  private assertIdle(s: FeatureState, allowPendingRepair = false) {
    const execution = this.runner.read(s.change);
    if (s.jobs.some(featureActive) || taskActive(execution))
      throw new Error("Feature has an active or unacknowledged worker; inspect before continuing");
    if (s.transaction || execution?.transaction)
      throw new Error("Finish or abort pending integration first");
    if (!allowPendingRepair && s.jobs.some(j => j.role === "repair" && j.phase === "completed" && j.report?.outcome === "completed"))
      throw new Error("Integrate the completed repair before proceeding");
  }
  private current(s: FeatureState) {
    for (const job of s.jobs) assertObservedModelPolicy(job);
    for (const attempt of this.runner.read(s.change)?.attempts ?? []) assertObservedModelPolicy(attempt);
    this.runner.assertExecutionAuthority(s.change);
    const p = this.runner.plan(s.change, undefined, s.planningRoot);
    approvedFeature(this.repo.stateDir, p);
    const r = this.execution(s);
    if (r.fingerprint !== p.fingerprint) throw new Error("Reconcile the approved plan first");
    if (this.runner.plan(s.change, undefined, r.integration.path).fingerprint !== p.fingerprint)
      throw new Error("Integration planning artifacts drifted");
    if (!clean(r.integration.path) || git(r.integration.path, "rev-parse", "HEAD") !== r.head ||
        git(r.integration.path, "symbolic-ref", "--short", "HEAD") !== r.integration.branch)
      throw new Error("Integration worktree must be clean at its recorded head");
    return { p, r };
  }
  private allImplemented(s: FeatureState) {
    const { p, r } = this.current(s);
    this.assertIdle(s);
    if (!p.tasks.every(t => this.runner.satisfied(r, t.id)))
      throw new Error("Integrate all implementation tasks before review");
    if (!s.delegated && hasActions(s.approval?.instructions?.apply)) {
      const { lifecycle } = workflowStatus(this.repo.root, s.change, s.approval?.instructions, true);
      if (lifecycle?.pending.some(key => key.hook.startsWith("change.apply.")) || lifecycle?.next)
        throw Object.assign(new Error("Pending lifecycle action before review"), { gate: lifecycle });
    }
    return { p, r };
  }
  private successful(job: FeatureJob) {
    if (job.phase !== "completed" || job.report?.outcome !== "completed" ||
        !job.worker?.exitedAt || job.worker.exitCode !== 0)
      throw new Error("Job requires an accepted report and successful supervised exit");
    const problem = completionProblem(job);
    if (problem) throw new Error(problem);
    if (job.agent === "claude" && (!job.identityConfirmed || !job.terminalEvidence ||
        job.terminalEvidence.metadata?.is_error === true || job.terminalEvidence.subtype?.startsWith("error")))
      throw new Error("Job lacks successful confirmed Claude session evidence");
  }
  private review(s: FeatureState) {
    const r = this.execution(s);
    const job = s.jobs.filter(j => j.role === "review").at(-1);
    if (!job || job.base !== r.head || job.fingerprint !== s.approval?.fingerprint || job.instructionDigest !== s.approval?.instructions?.digest ||
        settingsIdentity(job.settings, job.modelPolicy) !== settingsIdentity(s.approval.review, s.approval.modelPolicy))
      throw new Error("A fresh review of the current integration commit is required");
    this.successful(job);
    if (!clean(job.path) || git(job.path, "rev-parse", "HEAD") !== job.base)
      throw new Error("Reviewer changed its checkout; run a fresh review");
    return job;
  }
  /** Validated evidence shared by delegated export and ordinary Feature review gates. */
  submissionEvidence(options: { change: string }) {
    const s = this.read(options.change), { r } = this.allImplemented(s);
    if (s.archive || s.phase === "completed") throw new Error("Component has entered archival");
    const source = this.runner.plan(options.change, undefined, r.integration.path);
    const canonical = this.runner.execution ? { ...source, tasks: source.tasks.map(task => ({ ...task, completed: this.runner.satisfied(r, task.id) })) } : source;
    if (!canonical.tasks.every(task => task.completed)) throw new Error("Canonical task completion does not match integrated tasks");
    const review = this.review(s);
    if (review.approvalToken !== s.approval!.token || review.report!.head !== r.head || review.report!.fingerprint !== s.approval!.fingerprint)
      throw new Error("Review does not bind exact commit and approved settings");
    if (review.report!.findings!.some(blocking)) throw new Error("Blocking review findings prevent submission");
    for (const task of canonical.tasks) {
      if (r.baseline.includes(task.id)) continue;
      const attempt = this.runner.latest(r, task.id);
      if (!attempt || attempt.phase !== "integrated" || attempt.fingerprint !== canonical.fingerprint ||
          attempt.report?.outcome !== "completed" || !attempt.worker?.exitedAt || attempt.worker.exitCode !== 0 || !attempt.report.commit)
        throw new Error("Task lacks integrated successful supervised evidence");
      git(this.repo.root, "merge-base", "--is-ancestor", attempt.report.commit, r.head);
    }
    return { commit: r.head, branch: r.integration.branch, path: r.integration.path,
      tasks: canonical.tasks.map(task => {
        if (!this.runner.execution) return { id: task.id, completed: task.completed };
        let evidence: StoreTaskEvidence;
        if (r.baseline.includes(task.id)) evidence = { kind: "baseline", base: s.approval!.base };
        else {
          const attempt = this.runner.latest(r, task.id)!;
          if (!attempt.integrationCommit) throw new Error("Task lacks its recorded integration commit");
          evidence = { kind: "integrated", attemptId: attempt.id, workerCommit: attempt.report!.commit!, integrationCommit: attempt.integrationCommit };
        }
        return { id: task.id, completed: true as const, evidence };
      }),
      review: { commit: r.head, findings: structuredClone(review.report!.findings!) },
      verification: structuredClone(s.approval!.verifyIntegration) };
  }
  status(change: string) {
    const saved = this.read(change), s = structuredClone(saved);
    const r = this.runner.read(change);
    let blocker = s.error;
    const failedTask = r?.attempts.find(a => ["failed", "blocked"].includes(a.phase) && this.runner.latest(r, a.task)?.id === a.id);
    if (failedTask) blocker ??= `Task ${failedTask.task}: ${failedTask.error ?? failedTask.report?.summary ?? failedTask.phase}; inspect before retrying`;
    let tasks: ReturnType<Runner["status"]>["tasks"];
    let planDiff: ReturnType<Runner["status"]>["planDiff"];
    let nextAction: ReturnType<Runner["status"]>["nextAction"];
    if (!s.archive) {
      try {
        const sameCheckout = !!this.runner.execution || s.planningRoot === this.repo.root;
        const status = (sameCheckout ? this.runner : new Runner(s.planningRoot)).status(change);
        tasks = status.tasks;
        planDiff = status.planDiff;
        nextAction = sameCheckout ? status.nextAction : this.runner.status(change).nextAction;
      } catch { /* Planning may be incomplete in either checkout. */ }
    }
    if (!s.archive && s.phase !== "completed") {
      try {
        const p = this.runner.plan(change, undefined, s.planningRoot);
        if (!s.approval || s.invalidated || p.fingerprint !== s.approval.fingerprint) {
          s.phase = "awaiting-plan-approval";
          blocker = "Review and approve the current committed planning artifacts and settings";
        } else if (!s.jobs.some(featureActive) && !s.transaction && r && p.tasks.every(t => this.runner.satisfied(r, t.id))) {
          this.current(s);
          try {
            const review = this.review(s);
            const blockers = review.report!.findings!.filter(blocking);
            s.phase = blockers.length ? "fixing" : "awaiting-final-approval";
            if (blockers.length && s.fixRounds >= s.approval.maxFixRounds)
              blocker = `Repair limit (${s.approval.maxFixRounds}) reached; user direction is required`;
          } catch (error: any) { s.phase = "reviewing"; blocker ??= error.message; }
        }
      } catch (error: any) { blocker = error.message; }
    }
    const next: Record<string, string> = { planning: "Prepare OpenSpec artifacts and execution.yaml",
      "awaiting-plan-approval": "feature approve --dry-run --file SETTINGS",
      implementing: "status; launch ready tasks and integrate their results",
      reviewing: "feature review --dry-run", fixing: s.transaction ? "feature integrate --continue" : "feature fix --dry-run",
      "awaiting-final-approval": s.finalApproval ? "feature archive --dry-run" : "feature approve --final --dry-run",
      archiving: "feature archive", completed: "Deliver the integration branch separately" };
    const pendingRepair = s.jobs.at(-1);
    if (s.phase === "fixing" && !s.transaction && s.approval && s.fixRounds >= s.approval.maxFixRounds)
      next.fixing = "Request user direction; a repair-limit increase requires new plan approval";
    if (pendingRepair?.role === "repair" && pendingRepair.phase === "completed")
      next.fixing = `feature integrate --attempt ${pendingRepair.id}`;
    if (s.delegated && s.phase === "awaiting-final-approval") next[s.phase] = "Export the reviewed component receipt to the coordinator";
    const implementationAction = s.phase === "implementing" ? nextAction
      : s.phase === "awaiting-plan-approval" && nextAction?.blocker ? { blocker: nextAction.blocker } : undefined;
    return { ...s, ...localRunnerReferences(this.repo.root, change, r, s), ...(!s.delegated && workflowStatus(this.repo.root, change, s.approval?.instructions, !!r && Object.keys(s.approval?.tasks ?? {}).every(id => this.runner.satisfied(r, id)))), blocker, tasks, ...(planDiff ? { planDiff } : {}), nextAction: implementationAction, recovery: this.recovery(change),
      next: s.jobs.some(featureActive) ? "Inspect the active job and its saved worker command" : next[s.phase], integration: r?.integration, head: r?.head,
      findings: s.jobs.filter(j => j.role === "review").at(-1)?.report?.findings ?? [], cleanup: r?.cleanupResults };
  }
  recovery(change: string) {
    const s = this.read(change), execution = this.runner.read(change);
    const entries = [...this.runner.recovery(change), ...s.jobs.flatMap(job => workerRecovery(change, job, true) ?? [])];
    if (s.transaction && execution) entries.unshift(integrationRecovery(change, execution.integration.path, s.transaction.phase,
      { attempt: s.transaction.attempt, managed: true }));
    return entries.map(entry => ({ ...entry, argv: this.runner.scopeCommand(entry.argv) }));
  }
  planPreview(change: string, input: FeatureSettings) {
    const s = this.read(change);
    if (s.delegated) throw new Error("Delegated assignment cannot be reapproved locally; obtain coordinator approval");
    if (s.archive || s.phase === "completed") throw new Error("Archived/completed feature cannot be replanned");
    this.assertIdle(s, true);
    const p = this.runner.plan(change, undefined, s.planningRoot);
    assertCommitted(s.planningRoot, p);
    const instructions = this.runner.resolveInstructions(change, s.planningRoot);
    if (s.jobs.some(job => job.role === "repair" && job.phase === "completed" && job.report?.outcome === "completed" && job.instructionDigest === instructions?.digest)) throw new Error("Integrate the completed repair before proceeding");
    if (!instructions) readiness(s.planningRoot, change);
    if (!this.runner.inMutation) run("openspec", ["validate", change, "--strict", "--json"], s.planningRoot);
    const r = this.runner.read(change);
    if (r && r.fingerprint !== p.fingerprint) throw new Error("Reconcile committed planning edits before approval");
    if (r && existsSync(r.integration.path)) this.runner.checkInstructions(change, instructions, r.integration.path);
    if (input?.executionProfile) {
      const { executionProfile, ...settings } = input;
      const root = s.planningRoot;
      const source = readExecutionProfiles(root).sourceDigest;
      if (executionProfile.digest !== executionDraftDigest(root, p, git(root, "rev-parse", "HEAD"), source, s.approval, settings))
        throw Error("Execution profile draft is stale; select again");
    }
    const maxFixRounds = input?.maxFixRounds ?? 2;
    if (!Number.isSafeInteger(maxFixRounds) || maxFixRounds < s.fixRounds || maxFixRounds < 0)
      throw new Error("maxFixRounds must be an integer no smaller than rounds already used");
    const { implementation, tasks, review, repair } = resolveFeatureApprovalSettings({ plan: p, input,
      satisfied: task => !!r && this.runner.satisfied(r, task), historical: {
        ...Object.fromEntries(p.tasks.flatMap(task => {
          const attempt = r && this.runner.latest(r, task.id);
          return attempt ? [[task.id, attempt.settings]] : [];
        })), ...s.approval?.tasks,
      } });
    const snapshot = { ...(instructions ? { instructions } : {}), fingerprint: p.fingerprint, base: r?.integration.base ?? git(s.planningRoot, "rev-parse", "HEAD"),
      modelPolicy: p.modelPolicy, satisfiedTasks: [], implementation, tasks, review, repair, maxFixRounds, verifyIntegration: p.config.verifyIntegration, setup: p.config.setup };
    return { ...snapshot, token: digest(snapshot) };
  }
  async verifiedPlanPreview(change: string, input: FeatureSettings) {
    const preflight = createPolicyPreflight();
    const preview = this.planPreview(change, input), p = this.runner.plan(change, undefined, this.read(change).planningRoot);
    const state = this.runner.read(change);
    for (const role of ["implementation", "review", "repair"] as const)
      await preflight({ settings: preview[role], modelPolicy: preview.modelPolicy, subject: "role", role }, this.repo.root);
    for (const task of p.tasks.filter(task => !task.completed && !(state && this.runner.satisfied(state, task.id))))
      await preflight({ settings: preview.tasks[task.id], modelPolicy: preview.modelPolicy, subject: "task", role: "implementation", taskType: p.assignments[task.id].taskType }, this.repo.root);
    if (this.planPreview(change, input).token !== preview.token) throw new Error("Approval inputs changed during provider preflight; preview again");
    return preview;
  }
  async approve(change: string, input: FeatureSettings, token: string) {
    requireClear(localRunnerGate(this.runner, change));
    const checked = await this.verifiedPlanPreview(change, input);
    const approved = this.runner.lock(() => {
      this.runner.assertActionIdentity(change);
      const snapshot = this.planPreview(change, input);
      if (snapshot.token !== checked.token) throw new Error("Approval inputs changed during provider preflight; preview again");
      if (!token || token !== snapshot.token) throw new Error("Plan approval token is stale; preview and review again");
      const s = this.read(change);
      if (this.runner.presetMapPath) s.presetMapPath = resolve(this.runner.presetMapPath);
      const plan = this.runner.plan(change, undefined, s.planningRoot);
      if (plan.fingerprint !== snapshot.fingerprint) throw new Error("Planning inputs changed during approval");
      const inventoryDigest = saveInventory(this.repo.stateDir, plan, snapshot.instructions);
      const approval: FeatureApproval = { ...snapshot, inventoryDigest, at: now() };
      for (const job of s.jobs) if (job.role === "repair" && job.phase === "completed" && job.instructionDigest !== snapshot.instructions?.digest) job.phase = "stale";
      s.approval = approval;
      s.approvalHistory.push(approval);
      s.phase = "implementing";
      delete s.invalidated; delete s.finalApproval; delete s.error;
      this.save(s);
      const existing = this.runner.read(change);
      if (existing) {
        for (const a of existing.attempts)
          if (a.phase !== "integrated" && (a.instructionDigest !== snapshot.instructions?.digest || !snapshot.tasks[a.task] ||
              settingsIdentity(a.settings, a.modelPolicy) !== settingsIdentity(snapshot.tasks[a.task], snapshot.modelPolicy))) a.phase = "stale";
        existing.inventoryDigest = inventoryDigest;
        if (snapshot.instructions) existing.instructions = snapshot.instructions; else delete existing.instructions;
        if (this.runner.presetMapPath) existing.presetMapPath = resolve(this.runner.presetMapPath);
        this.runner.save(existing);
      } else {
        const p = this.runner.plan(change), id = randomUUID().slice(0, 8);
        this.runner.save({ version: 2, change, inventoryDigest, ...(snapshot.instructions ? { instructions: snapshot.instructions } : {}), ...(this.runner.presetMapPath ? { presetMapPath: resolve(this.runner.presetMapPath) } : {}), fingerprint: p.fingerprint, head: snapshot.base,
          integration: { branch: `openspec-runner/${change}/${id}/integration`,
            path: resolve(s.planningRoot, ".openspec-runner/worktrees", `${change}-${id}-integration`), base: snapshot.base },
          baseline: p.tasks.filter(t => t.completed).map(t => t.id), planTasks: p.tasks.map(t => t.id), attempts: [], batches: [] });
      }
      return s;
    });
    // Persist reservation first; a failed creation can be retried with the same approval.
    const r = this.execution(approved);
    const exclude = resolve(this.repo.common, "info/exclude");
    const text = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    if (!text.split(/\r?\n/).includes(".openspec-runner/")) writeFileSync(exclude, `${text}\n.openspec-runner/\n`);
    if (!existsSync(r.integration.path)) createWorktree(this.repo.root, { ...r.integration, base: r.head }, "git");
    this.runner.checkInstructions(change, approved.approval?.instructions, r.integration.path);
    const followup = localRunnerFollowup(this.runner, change);
    return { ...this.status(change), ...followup };
  }
  jobPreview(change: string, role: "review" | "repair", retry = false) {
    const saved = this.read(change);
    this.runner.checkInstructions(change, saved.approval?.instructions, saved.planningRoot);
    const execution = this.runner.read(change);
    if (execution) this.runner.checkInstructions(change, saved.approval?.instructions, execution.integration.path);
    const s = this.read(change), { p, r } = this.allImplemented(s);
    if (s.archive || s.phase === "completed") throw new Error("Feature has entered archival");
    if (activeFeatureJobs(this.repo.stateDir).length) throw new Error("Another exclusive feature job is active");
    for (const name of readdirSync(this.repo.stateDir).filter(n => n.endsWith(".json") && n !== "lock.json"))
      if (taskActive(decodeState(json(resolve(this.repo.stateDir, name))))) throw new Error("Feature jobs require idle implementation workers");
    let findings = [] as FeatureJob["findings"];
    if (role === "repair") {
      findings = this.review(s).report!.findings!.filter(blocking);
      if (!findings.length) throw new Error("No blocking review findings to repair");
      if (s.fixRounds >= s.approval!.maxFixRounds) throw new Error("Repair limit reached; obtain user direction and a new plan approval to extend it");
    }
    const previous = s.jobs.at(-1);
    if (previous && previous.base === r.head && previous.role === role && previous.approvalToken === s.approval!.token) {
      if (!retry) throw new Error("Job already exists; inspect it and explicitly use --retry for an unsuccessful attempt");
      if (previous.phase === "integrated") throw new Error("Integrated repair cannot be retried");
      if (previous.phase === "completed" && previous.report?.outcome === "completed" && previous.worker?.exitCode === 0 &&
          (previous.role !== "review" || clean(previous.path) && git(previous.path, "rev-parse", "HEAD") === previous.base))
        throw new Error("Successful job cannot be retried at the same commit");
    }
    const worktrees = s.delegated?.resources.worktrees ?? p.config.worktrees;
    assertSettingsPolicy({ settings: s.approval![role], modelPolicy: s.approval!.modelPolicy, subject: "role", role });
    return { role, head: r.head, base: s.approval!.base, fingerprint: p.fingerprint,
      settings: s.approval![role], findings, round: role === "repair" ? s.fixRounds + 1 : s.fixRounds,
      terminal: terminalAdapter(this.runner.execution ? this.repo.root : s.planningRoot, s.delegated?.resources.terminal ?? p.config.terminal), worktrees };
  }
  private async preflightJobPreview(change: string, role: "review" | "repair", retry = false) {
    const checked = this.jobPreview(change, role, retry), approval = this.read(change).approval!;
    await preflightSettings({ settings: checked.settings, modelPolicy: approval.modelPolicy, subject: "role", role }, this.repo.root);
    return { checked, approval };
  }
  async verifiedJobPreview(change: string, role: "review" | "repair", retry = false) {
    const { checked, approval } = await this.preflightJobPreview(change, role, retry);
    if (digest(this.jobPreview(change, role, retry)) !== digest(checked) || this.read(change).approval!.token !== approval.token)
      throw new Error("Feature launch inputs changed during provider preflight; preview again");
    return checked;
  }
  async launch(change: string, role: "review" | "repair", retry = false) {
    requireClear(localRunnerGate(this.runner, change));
    const { checked, approval } = await this.preflightJobPreview(change, role, retry);
    const reserved = withOptionalStoreSettingsMutation(this.runner.execution?.store?.storeRoot, () => this.runner.lock(() => {
      this.runner.assertActionIdentity(change);
      const preview = this.jobPreview(change, role, retry), s = this.read(change), id = randomUUID();
      if (digest(preview) !== digest(checked) || s.approval!.token !== approval.token)
        throw new Error("Feature launch inputs changed during provider preflight; preview again");
      const job: FeatureJob = { id, role, findings: preview.findings, round: preview.round,
        ...(s.approval!.instructions ? { instructionDigest: s.approval!.instructions.digest } : {}),
        modelPolicy: structuredClone(s.approval!.modelPolicy),
        approvalToken: s.approval!.token,
        fingerprint: preview.fingerprint, settings: preview.settings, agent: preview.settings.harness,
        harness: preview.settings.harness, expectedSession: (preview.settings.harness === "claude" || getHarness(preview.settings.harness).lifecycle?.reservedSession) ? randomUUID() : undefined,
        path: resolve(s.delegated?.resources.worktreeRoot ?? resolve(s.planningRoot, ".openspec-runner/worktrees"), id), branch: `openspec-runner/${change}/${role}/${id}`,
        base: preview.head, parallel: false, phase: "preparing", terminal: {} };
      s.jobs.push(job); s.phase = role === "review" ? "reviewing" : "fixing";
      if (role === "repair") s.fixRounds++;
      delete s.finalApproval; delete s.error;
      this.save(s);
      return { job, preview };
    }));
    let job = reserved.job;
    try {
      const workspace = createWorktree(this.repo.root, job, reserved.preview.worktrees);
      this.runner.checkInstructions(change, this.read(change).approval?.instructions, workspace.path);
      job = this.updateJob(change, job.id, j => Object.assign(j, workspace, j.instructionDigest ? { instructionObservation: this.runner.instructionObservation(change, workspace.path) } : {}));
      const p = this.runner.plan(change, undefined, job.path);
      for (const cmd of this.read(change).approval!.setup ?? p.config.setup) run(cmd[0], cmd.slice(1), job.path);
      if (!clean(job.path) || git(job.path, "rev-parse", "HEAD") !== job.base)
        throw new Error("Feature setup changed the checkout");
      job = this.updateJob(change, job.id, j => {
        j.gitDir = git(j.path, "rev-parse", "--absolute-git-dir"); j.setupDone = true;
        j.phase = reserved.preview.terminal === "manual" ? "manual" : "launching";
      });
      if (reserved.preview.terminal !== "manual") {
        const terminal = { ...job.terminal };
        startTerminal(this.repo.root, job.path, this.repo.common, job.id, job.settings, this.prompt(change, job), terminal,
          () => { this.updateJob(change, job.id, j => { j.terminal = { ...terminal }; }); },
          this.workerCommand(change, job), job.agent, reserved.preview.terminal);
      }
    } catch (error: any) {
      this.update(change, s => {
        s.error = error.message;
        const j = s.jobs.find(j => j.id === job.id)!;
        j.error = error.message;
        if (!j.terminal.phase && !j.worker) j.phase = "failed";
      });
      throw error;
    }
    return { ...this.read(change).jobs.find(j => j.id === job.id)!, command: this.workerCommand(change, job) };
  }
  private updateJob(change: string, id: string, fn: (j: FeatureJob) => void, skipUnchanged = false) {
    const s = this.update(change, s => {
      const j = s.jobs.find(j => j.id === id);
      if (!j) throw new Error("Unknown feature attempt");
      fn(j);
    }, skipUnchanged);
    return s.jobs.find(j => j.id === id)!;
  }
  workerCommand(change: string, j: FeatureJob) {
    return shellCommand([process.execPath, fileURLToPath(new URL("../bin/openspec-runner.js", import.meta.url)),
      "feature", "worker", change, "--attempt", j.id, ...this.runner.storeArgs()]);
  }
  prompt(change: string, j: FeatureJob) {
    const s = this.read(change), skill = `openspec-runner-${j.role === "review" ? "review" : "repair"}`;
    const input = resolve(this.runner.execution ? this.repo.stateDir : dirname(j.path), "reports", `${j.id}-input.json`);
    const begin = workerRunnerCommand(["feature", "begin", change, "--attempt", j.id,
      ...(j.expectedSession ? ["--session", j.expectedSession] : []), ...this.runner.storeArgs()], j.agent ?? "codex");
    const report = workerRunnerCommand(["feature", "report", change, "--attempt", j.id, "--file", input, ...this.runner.storeArgs()], j.agent ?? "codex");
    const invocation = this.runner.execution ? `Read ${fileURLToPath(new URL(`../skills/${skill}/SKILL.md`, import.meta.url))}.` : `${j.agent === "claude" || getHarness(j.agent).lifecycle?.ownership === "hook" ? "/" : "Use $"}${skill}`;
    return `${invocation}\nChange: ${change}\nAttempt: ${j.id}\n` +
      `First run: ${begin}\n` +
      `Review base: ${s.approval!.base}\nHead: ${j.base}\nFingerprint: ${j.fingerprint}\n` +
      `Role: ${j.role}. ${j.role === "review" ? "Review the entire feature; do not edit tracked files." : "Repair only the supplied blockers; do not change planning artifacts or checkboxes. Commit repairs."}\n` +
      `Findings/history: ${JSON.stringify(j.role === "repair" ? j.findings : s.jobs.filter(x => x.role === "review" && x.id !== j.id).at(-1)?.report?.findings ?? [])}\n` +
      `Report fields: attempt, session (use the session returned by begin), outcome (completed/blocked/failed), head (${j.base}), fingerprint (${j.fingerprint}), summary, verification (nonempty strings), ` +
      `${j.role === "review" ? "findings (array of {id, category: correctness/security/spec/verification/style/improvement, location, impact, correction})" : "commit (full HEAD SHA for completed repairs)"}.\n` +
      `Write JSON at ${input}; submit: ${report}. End immediately after acceptance. Do not archive, integrate, or change runner state yourself.` + readingList(this.runner, change, j.base) + pinnedPrompt(this.repo.stateDir, change) + scopedInstructionPrompt(s.approval?.instructions, j.instructionDigest);
  }
  begin(change: string, id: string, session?: string) {
    this.runner.assertExecutionAuthority(change);
    return this.updateJob(change, id, j => {
      refreshCopilotEvidence(j, this.repo.common, this.repo.stateDir);
      const copilot = j.agent === "copilot" || j.agent === "copilot-vscode";
      const identity = session ?? (copilot ? j.observedSession : j.agent === "codex" ? process.env.CODEX_THREAD_ID : undefined);
      if (copilot && (!j.identityConfirmed || identity !== j.observedSession)) throw new Error("Copilot begin requires observed hook identity");
      if (!j.setupDone || !j.worker || j.worker.exitedAt || !["manual", "launching", "running"].includes(j.phase))
        throw new Error("Feature worker must be supervised and ready before begin");
      if (this.repo.root !== j.path || !identity || !/^[a-zA-Z0-9_-]+$/.test(identity) ||
          (j.session && j.session !== identity) || (j.expectedSession && j.expectedSession !== identity))
        throw new Error("Feature session/worktree identity mismatch");
      j.session = identity; j.phase = "running";
    });
  }
  report(change: string, id: string, report: FeatureReport) {
    this.runner.assertExecutionAuthority(change);
    return this.updateJob(change, id, j => {
      if (this.read(change).jobs.filter(other => other.role === j.role).at(-1)?.id !== id)
        throw new Error("Feature job was superseded; retain historical evidence");
      validateFeatureReport(report, j.role);
      if ((!j.report && (j.phase !== "running" || j.worker?.exitedAt)) || !j.session || this.repo.root !== j.path ||
          report.attempt !== id || report.session !== j.session || report.head !== j.base || report.fingerprint !== j.fingerprint)
        throw new Error("Feature report identity or reviewed snapshot mismatch");
      if (j.report) {
        if (JSON.stringify(j.report) === JSON.stringify(report)) return;
        throw new Error("Feature report already accepted; use a new attempt");
      }
      if (report.outcome === "completed") {
        if (j.role === "review") {
          if (!clean(j.path) || git(j.path, "rev-parse", "HEAD") !== j.base ||
              git(j.path, "symbolic-ref", "--short", "HEAD") !== j.branch)
            throw new Error("Reviewer changed its checkout");
        } else this.runner.verifyResult(j, report, change);
      }
      atomic(resolve(this.repo.stateDir, "reports", `${id}.json`), report);
      j.report = report; j.phase = report.outcome;
    });
  }
  async worker(change: string, id: string) {
    const s = this.read(change);
    const captured = s.jobs.find(job => job.id === id);
    if (captured) this.runner.verifyCapturedInstructions(change, captured);
    this.current(s);
    const checkedApproval = digest(s.approval);
    const j = this.updateJob(change, id, j => {
      if (!j.setupDone || !["manual", "launching"].includes(j.phase) || j.session || j.worker)
        throw new Error("Feature worker already started or is not ready; inspect saved evidence");
      j.worker = { token: randomUUID(), log: resolve(this.repo.stateDir, "logs", `${id}.log`) };
    });
    let exitCode: number | null = null, failure: unknown;
    try {
      exitCode = await superviseWorker(j, this.repo.common, this.prompt(change, j), pid => {
        this.runner.assertExecutionAuthority(change);
        const identity = processStart(pid);
        this.updateJob(change, id, current => { current.worker!.pid = pid; current.worker!.processStart = identity; current.worker!.processPlatform = process.platform; if (current.agent === "copilot" && process.platform === "linux") current.worker!.linuxIdentity = linuxProvenance(); });
      }, (fn: (current: SupervisedSession) => void) => { this.updateJob(change, id, fn, true); }, this.runner.invocationScope(change), () => this.runner.lock(() => {
        const currentState = this.read(change); this.current(currentState);
        const current = currentState.jobs.find(candidate => candidate.id === id);
        if (!current || !["manual", "launching"].includes(current.phase) || !current.setupDone || current.worker?.exitedAt || digest(current) !== digest(j) ||
            digest(currentState.approval) !== checkedApproval || current.approvalToken !== currentState.approval!.token)
          throw new Error("Feature worker snapshot changed during provider discovery; inspect the saved reservation");
        this.runner.verifyCapturedInstructions(change, current);
        assertObservedModelPolicy(current);
      }));
    } catch (error) { failure = error; }
    this.update(change, s => {
      const current = s.jobs.find(j => j.id === id)!;
      current.worker!.exitedAt = now(); current.worker!.exitCode = exitCode;
      if (failure || exitCode !== 0 || !current.report || current.report.outcome !== "completed") {
        current.phase = current.report?.outcome === "blocked" ? "blocked" : "failed";
        s.error = current.error = String(failure ?? current.report?.summary ?? "Feature worker exited without an accepted report");
      } else if (current.role === "review") {
        // A successful report precedes process exit. Persist late checkout
        // changes as failure so offline replay never offers a rejected review.
        if (!attempt(() => clean(current.path) && git(current.path, "rev-parse", "HEAD") === current.base &&
            git(current.path, "symbolic-ref", "--short", "HEAD") === current.branch)) {
          current.phase = "failed";
          s.error = current.error = "Reviewer changed its checkout after reporting or the checkout is unavailable";
          return;
        }
        s.phase = current.report!.findings!.some(blocking) ? "fixing" : "awaiting-final-approval";
        delete s.error;
      }
    });
    if (failure) throw failure;
    return { attempt: id, exitCode, log: j.worker!.log };
  }
  prepareCopilotStop(change: string, id: string, options: { cancel: true; timeoutMs?: number }) {
    this.runner.assertExecutionAuthority(change);
    return this.runner.lock(() => {
      this.runner.assertActionIdentity(change);
      const s = this.read(change); this.current(s);
      const j = s.jobs.find(j => j.id === id);
      if (options.cancel !== true || !j || s.jobs.filter(other => other.role === j.role).at(-1)?.id !== id)
        throw new Error("Cancellation requires the current exact job and explicit consent");
      refreshCopilotEvidence(j, this.repo.common, this.repo.stateDir);
      prepareCopilotStop(j, this.repo.common, () => this.save(s), options.timeoutMs, this.repo.stateDir);
      return j;
    });
  }
  recover(change: string, id: string) {
    // This never replays dispatch. A fresh attempt requires an explicit --retry.
    return this.update(change, s => {
      this.runner.assertActionIdentity(change);
      const j = s.jobs.find(j => j.id === id);
      if (!j || j.phase === "integrated") throw new Error("No recoverable feature job");
      refreshCopilotEvidence(j, this.repo.common, this.repo.stateDir);
      if (j.worker?.linuxStop) {
        if (!preparedCopilotStopIsGone(j, this.repo.common, this.repo.stateDir))
          throw new Error("Prepared Linux cancellation remains uncertain; retain unchanged state");
        const exitedAt = now();
        j.worker.exitedAt ??= exitedAt; j.worker.exitCode = null;
        j.worker.launcher!.exitedAt ??= exitedAt; j.worker.launcher!.exitCode = null;
        delete j.worker.terminationUncertain;
        j.phase = "failed";
        return;
      }
      if (j.agent === "copilot-vscode" && agentMayBeActive(j))
        throw new Error("Editor agent activity is uncertain; retain its worktree and inspect the saved chat");
      if (j.worker?.exitedAt) {
        if (j.agent === "copilot" && j.worker.exitCode === null && !agentMayBeActive(j)) {
          j.phase = "failed";
          return;
        }
        if (j.agent !== "copilot-vscode" || !j.terminalEvidence) throw new Error("Job already exited; inspect and explicitly retry");
        j.phase = "failed"; j.error = "Editor turn stop confirmed after supervisor exit; inspect and explicitly retry";
        return;
      }
      if (j.worker?.pid) {
        const observedStart = processStart(j.worker.pid);
        if (!j.worker.processStart || (j.worker.processPlatform && j.worker.processPlatform !== process.platform) ||
            (process.platform === "win32" && /^\d+$/.test(j.worker.processStart)) || (!observedStart && !processIsGone(j.worker.pid)) || observedStart === j.worker.processStart)
          throw new Error("Worker is running or process identity is uncertain; retain its resources");
        j.worker.exitedAt = now(); j.worker.exitCode = null;
        if (process.platform === "win32" && j.agent !== "copilot-vscode" && !windowsTreeIsGone(j.worker.pid, j.worker.processStart))
          j.worker.terminationUncertain = true;
      } else if (j.worker || j.terminal.phase || j.session)
        throw new Error("Startup is ambiguous; inspect saved process/terminal evidence before recovery");
      j.phase = "failed";
      recoverCopilotLauncher(j, undefined, this.repo.common, this.repo.stateDir);
      s.error = j.error = "Interrupted job; inspect retained resources and explicitly retry";
    });
  }
  integrate(change: string, id?: string, mode?: "continue" | "abort") {
    const observed = this.read(change), execution = this.runner.read(change);
    if (!observed.transaction && mode !== "abort") {
      this.runner.checkInstructions(change, observed.approval?.instructions, observed.planningRoot);
      if (execution) this.runner.checkInstructions(change, observed.approval?.instructions, execution.integration.path);
    }
    return this.runner.lock(() => {
      this.runner.assertActionIdentity(change);
      const s = this.read(change), r = this.execution(s), path = r.integration.path;
      const tx = s.transaction;
      if (mode && !tx) throw new Error("No interrupted feature integration");
      if (mode === "abort") {
        if (git(path, "rev-parse", "HEAD") !== tx!.before) throw new Error("Repair commit exists; use --continue");
        if (attempt(() => git(path, "rev-parse", "--verify", "MERGE_HEAD"))) git(path, "merge", "--abort");
        else git(path, "reset", "--hard", tx!.before);
        delete s.transaction; this.save(s); return { aborted: true };
      }
      this.runner.assertExecutionAuthority(change);
      const j = s.jobs.find(j => j.id === (mode === "continue" ? tx!.attempt : id));
      if (!j || j.role !== "repair") throw new Error("Specify a repair --attempt");
      if (j.phase === "integrated" && !tx) return { head: r.head, alreadyIntegrated: true };
      this.successful(j);
      this.runner.verifyResult(j, j.report!, change);
      const p = this.runner.plan(change, undefined, s.planningRoot);
      approvedFeature(this.repo.stateDir, p);
      if (s.jobs.some(featureActive) || taskActive(r) || r.transaction) throw new Error("Finish active jobs first");
      if (!tx) {
        this.current(s);
        if (j.base !== r.head || j.fingerprint !== s.approval!.fingerprint) throw new Error("Repair base or plan is stale");
        s.transaction = { attempt: j.id, before: r.head, marker: `openspec-runner-repair:${j.id}`, phase: "merging" };
        this.save(s);
      }
      const transaction = s.transaction!;
      try {
        const head = git(path, "rev-parse", "HEAD");
        if (head === transaction.before) {
          if (transaction.phase === "merging" && !attempt(() => git(path, "rev-parse", "--verify", "MERGE_HEAD"))) {
            if (!clean(path)) throw new Error("Unexpected integration edits before repair merge");
            git(path, "merge", "--no-ff", "--no-commit", j.report!.commit!);
          }
          if (git(path, "diff", "--name-only", "--diff-filter=U")) throw new Error("Resolve repair conflicts then feature integrate --continue");
          transaction.phase = "checking"; this.save(s);
          verify(this.runner, r, p.config.verifyIntegration, "repair", j.id, transaction.before);
          if (this.runner.plan(change, undefined, path).fingerprint !== p.fingerprint ||
              git(path, "diff", "HEAD", "--name-only", "--", `openspec/changes/${change}`, "openspec/runner.yaml", "openspec/config.yaml"))
            throw new Error("Repair integration changed planning artifacts");
          if (git(path, "diff", "--name-only") || git(path, "ls-files", "--others", "--exclude-standard"))
            throw new Error("Repair checks left changes to inspect before --continue");
          if (this.runner.execution) assertStoreCodeIndex(path);
          transaction.phase = "committing"; this.save(s);
          git(path, "commit", "-m", `Repair OpenSpec feature ${change}\n\n${transaction.marker}`);
        } else if (git(path, "log", "-1", "--format=%B").includes(transaction.marker) &&
            git(path, "rev-parse", "HEAD^1") === transaction.before && clean(path)) {
          git(path, "merge-base", "--is-ancestor", j.report!.commit!, head);
          if (this.runner.execution) assertStoreCodeHistory(path, transaction.before, head);
        } else throw new Error("Unexpected repair integration HEAD; inspect before recovery");
        if (this.runner.plan(change, undefined, path).fingerprint !== s.approval!.fingerprint) throw new Error("Recovered repair changed planning or preset sources");
        r.head = git(path, "rev-parse", "HEAD"); delete r.completion;
        this.runner.save(r);
        j.phase = "integrated"; delete s.transaction; delete s.finalApproval; delete s.error;
        s.phase = "reviewing"; this.save(s);
        return { head: r.head, branch: r.integration.branch, next: "feature review" };
      } catch (error: any) { s.error = error.message; this.save(s); throw error; }
    });
  }
  finalPreview(change: string, archiveState?: ReturnType<Runner["requireState"]>) {
    const s = this.read(change);
    this.runner.checkInstructions(change, s.approval?.instructions, s.planningRoot);
    const execution = this.runner.read(change);
    if (execution) this.runner.checkInstructions(change, s.approval?.instructions, execution.integration.path);
    if (s.delegated) throw new Error("Delegated assignment stops before final approval/archive; export to coordinator");
    const { p, r } = this.allImplemented(s), review = this.review(s);
    if (s.archive || s.phase === "completed") throw new Error("Feature has entered archival");
    if (review.report!.findings!.some(blocking)) throw new Error("Blocking review findings remain");
    const checks = verify(this.runner, archiveState ?? r, p.config.verifyIntegration, archiveState ? "pre-archive" : "final", review.id, r.head);
    this.current(s);
    run("openspec", ["validate", change, "--strict", "--json"], r.integration.path);
    const snapshot = { head: r.head, review: review.id, approval: s.approval!.token,
      summary: review.report!.summary, findings: review.report!.findings, verification: review.report!.verification };
    const index = scenarioIndex(this.runner, change, r.head);
    const scenarioCoverage = { target: r.head, source: "preview", rows: projectCoverage(index.rows, r.head, checks), gaps: index.gaps };
    const specPrefix = `openspec/changes/${change}/specs/`;
    return { ...snapshot, token: digest(snapshot), scenarioCoverage, branch: r.integration.branch,
      archive: { change, synchronizeSpecs: true, worktree: r.integration.path,
        source: `openspec/changes/${change}`, destinationRoot: "openspec/changes/archive",
        canonicalSpecs: p.files.map(file => file.replaceAll("\\", "/")).filter(file => file.startsWith(specPrefix))
          .map(file => `openspec/specs/${file.slice(specPrefix.length)}`) } };
  }
  approveFinal(change: string, token: string) {
    requireClear(localRunnerGate(this.runner, change));
    this.finalPreview(change);
    return this.runner.lock(() => {
      this.runner.assertActionIdentity(change);
      const preview = this.finalPreview(change);
      if (!token || token !== preview.token) throw new Error("Final approval token is stale; review the current result again");
      const s = this.read(change);
      s.finalApproval = { token, head: preview.head, review: preview.review, at: now() };
      s.phase = "awaiting-final-approval"; delete s.error; this.save(s);
      return s.finalApproval;
    });
  }
  archivePreview(change: string) {
    const s = this.read(change);
    if (s.delegated) throw new Error("Delegated assignment cannot archive");
    if (s.archive || s.phase === "completed") return { archive: s.archive, phase: s.phase, recovery: s.phase !== "completed" };
    const preview = this.finalPreview(change);
    return { ...preview, approved: s.finalApproval?.token === preview.token };
  }
  archive(change: string) {
    requireClear(localRunnerGate(this.runner, change));
    const result = this.archiveCore(change);
    return { ...result, summary: safeSummary({ cwd: this.repo.root, change, execution: this.runner.execution }) };
  }
  private archiveCore(change: string) {
    const observed = this.read(change), execution = this.runner.read(change);
    if (!observed.archive) this.finalPreview(change);
    else if (observed.archive.phase === "started" && execution && existsSync(resolve(execution.integration.path, "openspec/changes", change))) {
      this.runner.checkInstructions(change, observed.approval?.instructions, observed.planningRoot);
      this.runner.checkInstructions(change, observed.approval?.instructions, execution.integration.path);
    }
    return this.runner.lock(() => {
      this.runner.assertActionIdentity(change);
      const s = this.read(change), r = this.execution(s), path = r.integration.path;
      if (s.delegated) throw new Error("Delegated assignment cannot archive or complete the shared feature");
      if (s.phase === "completed") return { completed: true, archive: s.archive, branch: r.integration.branch };
      if (git(path, "symbolic-ref", "--short", "HEAD") !== r.integration.branch)
        throw new Error("Integration worktree changed branches; inspect before archival");
      if (!s.archive) {
        const preview = this.finalPreview(change, r);
        if (s.finalApproval?.token !== preview.token) throw new Error("Final user approval is required before archival");
        if (!s.approval!.instructions) readOperation(path, "archive", change);
        const dir = resolve(path, "openspec/changes/archive");
        assertArchiveDestination(path, change);
        s.archive = { ...(hasActions(s.approval!.instructions?.archive) ?
          { operationId: randomUUID(), targetId: change, approvalToken: preview.token } : {}), before: r.head, marker: `openspec-runner-archive:${randomUUID()}`, phase: "started",
          directories: existsSync(dir) ? readdirSync(dir) : [] };
        s.phase = "archiving"; this.save(s);
      }
      const tx = s.archive;
      const gate = (at: "before" | "completed") => {
        if (!tx.operationId) return;
        if (tx.approvalToken !== s.finalApproval?.token || tx.targetId !== change || tx.before !== r.head)
          throw new Error("Archive authority changed since approval");
        const owner = { ...localOwner(this.repo.root, change), underRunnerLock: true };
        const lifecycle = archiveGate(owner, change, tx.operationId, at, s.approval!.instructions!.archive);
        if (lifecycle.status === "pending") return { lifecycle, completed: false, archive: tx, branch: r.integration.branch };
      };
      try {
        let head = git(path, "rev-parse", "HEAD");
        if (head === tx.before) {
          if (tx.phase === "started" && existsSync(resolve(path, "openspec/changes", change))) {
            if (!clean(path)) throw new Error("Partial archival edits require inspection; finish OpenSpec archival before retrying");
            this.runner.checkInstructions(change, s.approval!.instructions, path);
            if (!s.approval!.instructions) readOperation(path, "archive", change);
            if (tx.running) throw new Error("Ambiguous archive command; inspect the worktree and finish archival manually");
            assertArchiveDestination(path, change);
            const pause = gate("before");
            if (pause) return pause;
            if (tx.operationId) { tx.running = true; this.save(s); }
            run("openspec", ["archive", change, "--yes", "--json"], path);
          }
          if (existsSync(resolve(path, "openspec/changes", change))) throw new Error("OpenSpec did not archive the active change");
          if (tx.operationId && tx.phase === "started" && !tx.running)
            throw new Error("Unexpected archive move before action consent; inspect the checkout");
          const archiveDir = resolve(path, "openspec/changes/archive");
          const candidates = readdirSync(archiveDir).filter(n => !tx.directories.includes(n) && (n === change || n.endsWith(`-${change}`)));
          if (candidates.length !== 1) throw new Error("Cannot identify unique archive output; inspect before recovery");
          const destination = `openspec/changes/archive/${candidates[0]}`;
          if (tx.path && tx.path !== destination) throw new Error("Archive destination changed after move");
          tx.path = destination;
          const changed = [...git(path, "diff", "HEAD", "--name-only", "--no-renames").split("\n"),
            ...git(path, "ls-files", "--others", "--exclude-standard").split("\n")].filter(Boolean);
          if (changed.some(name => !name.startsWith(`openspec/changes/${change}/`) &&
              !name.startsWith(`${tx.path}/`) && !name.startsWith("openspec/specs/")))
            throw new Error("Archival changed files outside the change and canonical specs");
          run("openspec", ["validate", "--all", "--strict", "--json"], path);

          git(path, "add", "--all", "--", "openspec/changes");
          if (existsSync(resolve(path, "openspec/specs"))) git(path, "add", "--", "openspec/specs");
          const tree = git(path, "write-tree");
          if (git(path, "rev-parse", `${tree}:${tx.path}`) !== git(path, "rev-parse", `${tx.before}:openspec/changes/${change}`))
            throw new Error("Archived artifacts differ from the approved artifacts");
          if (tx.tree && tx.tree !== tree) throw new Error("Archive tree changed since verified move");
          tx.tree = tree; tx.phase = "produced"; delete tx.running; this.save(s);
          const pause = gate("completed");
          if (pause) return pause;
          tx.phase = "committing"; this.save(s);
          git(path, "commit", "-m", `Archive OpenSpec feature ${change}\n\n${tx.marker}`);
          head = git(path, "rev-parse", "HEAD");
        }
        if (tx.phase !== "committing" && tx.phase !== "committed") throw new Error("Premature archive commit; inspect pending actions");
        if (!git(path, "log", "-1", "--format=%B").includes(tx.marker) ||
            git(path, "rev-parse", "HEAD^1") !== tx.before || git(path, "rev-parse", "HEAD^{tree}") !== tx.tree || !clean(path))
          throw new Error("Unexpected archive commit or worktree; inspect before recovery");
        tx.commit = head; tx.phase = "committed"; this.save(s);
        if (s.planningRoot !== path && this.runner.plan(change).fingerprint !== s.approval!.fingerprint)
          throw new Error("Planning artifacts changed during archival");
        verify(this.runner, r, s.approval!.verifyIntegration, "post-archive", tx.marker, head);
        run("openspec", ["validate", "--all", "--strict", "--json"], path);
        if (!clean(path) || git(path, "rev-parse", "HEAD") !== head) throw new Error("Post-archive checks changed the integration worktree");
        r.head = head;
        r.completion = { head, fingerprint: r.fingerprint, tasks: Object.keys(s.approval!.tasks) };
        this.runner.save(r);
        s.phase = "completed"; s.completedAt = now(); delete s.error; this.save(s);
        return { completed: true, branch: r.integration.branch, head, archive: tx, cleanup: r.cleanupResults };
      } catch (error: any) { s.error = error.message; this.save(s); throw error; }
    });
  }
}
