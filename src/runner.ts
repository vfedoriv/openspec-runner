import { readingList } from "./scenario-coverage.js";
import { verify, type RunRef } from "./verification-runs.js";
import { localRunnerReferences, localRunnerGate, localRunnerFollowup } from "./runner-hooks.js";
import { applyGate, hasActions, requireClear, workflowStatus } from "./lifecycle-workflow.js";
import { localOwner } from "./lifecycle-journal.js";
import { hashParts } from "./lifecycle-actions.js";
import { readPlanDiff } from "./plan-diff-cli.js";
import { readInventory, saveInventory } from "./plan-diff.js";
import { decodeInstructionSnapshot, scopedInstructionPrompt, assertExecutableInstructions, type InstructionSnapshot } from "./openspec-snapshot.js";
import { resolveInstructionSnapshot, instructionInputsIdentity } from "./openspec-presets.js";
import { readMachineMap } from "./repository-map.js";
import { copilotDeploymentCapabilities } from "./harnesses/copilot.js";
import { validateResolvedSettings } from "./harnesses/types.js";
import { assertSettingsPolicy, assertObservedModelPolicy, createPolicyPreflight } from "./model-policy-enforcement.js";
import { decodeModelPolicySnapshot } from "./model-policy.js";
import type { ModelPolicySnapshot, ObservedModelPolicyViolation } from "./model-policy-types.js";
import { stableDigest } from "./coordination-state.js";
import { withOptionalStoreSettingsMutation } from "./store-settings-mutation.js";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
} from "node:fs";
import { resolve, join, dirname } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { safeSummary } from "./summary-service.js";
import { fileURLToPath } from "node:url";
import { inspectCleanup, removeInspectedWorktree, type CleanupResult, type CleanupOptions } from "./cleanup.js";
import { closeInspectedTerminal } from "./terminal-cleanup.js";
import { superviseWorker } from "./worker.js";
import { processStart } from "./processes.js";
import { readComponentBinding } from "./component-state.js";
import { assertStoreBindingAuthority, resolveExecutionContext, type ExecutionContext } from "./execution-context.js";
import { loadSourcePlan } from "./planning-source.js";
import { assertStoreCodeHistory, assertStoreCodeIndex } from "./store-submission.js";
import { samePath } from "./platform-paths.js";
import { linuxProvenance, processIsGone, windowsTreeIsGone } from "./platform-process.js";
import {
  atomic,
  json,
  git,
  run,
  clean,
  shellCommand,
  workerRunnerCommand,
  repository,
  locked,
  attempt,
} from "./system.js";
import {
  loadPlan,
  assertCommitted,
  readiness,
  tasksFrom,
  type Plan,
} from "./plan.js";
import type { HarnessSettings, WorkerReceipt, StoreInvocationScope } from "./harnesses/types.js";
import { preparedCopilotStopIsGone, prepareCopilotStop, validateLinuxWorker, completionProblem, agentMayBeActive, refreshCopilotEvidence } from "./harnesses/lifecycle.js";
import { getHarness } from "./harnesses/registry.js";
import { readFeature, implementationGate, settingsIdentity, invalidateFeature, activeFeatureJobs, pinnedPrompt, type FeatureJob } from "./feature-state.js";
import {
  createWorktree,
  startTerminal,
  attachTerminal,
  selectTerminal,
  terminalAdapter,
  type Workspace,
  type Terminal,
} from "./adapters.js";
export interface Report {
  attempt: string;
  task: string;
  session: string;
  outcome: "completed" | "failed" | "blocked";
  commit?: string;
  summary: string;
  verification: string[];
}
export interface TaskAttempt extends Workspace {
  instructionDigest?: string;
  instructionObservation?: string;
  modelPolicy: ModelPolicySnapshot | null;
  modelPolicyViolation?: ObservedModelPolicyViolation;
  taskType?: string;
  id: string;
  task: string;
  description: string;
  fingerprint: string;
  settings: HarnessSettings;
  /** Immutable harness selected for the batch containing this attempt. */
  agent?: string;
  harness?: string;
  batch?: string;
  expectedSession?: string;
  observedSession?: string;
  identityConfirmed?: boolean;
  terminalEvidence?: { type: string; subtype?: string; metadata?: Record<string, unknown> };
  parallel: boolean;
  phase:
    | "preparing"
    | "manual"
    | "launching"
    | "running"
    | "completed"
    | "failed"
    | "blocked"
    | "integrated"
    | "stale";
  terminal: Terminal;
  session?: string;
  report?: Report;
  error?: string;
  cleaned?: boolean;
  setupDone?: boolean;
  integrationCommit?: string;
  runnerSequence?: number;
  runnerApproval?: string;
  gitDir?: string;
  worker?: WorkerReceipt;
}
interface Transaction {
  tasks: string[];
  current: string;
  before: string;
  phase: "merging" | "checking" | "committing";
  marker: string;
}
export interface State {
  verificationRuns?: RunRef[];
  inventoryDigest?: string;
  instructions?: InstructionSnapshot;
  presetMapPath?: string;
  version: 1 | 2;
  change: string;
  fingerprint: string;
  integration: Workspace;
  head: string;
  baseline: string[];
  attempts: TaskAttempt[];
  batches?: Array<{ id: string; harness: string; attempts: string[] }>;
  transaction?: Transaction;
  cleanupBatch?: string[];
  planTasks?: string[];
  completion?: { tasks: string[]; fingerprint: string; head: string };
  cleanupResults?: CleanupResult[];
}
export interface RecoveryEntry {
  kind: "integration" | "cleanup" | "worker";
  task?: string;
  attempt?: string;
  worktree?: string;
  log?: string;
  evidence: string;
  next: string;
  argv: string[];
}

export function integrationRecovery(change: string, worktree: string, phase: string, options: {
  task?: string; attempt?: string; managed?: boolean;
}): RecoveryEntry {
  const unresolved = attempt(() => git(worktree, "ls-files", "--unmerged"));
  return {
    kind: "integration", task: options.task, attempt: options.attempt, worktree,
    evidence: `Recorded phase: ${phase}. ${unresolved === undefined ? "Git conflict evidence unavailable." :
      unresolved ? "Git index contains unresolved conflicts." : "Git index contains no unresolved conflicts."}`,
    next: unresolved ? "Resolve and stage conflicts in the integration worktree, then continue." :
      "Inspect the integration worktree and address any failed checks before continuing.",
    argv: [...(options.managed ? ["feature"] : []), "integrate", change, "--continue"],
  };
}

export function workerRecovery(change: string, a: TaskAttempt | FeatureJob, managed: boolean): RecoveryEntry | undefined {
  if (!a.report || a.phase === "integrated" || ("cleaned" in a && a.cleaned)) return;
  const completed = a.report.outcome === "completed";
  const problem = completed ? completionProblem(a) : undefined;
  const waiting = a.worker?.terminationUncertain ? "Worker termination is uncertain." :
    a.worker && !a.worker.exitedAt ? "No supervised exit receipt has been recorded." :
    completed && managed && !a.worker?.exitedAt ? "A successful supervised exit receipt is required." :
    completed && problem ? problem : agentMayBeActive(a) ? "Matching agent stop evidence is still required." : undefined;
  if (!waiting) return;
  return {
    kind: "worker", task: "task" in a ? a.task : undefined, attempt: a.id, worktree: a.path, log: a.worker?.log,
    evidence: `Report accepted (${a.report.outcome}). ${waiting}`,
    next: `Inspect the saved session or log and refresh status before ${completed ? "integration or advancing the feature" : "retrying"}.`,
    argv: [...(managed ? ["feature"] : []), "status", change, "--json"],
  };
}

export interface NextAction {
  launch?: string[];
  integrate?: string[];
  blocker?: { message: string; argv?: string[] };
}
const active = (a: TaskAttempt) =>
  ["preparing", "manual", "launching", "running"].includes(a.phase);

function record(value: unknown): value is Record<string, any> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function hasKnownHarness(id: string): boolean {
  try {
    getHarness(id);
    return true;
  } catch {
    return false;
  }
}

/** Decode the current persisted contract without writing during read-only commands. */
export function decodeState(raw: unknown): State {
  if (!record(raw) || raw.version !== 2)
    throw new Error(
      `Unsupported runner state version; regenerate and obtain fresh approval: ${record(raw) ? String(raw.version) : "unknown"}`,
    );
  if (typeof raw.change !== "string" || !Array.isArray(raw.attempts))
    throw new Error("Invalid runner state: change and attempts are required");
  if (raw.instructions !== undefined) decodeInstructionSnapshot(raw.instructions);
  const attempts = raw.attempts.map((attempt: any) => {
    if (!record(attempt) || typeof attempt.id !== "string" || typeof attempt.task !== "string")
      throw new Error("Invalid runner state attempt identity");
    if (attempt.agent !== undefined && attempt.harness !== undefined && attempt.agent !== attempt.harness)
      throw new Error(`Attempt has conflicting harness identities: ${attempt.id}`);
    if (attempt.instructionDigest !== undefined && !/^[a-f0-9]{64}$/.test(attempt.instructionDigest)) throw new Error("Invalid attempt instruction digest");
    if (!Object.hasOwn(attempt, "modelPolicy")) throw new Error("Unsupported attempt snapshot; regenerate and obtain fresh approval");
    if (attempt.modelPolicy !== null) decodeModelPolicySnapshot(attempt.modelPolicy);
    if (attempt.taskType !== undefined && (typeof attempt.taskType !== "string" || !attempt.taskType.trim())) throw new Error("Invalid attempt taskType");
    if (attempt.settings?.harness !== undefined && (attempt.agent ?? attempt.harness) !== undefined && attempt.settings.harness !== (attempt.agent ?? attempt.harness))
      throw new Error(`Attempt settings have conflicting harness identity: ${attempt.id}`);
    validateResolvedSettings({ ...attempt.settings, harness: attempt.settings?.harness ?? attempt.agent ?? attempt.harness ?? "codex" });
    validateLinuxWorker(attempt.worker);
    return {
      ...attempt,
      agent: attempt.agent ?? attempt.harness ?? "codex",
      harness: attempt.harness ?? attempt.agent ?? "codex",
    } as TaskAttempt;
  });
  if (new Set(attempts.map((attempt) => attempt.id)).size !== attempts.length)
    throw new Error("Duplicate runner state attempt ID");
  const batches = raw.batches;
  if (!Array.isArray(batches)) throw new Error("Version 2 runner state requires batches");
  const byId = new Map<string, { id: string; harness: string; attempts: string[] }>();
  for (const batch of batches) {
    if (!record(batch) || typeof batch.id !== "string" || typeof batch.harness !== "string" || !Array.isArray(batch.attempts))
      throw new Error("Invalid runner state batch");
    if (!hasKnownHarness(batch.harness)) throw new Error(`Unknown harness in runner state: ${batch.harness}`);
    if (byId.has(batch.id)) throw new Error(`Duplicate runner state batch: ${batch.id}`);
    byId.set(batch.id, batch as { id: string; harness: string; attempts: string[] });
  }
  const memberships = new Map<string, string>();
  for (const batch of byId.values()) {
    for (const id of batch.attempts) {
      if (memberships.has(id)) throw new Error(`Attempt belongs to multiple batches: ${id}`);
      memberships.set(id, batch.id);
    }
  }
  for (const current of attempts) {
    const batchId = current.batch ?? memberships.get(current.id);
    if (!batchId) throw new Error(`Attempt is not assigned to a batch: ${current.id}`);
    const batch = byId.get(batchId);
    if (!batch || batch.harness !== (current.agent ?? "codex"))
      throw new Error(`Attempt/batch harness mismatch: ${current.id}`);
    current.batch = batchId;
    if (!batch.attempts.includes(current.id)) batch.attempts.push(current.id);
  }
  const attemptIds = new Set(attempts.map((current) => current.id));
  for (const [id] of memberships)
    if (!attemptIds.has(id)) throw new Error(`Batch references unknown attempt: ${id}`);
  return { ...raw, version: 2, attempts, batches: [...byId.values()] } as State;
}
export function launchIdentity(preview: ReturnType<Runner["preview"]>, defaults: ReadonlyMap<string, string>): string {
  return createHash("sha256").update(JSON.stringify({
    ...preview,
    tasks: preview.tasks.map(task => ({
      ...task,
      settings: { ...task.settings, effort: task.settings.effort ?? defaults.get(task.settings.model) },
    })),
  })).digest("hex");
}

export class Runner {
  repo: ReturnType<typeof repository>;
  readonly execution?: ExecutionContext;
  private lockDepth = 0;
  private instructionChecks = new Map<string, { identity: string; instructions?: InstructionSnapshot }>();
  constructor(cwd = process.cwd(), private readonly expectedState?: string, execution?: ExecutionContext, readonly presetMapPath?: string) {
    this.repo = repository(cwd);
    if (execution?.store) {
      if (execution.planningSource.kind !== "store" || !samePath(this.repo.common, execution.implementation.common))
        throw new Error("Store execution belongs to another code repository");
      this.execution = resolveExecutionContext({ implementationRoot: cwd, change: execution.planningSource.change,
        store: { ...execution.store, source: structuredClone(execution.planningSource) } });
      if (!samePath(execution.runtimeDir, this.execution.runtimeDir) || !samePath(execution.worktreeRoot, this.execution.worktreeRoot))
        throw new Error("Store execution runtime differs from its selected owner");
      this.repo = { ...this.repo, stateDir: this.execution.runtimeDir };
    }
  }
  plan(change: string, executionDraft?: string, checkout = this.repo.root): Plan {
    if (!this.execution) return loadPlan(checkout, change, executionDraft);
    if (change !== this.execution.planningSource.change || executionDraft !== undefined)
      throw new Error("Store assignment planning inputs are immutable");
    return loadSourcePlan(this.execution.planningSource);
  }
  resolveInstructions(change: string, checkout = this.repo.root): InstructionSnapshot | undefined {
    const feature = readFeature(this.repo.stateDir, change);
    if (this.execution || feature?.delegated) { assertExecutableInstructions(feature?.approval?.instructions); return feature?.approval?.instructions; }
    const mapPath = this.presetMapPath ?? feature?.presetMapPath ?? this.read(change)?.presetMapPath;
    const repositories = mapPath ? readMachineMap(mapPath) : undefined;
    const key = JSON.stringify([checkout, change]);
    const identity = instructionInputsIdentity(checkout, change, repositories);
    if (this.lockDepth) {
      const checked = this.instructionChecks.get(key);
      if (!checked || checked.identity !== identity) throw new Error("Instruction inputs changed before publication; preview again");
      return checked.instructions;
    }
    const instructions = resolveInstructionSnapshot(checkout, change, undefined, repositories);
    if (identity !== instructionInputsIdentity(checkout, change, repositories)) throw new Error("Instruction inputs changed during resolution; preview again");
    this.instructionChecks.set(key, { identity, instructions });
    return instructions;
  }
  checkInstructions(change: string, approved?: InstructionSnapshot, checkout = this.repo.root) {
    const current = this.resolveInstructions(change, checkout);
    if (current?.digest !== approved?.digest) throw new Error("Effective instructions changed; reconcile and renew approval before execution");
    return current;
  }
  instructionObservation(change: string, checkout: string) {
    const feature = readFeature(this.repo.stateDir, change), state = this.read(change);
    if (this.execution || feature?.delegated) return undefined;
    const mapPath = this.presetMapPath ?? feature?.presetMapPath ?? state?.presetMapPath;
    return instructionInputsIdentity(checkout, change, mapPath ? readMachineMap(mapPath) : undefined);
  }
  verifyCapturedInstructions(change: string, attempt: Pick<TaskAttempt, "instructionDigest" | "instructionObservation" | "path">) {
    const state = this.requireState(change);
    assertExecutableInstructions(state.instructions);
    if (state.instructions?.digest !== attempt.instructionDigest) throw new Error("Attempt instruction digest differs from current approval");
    if (attempt.instructionObservation && this.instructionObservation(change, attempt.path) !== attempt.instructionObservation) throw new Error("Local instruction sources changed; renew approval before resuming");
  }
  private verifyTaskInstructions(change: string, attempt: TaskAttempt) {
    this.verifyCapturedInstructions(change, attempt);
    const state = this.requireState(change);
    if (state.instructions && hasActions(state.instructions.apply) && !readFeature(this.repo.stateDir, change)?.delegated)
      requireClear(applyGate(localOwner(this.repo.root, change), change, hashParts(state.fingerprint, state.instructions.digest), "ready"));
  }
  private assertPlanCommitted(plan: Plan, ref = "HEAD") {
    if (!this.execution) assertCommitted(this.repo.root, plan, ref);
  }
  assertExecutionAuthority(change: string) {
    if (!this.execution) return;
    assertStoreBindingAuthority(this.execution, change);
  }
  storeArgs(): string[] {
    const scope = this.execution?.store;
    return scope ? ["--store", scope.storeRoot, "--feature", scope.featureId, "--component", scope.componentId, "--assignment", scope.assignmentId] : [];
  }
  scopeCommand(argv: string[]): string[] {
    return this.execution && !argv.includes("--store") ? [...argv, ...this.storeArgs()] : argv;
  }
  private scopeNextAction(next: NextAction): NextAction {
    return { ...next, ...(next.launch ? { launch: this.scopeCommand(next.launch) } : {}),
      ...(next.integrate ? { integrate: this.scopeCommand(next.integrate) } : {}),
      ...(next.blocker?.argv ? { blocker: { ...next.blocker, argv: this.scopeCommand(next.blocker.argv) } } : {}) };
  }
  invocationScope(change: string): StoreInvocationScope | undefined {
    const scope = this.execution?.store;
    if (!scope) return undefined;
    const binding = readComponentBinding({ stateDir: this.repo.stateDir, change });
    if (!binding || binding.assignmentId !== scope.assignmentId) throw new Error("Store worker scope differs from its imported binding");
    return { root: scope.storeRoot, common: repository(scope.storeRoot).common,
      runtimeDir: this.repo.stateDir, contextPaths: binding.contextPaths,
      selection: { ...scope, change } };
  }
  actionIdentity(change: string, executionDraft?: string): string {
    const plan = this.plan(change, executionDraft);
    const state = this.read(change);
    const integrationHead = state && attempt(() => git(state.integration.path, "rev-parse", "HEAD"));
    return createHash("sha256").update(JSON.stringify([
      this.repo.root, git(this.repo.root, "rev-parse", "HEAD"), plan.fingerprint,
      state, integrationHead, readFeature(this.repo.stateDir, change),
    ])).digest("hex");
  }
  assertActionIdentity(change: string) {
    if (this.expectedState && this.actionIdentity(change) !== this.expectedState)
      throw new Error("Runner state changed; refresh and review the action again");
  }
  private ensureRuntimeExcluded() {
    if (this.execution) return;
    const exclude = resolve(this.repo.common, "info", "exclude"),
      marker = ".openspec-runner/",
      current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    if (current.split("\n").some((line) => line.trim() === marker)) return;
    const prefix = current && !current.endsWith("\n") ? "\n" : "";
    writeFileSync(
      exclude,
      `${current}${prefix}# OpenSpec runner runtime worktrees\n${marker}\n`,
    );
  }
  private worktreePath(change: string, ...parts: string[]) {
    // Claude Code protects .git paths from automatic edits. Keep durable
    // runner state in repo.common, but put agent workspaces and report inputs
    // in a sibling runtime directory inside the repository root.
    const local = readFeature(this.repo.stateDir, change)?.delegated?.resources;
    return resolve(local?.worktreeRoot ?? this.execution?.worktreeRoot ?? resolve(this.repo.root, ".openspec-runner", "worktrees"), ...parts);
  }
  path(change: string) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(change))
      throw new Error("Invalid change name");
    return join(this.repo.stateDir, `${change}.json`);
  }
  read(change: string): State | undefined {
    const p = this.path(change);
    return existsSync(p) ? decodeState(json<unknown>(p)) : undefined;
  }
  save(s: State) {
    const path = this.path(s.change);
    if (existsSync(path)) {
      try {
        const previous = json<any>(path);
        const backup = `${path}.v1-backup`;
        if (previous.version === 1 && !existsSync(backup))
          writeFileSync(backup, JSON.stringify(previous, null, 2) + "\n", { mode: 0o600 });
      } catch {
        // The decoder remains the authority for reporting malformed state.
      }
    }
    if (s.instructions?.runnerHooks) {
      let sequence = Math.max(0, ...s.attempts.map(a => a.runnerSequence ?? 0));
      for (const a of s.attempts) if (a.instructionDigest === s.instructions.digest && a.runnerSequence === undefined &&
          (a.integrationCommit || a.worker?.exitedAt && (a.phase === "failed" || a.worker.exitCode !== 0))) a.runnerSequence = ++sequence;
    }
    const normalized = decodeState({ ...s, version: s.version });
    atomic(path, { ...normalized, version: 2 });
  }
  get inMutation() { return this.lockDepth > 0; }
  lock<T>(fn: () => T) {
    return locked(this.repo.stateDir, () => {
      this.lockDepth++;
      try { return fn(); } finally { this.lockDepth--; }
    });
  }
  private updateAttempt(
    change: string,
    id: string,
    update: (attempt: TaskAttempt) => void,
    skipUnchanged = false,
  ) {
    return this.lock(() => {
      const state = this.requireState(change),
        current = state.attempts.find((attempt) => attempt.id === id);
      if (!current) throw new Error(`Attempt is no longer registered: ${id}`);
      const before = skipUnchanged ? JSON.stringify(current) : undefined;
      update(current);
      if (!skipUnchanged || JSON.stringify(current) !== before) this.save(state);
      return current;
    });
  }
  latest(s: State, id: string) {
    return s.attempts.filter((a) => a.task === id).at(-1);
  }
  requireState(change: string) {
    const binding = readComponentBinding({ stateDir: this.repo.stateDir, change });
    if (binding?.phase === "retiring" || binding?.phase === "retired") throw new Error("Delegated component binding is retiring or retired; old execution is closed");
    const s = this.read(change);
    if (!s) throw new Error("No execution state; launch a batch first");
    return s;
  }
  satisfied(s: State, id: string) {
    return (
      s.baseline.includes(id) || this.latest(s, id)?.phase === "integrated"
    );
  }
  drift(p: Plan, s: State) {
    if (p.fingerprint !== s.fingerprint)
      throw new Error(
        "Planning artifacts changed. Finish/report active sessions, then run reconcile before launching or integrating.",
      );
  }
  recovery(change: string): RecoveryEntry[] {
    const state = this.read(change);
    if (!state) return [];
    const managed = !!readFeature(this.repo.stateDir, change);
    const entries = state.attempts.flatMap(a => workerRecovery(change, a, managed) ?? []);
    const tx = state.transaction;
    if (tx) entries.unshift(integrationRecovery(change, state.integration.path, tx.phase,
      { task: tx.current, attempt: this.latest(state, tx.current)?.id }));
    else if (state.cleanupBatch) entries.unshift({
      kind: "cleanup", worktree: state.integration.path, evidence: "Post-integration cleanup is pending.",
      next: "Continue integration to resume cleanup.", argv: ["integrate", change, "--continue"],
    });
    return entries.map(entry => ({ ...entry, argv: this.scopeCommand(entry.argv) }));
  }
  status(change: string) {
    const feature = readFeature(this.repo.stateDir, change);
    if (feature && ((!this.execution && (!existsSync(resolve(this.repo.root, "openspec/changes", change, "tasks.md")) ||
        !existsSync(resolve(this.repo.root, "openspec/changes", change, "execution.yaml")))) || feature.archive))
      return { change, feature, recovery: this.recovery(change), integration: this.read(change)?.integration, head: this.read(change)?.head,
        next: `openspec-runner feature status ${change} --json` };
    const p = this.plan(change),
      s = this.read(change);
    const drift = !!s && s.fingerprint !== p.fingerprint;
    const record = feature?.approval ?? s;
    let advisoryDrift = false;
    if (!this.execution && record?.inventoryDigest && record.fingerprint === p.fingerprint) {
      try {
        const evidence = readInventory(this.repo.stateDir, record.inventoryDigest);
        advisoryDrift = evidence.files["openspec/config.yml"] !== p.fileDigests?.["openspec/config.yml"];
      } catch { advisoryDrift = true; }
    }
    const comparison = drift || this.execution || advisoryDrift || record && record.fingerprint !== p.fingerprint
      ? readPlanDiff({ cwd: this.repo.root, change, execution: this.execution, refresh: false }) : undefined;
    const planDiff = comparison && (comparison.entries.length || comparison.errors || comparison.baseline === "unavailable")
      ? { count: comparison.errors || comparison.baseline === "unavailable" ? null : comparison.entries.length,
        argv: this.scopeCommand(["plan", "diff", change, "--json"]) } : undefined;
    const tasks = p.tasks.map((t) => ({
      ...t,
      ...(this.execution && s ? { completed: this.satisfied(s, t.id) } : {}),
      assignment: p.assignments[t.id],
      ready:
        (!feature || (feature.phase === "implementing" && !feature.invalidated &&
          feature.approval?.fingerprint === p.fingerprint)) &&
        (!s || s.fingerprint === p.fingerprint) &&
        !s?.transaction &&
        !(s ? this.satisfied(s, t.id) || this.latest(s, t.id) : t.completed) &&
        p.assignments[t.id].dependsOn.every((d) =>
          s ? this.satisfied(s, d) : p.tasks.find((x) => x.id === d)?.completed,
        ),
      attempts: s?.attempts.filter((a) => a.task === t.id) ?? [],
    }));
    return {
      change,
      feature,
      runnerEvents: localRunnerReferences(this.repo.root, change, s, feature).runnerEvents,
      lifecycle: feature?.delegated ? undefined : workflowStatus(this.repo.root, change, record?.instructions, !!s && p.tasks.every(t => this.satisfied(s, t.id))).lifecycle,
      agent: p.agent,
      harness: p.agent,
      batches: s?.batches,
      drift,
      planDiff,
      integration: s?.integration,
      head: s?.head,
      transaction: s?.transaction,
      recovery: this.recovery(change),
      cleanup: s?.cleanupResults,
      tasks,
      nextAction: !feature || feature.phase === "implementing"
        ? this.scopeNextAction(this.suggestActions(p, s, tasks.filter(t => t.ready).map(t => t.id)))
        : undefined,
    };
  }
  runningAttempts() {
    return this.storedAttempts().filter(active);
  }
  private storedAttempts() {
    if (!existsSync(this.repo.stateDir)) return [];
    return readdirSync(this.repo.stateDir)
      .filter(n => n.endsWith(".json") && n !== "lock.json")
      .flatMap(n => decodeState(json<unknown>(join(this.repo.stateDir, n))).attempts);
  }
  assertNoActiveWorkers() {
    if (this.storedAttempts().some(a => active(a) || agentMayBeActive(a)) || activeFeatureJobs(this.repo.stateDir).length)
      throw new Error("Windows assignment import requires all recorded local workers to stop");
  }
  private suggestActions(p: Plan, s: State | undefined, ready: string[]): NextAction {
    const { change } = p;
    const next: NextAction = {};
    const block = (error: unknown) => {
      next.blocker ??= { message: error instanceof Error ? error.message : String(error) };
    };
    try {
      const feature = implementationGate(this.repo.stateDir, p);
      if (s) this.drift(p, s);
      if (s?.transaction) return { blocker: {
        message: "Integration is pending. Inspect the integration worktree and resolve any conflicts or failed checks before continuing.",
        argv: ["integrate", change, "--continue"],
      } };
      let waiting: TaskAttempt | undefined;
      if (s) {
        for (const task of p.tasks) {
          if (this.satisfied(s, task.id)) continue;
          const a = this.latest(s, task.id);
          if (!a) continue;
          if (a.phase === "completed" && !next.integrate) {
            try {
              this.integrationReport(s, task.id, !!feature);
              this.assertIntegrationWorktree(s);
              next.integrate = ["integrate", change, "--tasks", task.id];
            } catch (error) { block(error); }
          } else if (["failed", "blocked", "stale"].includes(a.phase)) {
            block(`Task ${task.id} is ${a.phase}. Inspect attempt ${a.id} before retrying.`);
          } else if (active(a)) waiting ??= a;
        }
      }
      if (ready.length) {
        if (activeFeatureJobs(this.repo.stateDir).length)
          throw new Error("Exclusive feature review/repair job must finish before launching tasks");
        const running = this.runningAttempts();
        const slots = p.config.maxParallel - running.length;
        if (slots <= 0) throw new Error("Repository concurrency limit reached. Wait for a task slot.");
        if (running.some(a => !a.parallel)) throw new Error("Wait for the exclusive task to finish.");
        const parallel = ready.filter(id => p.assignments[id].parallel);
        const batch = !running.length && !p.assignments[ready[0]].parallel ? ready.slice(0, 1) : parallel.slice(0, slots);
        if (!batch.length) throw new Error("Ready tasks require exclusive execution. Wait for running tasks to finish.");
        this.assertPlanCommitted(p);
        if (!s && feature && git(this.repo.root, "rev-parse", "HEAD") !== feature.approval!.base)
          throw new Error("Current HEAD differs from the approved feature base.");
        selectTerminal(feature?.delegated?.resources.terminal ?? p.config.terminal);
        next.launch = ["launch", change, "--tasks", batch.join(","), "--dry-run", "--json"];
      }
      if (!next.launch && !next.integrate && waiting)
        block(`Task ${waiting.task} is ${waiting.phase}. Inspect attempt ${waiting.id} for the worker command and evidence.`);
    } catch (error) { block(error); }
    return next;
  }
  selection(p: Plan, ids: string[]) {
    if (
      !ids.length ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !p.assignments[id])
    )
      throw new Error("Select unique existing task IDs with --tasks 2.1,2.2");
  }
  harness(p: Plan, selected?: string) {
    return getHarness(selected ?? p.agent ?? p.config.defaultAgent ?? "codex");
  }
  preview(
    change: string,
    ids: string[],
    settings?: HarnessSettings,
    base = "HEAD",
    retry = false,
    agent?: string,
  ) {
    this.assertExecutionAuthority(change);
    const p = this.plan(change);
    const feature = implementationGate(this.repo.stateDir, p);
    if (agent && agent !== p.agent) throw new Error("Harness differs from committed execution.yaml/config harness");
    for (const job of feature?.jobs ?? []) assertObservedModelPolicy(job);
    if (feature?.delegated && settings) throw new Error("Delegated execution forbids settings overlays");
    if (feature && agent && agent !== feature.approval!.implementation.harness)
      throw new Error("Harness differs from approved feature settings");
    const harness = this.harness(p, agent), selectedAgent = harness.id;
    this.selection(p, ids);
    const s = this.read(change);
    if (s) {
      for (const attempt of s.attempts) assertObservedModelPolicy(attempt);
      this.drift(p, s);
      if (s.transaction)
        throw new Error("Finish or abort pending integration first");
    }
    const head =
      s?.head ??
      git(this.repo.root, "rev-parse", "--verify", `${base}^{commit}`);
    this.assertPlanCommitted(p);
    if (!s) this.assertPlanCommitted(p, head);
    const instructions = this.resolveInstructions(change);
    if (feature?.approval && instructions?.digest !== feature.approval.instructions?.digest || s && instructions?.digest !== s.instructions?.digest) throw new Error("Effective instructions changed; reconcile and renew approval");
    if (!this.execution && !instructions) readiness(this.repo.root, change);
    const running = this.runningAttempts();
    const featureJobs = activeFeatureJobs(this.repo.stateDir);
    if (featureJobs.length) throw new Error("Exclusive feature review/repair job must finish before launching tasks");
    for (const id of ids) {
      const old = s && this.latest(s, id);
      if (
        s ? this.satisfied(s, id) : p.tasks.find((t) => t.id === id)!.completed
      )
        throw new Error(`Task already satisfied: ${id}`);
      if (
        old &&
        (!retry || !["failed", "blocked", "stale"].includes(old.phase))
      )
        throw new Error(
          `Task ${id} already has an attempt; attach or explicitly retry a failed/blocked/stale attempt`,
        );
      if (retry && !old)
        throw new Error("retry requires an existing unsuccessful attempt");
      if (old) refreshCopilotEvidence(old, this.repo.common, this.repo.stateDir);
      if (retry && old && agentMayBeActive(old))
        throw new Error("Retry requires the previous supervised worker to have stopped");
      if (
        !p.assignments[id].dependsOn.every((d) =>
          s ? this.satisfied(s, d) : p.tasks.find((t) => t.id === d)?.completed,
        )
      )
        throw new Error(`Dependencies are not integrated: ${id}`);
    }
    const selected = ids.map((id) => ({
      task: id,
      settings: feature && !settings ? feature.approval!.tasks[id] : harness.resolveSettings(
        p.assignments[id],
        settings,
        p.config.agents[selectedAgent],
      ),
      parallel: p.assignments[id].parallel,
    }));
    if (feature) {
      if (!s && head !== feature.approval!.base) throw new Error("Base differs from approved feature base");
      for (const item of selected)
        if (!item.settings || settingsIdentity(item.settings, feature.approval!.modelPolicy) !== settingsIdentity(feature.approval!.tasks[item.task], feature.approval!.modelPolicy))
          throw new Error("Execution settings differ from approved feature settings");
    }
    for (const item of selected) assertSettingsPolicy({ settings: { ...item.settings, harness: selectedAgent },
      modelPolicy: feature ? feature.approval!.modelPolicy : p.modelPolicy,
      subject: "task", role: "implementation", taskType: p.assignments[item.task].taskType });
    if (running.length + ids.length > p.config.maxParallel)
      throw new Error("Repository concurrency limit exceeded");
    if (
      running.length + ids.length > 1 &&
      [...running, ...selected].some((a) => !a.parallel)
    )
      throw new Error(
        "Exclusive task must run alone; all overlapping tasks must permit parallel execution",
      );
    return {
      change,
      ...(instructions ? { instructionDigest: instructions.digest } : {}),
      agent: selectedAgent,
      harness: selectedAgent,
      base: head,
      terminal: terminalAdapter(this.repo.root, feature?.delegated?.resources.terminal ?? p.config.terminal),
      worktrees: feature?.delegated?.resources.worktrees ?? p.config.worktrees,
      tasks: selected,
    };
  }
  async launch(
    change: string,
    ids: string[],
    settings?: HarnessSettings,
    base = "HEAD",
    retry = false,
    defaults = new Map<string, string>(),
    agent?: string,
    expectedLaunch?: string,
  ) {
    requireClear(localRunnerGate(this, change));
    defaults = new Map(defaults);
    const checked = this.preview(change, ids, settings, base, retry, agent);
    const checkedPlan = this.plan(change), checkedFeature = readFeature(this.repo.stateDir, change);
    const policy = checkedFeature?.approval ? checkedFeature.approval.modelPolicy : checkedPlan.modelPolicy;
    const preflight = createPolicyPreflight();
    for (const item of checked.tasks) await preflight({
      settings: { ...item.settings, harness: checked.agent, effort: item.settings.effort ?? defaults.get(item.settings.model) },
      modelPolicy: policy, subject: "task", role: "implementation", taskType: checkedPlan.assignments[item.task].taskType,
    }, this.repo.root);
    const checkedIdentity = launchIdentity(checked, defaults), checkedFingerprint = checkedPlan.fingerprint;
    const prepared = withOptionalStoreSettingsMutation(this.execution?.store?.storeRoot, () => this.lock(() => {
      this.assertActionIdentity(change);
      const preview = this.preview(change, ids, settings, base, retry, agent),
        p = this.plan(change);
      if (checkedFingerprint !== p.fingerprint || checkedIdentity !== launchIdentity(preview, defaults))
        throw new Error("Launch inputs changed during provider preflight; preview again");
      const currentApproval = readFeature(this.repo.stateDir, change)?.approval;
      const currentPolicy = currentApproval ? currentApproval.modelPolicy : p.modelPolicy;
      if ((currentPolicy?.digest ?? null) !== (policy?.digest ?? null))
        throw new Error("Launch policy changed during provider preflight; preview again");
      if (expectedLaunch && launchIdentity(preview, defaults) !== expectedLaunch)
        throw new Error("Launch settings changed; preview and review again");
      const pinned = this.resolveInstructions(change);
      if (!checkedFeature?.delegated && pinned && hasActions(pinned.apply))
        requireClear(applyGate(localOwner(this.repo.root, change), change, hashParts(p.fingerprint, pinned.digest), "ready"));
      this.ensureRuntimeExcluded();
      let s = this.read(change);
      if (!s) {
        const token = randomUUID().slice(0, 8),
          branch = `openspec-runner/${change}/${token}/integration`;
        s = {
          version: 2,
          change,
          fingerprint: p.fingerprint,
          inventoryDigest: saveInventory(this.repo.stateDir, p, this.resolveInstructions(change)),
          ...(this.resolveInstructions(change) ? { instructions: this.resolveInstructions(change) } : {}),
          ...(this.presetMapPath ? { presetMapPath: resolve(this.presetMapPath) } : {}),
          integration: {
            branch,
            path: this.worktreePath(change, `${change}-${token}-integration`),
            base: preview.base,
          },
          head: preview.base,
          baseline: p.tasks.filter((t) => t.completed).map((t) => t.id),
          attempts: [],
          batches: [],
        };
        this.save(s);
      }
      const state = s;
      delete state.completion;
      state.planTasks = p.tasks.map(t => t.id);
      const batchId = randomUUID();
      state.batches ??= [];
      state.batches.push({ id: batchId, harness: preview.agent, attempts: [] });
      const approval = readFeature(this.repo.stateDir, change)?.approval;
      const batch: TaskAttempt[] = preview.tasks.map((item) => {
        const id = randomUUID(),
          branch = `openspec-runner/${change}/${item.task}/${id}`;
        return {
          id,
          ...(state.instructions?.runnerHooks && approval ? { runnerApproval: approval.token } : {}),
          ...(state.instructions ? { instructionDigest: state.instructions.digest } : {}),
          modelPolicy: structuredClone(approval ? approval.modelPolicy : p.modelPolicy),
          ...(p.assignments[item.task].taskType !== undefined ? { taskType: p.assignments[item.task].taskType } : {}),
          task: item.task,
          description: p.tasks.find((t) => t.id === item.task)!.description,
          fingerprint: p.fingerprint,
          settings: {
            ...item.settings,
            effort:
              item.settings.effort ??
              defaults.get(item.settings.model),
          },
          agent: preview.agent,
          harness: preview.agent,
          batch: batchId,
          ...((preview.agent === "claude" || getHarness(preview.agent).lifecycle?.reservedSession) ? { expectedSession: randomUUID() } : {}),
          parallel: item.parallel,
          branch,
          path: this.worktreePath(change, id),
          base: state.head,
          phase: "preparing",
          terminal: {},
        };
      });
      state.attempts.push(...batch);
      state.batches.find((candidate) => candidate.id === batchId)!.attempts.push(...batch.map((a) => a.id));
      this.save(state);
      return {
        preview,
        plan: p,
        batch,
        integration: { ...state.integration, base: state.head },
      };
    }));

    // Worktree and terminal commands can start processes that immediately acquire
    // the repository lock, so all external preparation happens outside it.
    const integration = createWorktree(
      this.repo.root,
      prepared.integration,
      "git",
    );
    this.lock(() => {
      const state = this.requireState(change);
      state.integration = integration;
      this.save(state);
      if (
        !clean(state.integration.path) ||
        git(state.integration.path, "rev-parse", "HEAD") !== state.head
      )
        throw new Error("Integration worktree differs from recorded head");
    });

    for (const registered of prepared.batch) {
      let attempt = registered;
      try {
        const workspace = createWorktree(
          this.repo.root,
          attempt,
          prepared.preview.worktrees,
        );
        this.checkInstructions(change, this.requireState(change).instructions, workspace.path);
        attempt = this.updateAttempt(change, attempt.id, (current) =>
          Object.assign(current, workspace, { ...(current.instructionDigest ? { instructionObservation: this.instructionObservation(change, workspace.path) } : {}), gitDir: git(workspace.path, "rev-parse", "--absolute-git-dir") }),
        );
        for (const command of readFeature(this.repo.stateDir, change)?.approval?.setup ?? prepared.plan.config.setup)
          run(command[0], command.slice(1), attempt.path);
        attempt = this.updateAttempt(change, attempt.id, (current) => {
          current.setupDone = true;
        });
        if (prepared.preview.terminal === "manual") {
          attempt = this.updateAttempt(change, attempt.id, (current) => {
            current.phase = "manual";
          });
        } else {
          attempt = this.updateAttempt(change, attempt.id, (current) => {
            current.phase = "launching";
          });
          const terminal = { ...attempt.terminal };
          startTerminal(
            this.repo.root,
            attempt.path,
            this.repo.common,
            attempt.id,
            attempt.settings,
            this.prompt(change, attempt),
            terminal,
            () => {
              attempt = this.updateAttempt(change, attempt.id, (current) => {
                current.terminal = { ...terminal };
              });
            },
            this.workerCommand(change, attempt),
            attempt.agent,
            prepared.preview.terminal,
          );
        }
      } catch (e: any) {
        attempt = this.updateAttempt(change, attempt.id, (current) => {
          current.error = e.message;
          if (!current.terminal.phase) current.phase = "failed";
        });
      }
    }
    const state = this.requireState(change);
    return prepared.batch.map(({ id }) => {
      const a = state.attempts.find((attempt) => attempt.id === id)!;
      return {
        ...a,
        command: this.command(change, a),
        prompt: this.prompt(change, a),
      };
    });
  }
  prepareCopilotStop(change: string, task: string, id: string, options: { cancel: true; timeoutMs?: number }) {
    this.assertExecutionAuthority(change);
    return this.lock(() => {
      this.assertActionIdentity(change);
      const s = this.requireState(change), a = this.latest(s, task);
      if (options.cancel !== true || !a || a.id !== id) throw new Error("Cancellation requires the current exact attempt and explicit consent");
      refreshCopilotEvidence(a, this.repo.common, this.repo.stateDir);
      prepareCopilotStop(a, this.repo.common, () => this.save(s), options.timeoutMs, this.repo.stateDir);
      return a;
    });
  }
  recover(change: string, task: string) {
    this.checkInstructions(change, this.requireState(change).instructions);
    this.assertExecutionAuthority(change);
    const prepared = this.lock(() => {
      this.assertActionIdentity(change);
      const s = this.requireState(change),
        a = this.latest(s, task),
        p = this.plan(change);
      this.drift(p, s);
      implementationGate(this.repo.stateDir, p);
      if (
        !a ||
        !active(a) ||
        a.session ||
        a.terminal.phase ||
        !["preparing", "launching"].includes(a.phase)
      )
        throw new Error(
          "This attempt cannot safely replay preparation; use attach to inspect its existing session",
        );
      return { attempt: a, plan: p };
    });
    let attempt = prepared.attempt;
    const workspace = createWorktree(
      this.repo.root,
      attempt,
      readFeature(this.repo.stateDir, change)?.delegated?.resources.worktrees ?? prepared.plan.config.worktrees,
    );
    this.checkInstructions(change, this.requireState(change).instructions, workspace.path);
    attempt = this.updateAttempt(change, attempt.id, (current) =>
      Object.assign(current, workspace, { ...(current.instructionDigest ? { instructionObservation: this.instructionObservation(change, workspace.path) } : {}), gitDir: git(workspace.path, "rev-parse", "--absolute-git-dir") }),
    );
    if (!attempt.setupDone) {
      // Explicit recovery may rerun setup; setup commands should be idempotent.
      for (const command of readFeature(this.repo.stateDir, change)?.approval?.setup ?? prepared.plan.config.setup)
        run(command[0], command.slice(1), attempt.path);
      attempt = this.updateAttempt(change, attempt.id, (current) => {
        current.setupDone = true;
      });
    }
    const backend = terminalAdapter(this.repo.root, readFeature(this.repo.stateDir, change)?.delegated?.resources.terminal ?? prepared.plan.config.terminal);
    if (backend === "manual") {
      attempt = this.updateAttempt(change, attempt.id, (current) => {
        current.phase = "manual";
      });
    } else {
      attempt = this.updateAttempt(change, attempt.id, (current) => {
        current.phase = "launching";
      });
      const terminal = { ...attempt.terminal };
      startTerminal(
        this.repo.root,
        attempt.path,
        this.repo.common,
        attempt.id,
        attempt.settings,
        this.prompt(change, attempt),
        terminal,
        () => {
          attempt = this.updateAttempt(change, attempt.id, (current) => {
            current.terminal = { ...terminal };
          });
        },
        this.workerCommand(change, attempt),
        attempt.agent,
        backend,
      );
    }
    return { ...attempt, command: this.command(change, attempt) };
  }
  prompt(change: string, a: TaskAttempt) {
    const claude = a.agent === "claude";
    const copilot = getHarness(a.agent ?? "codex").lifecycle?.ownership === "hook";
    const skillInvocation = this.execution ? `Read ${fileURLToPath(new URL("../skills/openspec-runner-implement/SKILL.md", import.meta.url))}.` : claude || copilot
      ? "/openspec-runner-implement"
      : "Use $openspec-runner-implement.";
    const begin = workerRunnerCommand(["begin", change, a.task, "--attempt", a.id,
      ...(claude ? ["--session", a.expectedSession!] : []), ...this.storeArgs()], a.agent ?? "codex");
    const identity = copilot ? "the actual session returned by begin" : claude ? "the exact Claude stream session_id" : "the actual CODEX_THREAD_ID";
    const reportPath = resolve(
        this.execution ? this.repo.stateDir : dirname(a.path),
        "reports",
        `${a.id}-input.json`,
      ),
      reportCommand = workerRunnerCommand([
        "report",
        change,
        a.task,
        "--attempt",
        a.id,
        "--file",
        reportPath,
        ...this.storeArgs(),
      ], a.agent ?? "codex");
    return `${skillInvocation} Implement ONLY task ${a.task}: ${a.description}\nChange: ${change}\nAttempt: ${a.id}\nHarness: ${a.agent ?? "codex"}\nFirst run: ${begin}\nRead the change artifacts. Do not modify planning artifacts, checkboxes, execution.yaml, or runner.yaml. Verify and commit task changes. Then run ${reportCommand}. The report JSON must contain attempt, task, session (${identity}), outcome (completed/failed/blocked), commit (full HEAD SHA for completed), summary, and verification (nonempty evidence strings). Write the report input exactly at ${reportPath}, outside the task worktree and inside the runner-owned runtime directory. The reserved session is intent only; the runner must observe matching session evidence before a completed ${a.agent ?? "Codex"} result can be integrated. Stop after reporting.` + readingList(this, change, a.base, a.task) + pinnedPrompt(this.repo.stateDir, change) + scopedInstructionPrompt(this.read(change)?.instructions, a.instructionDigest);
  }
  command(change: string, a: TaskAttempt) {
    assertSettingsPolicy({ settings: { ...a.settings, harness: a.agent ?? a.settings.harness ?? "codex" }, modelPolicy: a.modelPolicy,
      subject: "task", role: "implementation", taskType: a.taskType });
    assertObservedModelPolicy(a);
    if (a.agent === "copilot-vscode" && (a.worker || a.session)) return undefined;
    if (!a.session) return this.workerCommand(change, a);
    this.verifyTaskInstructions(change, a);
    if (a.agent === "claude" && !a.identityConfirmed) return undefined;
    const harness = getHarness(a.agent ?? "codex");
    if (harness.id === "copilot") {
      const capabilities = copilotDeploymentCapabilities(a.path);
      if (!capabilities.supported || !capabilities.features.exactResume)
        throw new Error("Copilot CLI cannot safely reapply the saved session settings: exact resume is unavailable");
      harness.validateModelSettings?.(a.settings, capabilities);
    }
    const store = this.execution ? this.invocationScope(change) : undefined;
    let invocation = harness.resumeInvocation(
      a.settings,
      a.path,
      this.repo.common,
      a.session,
      store,
    );
    if (harness.managedInvocation && a.gitDir) {
      const context = { common: this.repo.common, gitDir: a.gitDir, branch: a.branch, ...(store ? { store } : {}) };
      invocation = harness.managedInvocation(invocation, context);
      harness.validateManagedInvocation?.(invocation, context);
    }
    return shellCommand([invocation.executable, ...invocation.args]);
  }
  workerCommand(change: string, a: TaskAttempt) {
    return shellCommand([process.execPath, fileURLToPath(new URL("../bin/openspec-runner.js", import.meta.url)),
      "worker", change, a.task, "--attempt", a.id, ...this.storeArgs()]);
  }
  async worker(change: string, task: string, id: string) {
    const captured = this.requireState(change).attempts.find(attempt => attempt.id === id);
    if (captured) this.verifyTaskInstructions(change, captured);
    this.assertExecutionAuthority(change);
    const prepared = this.lock(() => {
      if (readFeature(this.repo.stateDir, change))
        implementationGate(this.repo.stateDir, this.plan(change));
      const s = this.requireState(change), a = this.latest(s, task);
      if (!a || a.id !== id || !a.setupDone)
        throw new Error("Worker attempt is not ready; inspect before retrying");
      if (a.worker) {
        refreshCopilotEvidence(a, this.repo.common, this.repo.stateDir);
        if (a.worker.linuxStop) {
          if (!preparedCopilotStopIsGone(a, this.repo.common, this.repo.stateDir))
            throw new Error("Prepared Linux cancellation remains uncertain; retain unchanged state");
          const exitedAt = new Date().toISOString();
          a.worker.exitedAt ??= exitedAt; a.worker.exitCode = null;
          a.worker.launcher!.exitedAt ??= exitedAt; a.worker.launcher!.exitCode = null;
          delete a.worker.terminationUncertain;
          a.phase = "failed";
          this.save(s);
          return { a, recovered: true };
        }
        if (a.agent === "copilot" && a.worker.exitedAt && a.worker.exitCode === null && !agentMayBeActive(a)) {
          a.phase = "failed";
          this.save(s);
          return { a, recovered: true };
        }
        if (a.worker.exitedAt) throw new Error("Worker already exited; inspect its saved report and log");
        if (a.worker.processPlatform && a.worker.processPlatform !== process.platform)
          throw new Error("Worker process identity belongs to another platform; retain resources");
        if (process.platform === "win32" && a.worker.processStart && /^\d+$/.test(a.worker.processStart))
          throw new Error("Legacy Linux process identity cannot be recovered on Windows");
        const observedStart = a.worker.pid ? processStart(a.worker.pid) : undefined;
        if (a.worker.pid && (!a.worker.processStart || (!observedStart && !processIsGone(a.worker.pid)) || observedStart === a.worker.processStart))
          throw new Error("Worker is still running or its process identity is uncertain");
        a.worker.exitedAt = new Date().toISOString();
        a.worker.exitCode = null;
        if (process.platform === "win32" && a.agent !== "copilot-vscode" && a.worker.pid &&
            (!a.worker.processStart || !windowsTreeIsGone(a.worker.pid, a.worker.processStart)))
          a.worker.terminationUncertain = true;
        if (!a.report || a.agent === "copilot" || a.agent === "copilot-vscode") {
          a.phase = "failed";
          a.error = "Worker supervisor disappeared without an accepted report; inspect the log and explicitly retry";
        }
        refreshCopilotEvidence(a, this.repo.common, this.repo.stateDir);
        this.save(s);
        return { a, recovered: true };
      }
      if (!active(a) || a.session)
        throw new Error("Worker attempt is not ready; inspect before retrying");
      a.worker = { token: randomUUID(), log: resolve(this.repo.stateDir, "logs", `${a.id}.log`) };
      this.save(s);
      return { a, recovered: false };
    });
    const a = prepared.a;
    if (prepared.recovered)
      return { attempt: id, exited: true, recovered: true, exitCode: null, log: a.worker!.log };
    let exitCode: number | null = null;
    let failure: unknown;
    try {
      exitCode = await superviseWorker(
        a,
        this.repo.common,
        this.prompt(change, a),
        (pid) => {
          this.assertExecutionAuthority(change);
          const identity = processStart(pid);
          this.updateAttempt(change, id, (current) => {
            current.worker!.pid = pid;
            current.worker!.processStart = identity;
            current.worker!.processPlatform = process.platform;
            if (current.agent === "copilot" && process.platform === "linux") current.worker!.linuxIdentity = linuxProvenance();
          });
        },
        (update) => this.updateAttempt(change, id, update, true),
        this.invocationScope(change),
        () => this.lock(() => {
          this.assertExecutionAuthority(change);
          const feature = readFeature(this.repo.stateDir, change) ? implementationGate(this.repo.stateDir, this.plan(change)) : undefined;
          const state = this.requireState(change), current = this.latest(state, task);
          if (!current || current.id !== id || !active(current) || !current.setupDone || current.worker?.exitedAt ||
              stableDigest({ value: current }) !== stableDigest({ value: a }) || feature &&
              (current.fingerprint !== feature.approval!.fingerprint || !feature.approval!.tasks[task] ||
                settingsIdentity(current.settings, current.modelPolicy) !== settingsIdentity(feature.approval!.tasks[task], feature.approval!.modelPolicy)))
            throw new Error("Worker snapshot changed during provider discovery; inspect the saved reservation");
          this.verifyTaskInstructions(change, current);
          assertObservedModelPolicy(current);
        }),
      );
    } catch (error) { failure = error; }
    this.updateAttempt(change, id, current => {
      current.worker!.exitedAt = new Date().toISOString();
      current.worker!.exitCode = exitCode;
      if (current.modelPolicyViolation) {
        current.phase = "blocked";
        current.error = "Known observed model violates policy; retain evidence and resources";
      }
      if (!current.report) {
        current.phase = "failed";
        current.error = `${getHarness(current.agent ?? "codex").displayName} exited without an accepted final report; inspect the log and explicitly retry`;
      }
    });
    if (failure) throw failure;
    return { attempt: id, exited: true, exitCode, log: a.worker!.log };
  }
  begin(
    change: string,
    task: string,
    id: string,
    requestedSession?: string,
  ) {
    this.assertExecutionAuthority(change);
    return this.lock(() => {
      const s = this.requireState(change),
        a = this.latest(s, task);
      if (!a || a.id !== id || !active(a) || !a.setupDone)
        throw new Error("Attempt is not ready to begin");
      refreshCopilotEvidence(a, this.repo.common, this.repo.stateDir);
      const copilot = a.agent === "copilot" || a.agent === "copilot-vscode";
      const session = requestedSession ?? (copilot ? a.observedSession : a.agent === "codex" ? process.env.CODEX_THREAD_ID : undefined);
      if (copilot && (!a.worker || a.worker.exitedAt || !a.identityConfirmed || session !== a.observedSession))
        throw new Error("Copilot begin requires matching observed hook identity and live supervision");
      if (!session || !/^[a-zA-Z0-9_-]+$/.test(session))
        throw new Error("begin requires a session identity or --session");
      if (this.repo.root !== a.path)
        throw new Error("begin must run inside the assigned task worktree");
      if (a.agent === "claude" && a.expectedSession !== session)
        throw new Error("Claude begin session does not match the reserved session UUID");
      if (a.session && a.session !== session)
        throw new Error("Another harness session already owns this attempt");
      a.session = session;
      a.phase = "running";
      this.save(s);
      return a;
    });
  }
  report(change: string, task: string, id: string, report: Report) {
    this.assertExecutionAuthority(change);
    return this.lock(() => {
      const s = this.requireState(change),
        a = this.latest(s, task);
      if (
        !a ||
        a.id !== id ||
        !["running", "blocked", "completed", "failed"].includes(a.phase)
      )
        throw new Error("Attempt must register with begin before reporting");
      if (
        this.repo.root !== a.path ||
        report.attempt !== id ||
        report.task !== task ||
        report.session !== a.session
      )
        throw new Error(
          "Report identity does not match the assigned session/worktree",
        );
      if (
        !["completed", "failed", "blocked"].includes(report.outcome) ||
        typeof report.summary !== "string" ||
        !report.summary.trim() ||
        !Array.isArray(report.verification) ||
        !report.verification.length ||
        report.verification.some((x) => typeof x !== "string" || !x.trim())
      )
        throw new Error(
          "Report requires outcome, summary, and verification evidence",
        );
      if (a.report) {
        if (JSON.stringify(a.report) === JSON.stringify(report)) return a;
        throw new Error("Report already recorded; use retry for a new attempt");
      }
      if (report.outcome === "completed") this.verifyResult(a, report, change);
      atomic(resolve(this.repo.stateDir, "reports", `${id}.json`), report);
      a.report = report;
      a.phase = report.outcome;
      this.save(s);
      return a;
    });
  }
  verifyResult(a: Pick<TaskAttempt, "base" | "path" | "branch" | "fingerprint">, report: { commit?: string }, change: string) {
    if (
      !report.commit ||
      report.commit === a.base ||
      !/^[a-f0-9]{40,64}$/.test(report.commit) ||
      git(a.path, "rev-parse", "HEAD") !== report.commit ||
      !clean(a.path)
    )
      throw new Error(
        "Completed report requires a clean task worktree at the reported full commit",
      );
    git(a.path, "merge-base", "--is-ancestor", a.base, report.commit);
    if (git(a.path, "symbolic-ref", "--short", "HEAD") !== a.branch)
      throw new Error("Task worktree changed branches");
    if (this.execution) assertStoreCodeHistory(a.path, a.base, report.commit);
    if (
      this.plan(change, undefined, a.path).fingerprint !== a.fingerprint ||
      git(
        a.path,
        "diff",
        "--name-only",
        a.base,
        report.commit,
        "--",
        "openspec",
      )
        .split("\n")
        .some(
          (p) =>
            p === "openspec/runner.yaml" ||
            p === "openspec/config.yaml" ||
            p.startsWith(`openspec/changes/${change}/`),
        )
    )
      throw new Error("Worker changed shared planning artifacts");
  }
  attach(change: string, task: string) {
    this.assertExecutionAuthority(change);
    const s = this.requireState(change),
      a = this.latest(s, task);
    if (!a) throw new Error("No task attempt");
    if (a.agent === "copilot-vscode") return { attempt: a.id, session: a.observedSession ?? a.session, path: a.path,
      command: undefined, recovery: "Open this assigned worktree in VS Code and locate the saved chat session. Exact chat resume is unavailable; do not submit another worker prompt." };
    if (a.cleaned || a.worker?.exitedAt || a.terminal.closed || a.report) {
      return { attempt: a.id, session: a.session, terminal: a.terminal, branch: a.branch,
        path: existsSync(a.path) ? a.path : undefined, log: a.worker?.log,
        recovery: "Worker finished. Inspect the retained Codex session/log and branch; use retry for further implementation. Do not resume in a removed worktree." };
    }
    if (process.platform === "win32" && readComponentBinding({ stateDir: this.repo.stateDir, change }))
      implementationGate(this.repo.stateDir, this.plan(change));
    if (a.terminal.backend === "orca") {
      return { result: attachTerminal(this.repo.root, a.terminal), attempt: a.id };
    }
    if (a.terminal.pane && process.env.HERDR_ENV === "1") {
      const result = attempt(() => attachTerminal(this.repo.root, a.terminal));
      if (result) return { result, attempt: a.id };
    }
    if (!a.session && a.phase !== "manual")
      throw new Error(
        "Ambiguous startup without a registered session. Inspect saved terminal identifiers; do not create another session automatically.",
      );
    return {
      attempt: a.id,
      terminal: a.terminal,
      command: this.command(change, a),
      recovery: a.session
        ? a.agent === "claude" && !a.identityConfirmed
          ? "No executable Claude resume command is available until the saved stream identity is confirmed; inspect the retained worker/log."
          : `Explicitly run this command to resume the saved ${getHarness(a.agent ?? "codex").displayName} session.`
        : "Run this initial worker command once; the worker must register with begin.",
    };
  }
  integrate(change: string, ids: string[], mode?: "continue" | "abort") {
    let result: ReturnType<Runner["integrateCore"]> | undefined;
    const summaries: ReturnType<typeof safeSummary>[] = [];
    try { result = this.integrateCore(change, ids, mode); }
    finally {
      if (mode !== "abort") {
        try {
          const state = this.read(change);
          for (const task of new Set(state?.attempts.filter(a => a.phase === "integrated").map(a => a.task)))
            summaries.push(safeSummary({ cwd: this.repo.root, change, task, execution: this.execution }));
        } catch { /* Summary failures never replace an integration error. */ }
      }
    }
    if (mode === "abort") return result;
    let complete = false;
    try {
      const feature = readFeature(this.repo.stateDir, change), state = this.read(change);
      complete = !!(!feature && state && this.plan(change, undefined, state.integration.path).tasks.every(t => this.satisfied(state, t.id)));
    } catch { /* Post-transition summary assessment is observational and best-effort. */ }
    const summary = complete ? safeSummary({ cwd: this.repo.root, change, execution: this.execution }) : undefined;
    const followup = "lifecycle" in result ? {} : localRunnerFollowup(this, change);
    return { ...result, ...followup, summaries, ...(summary ? { summary } : {}) };
  }
  private integrationReport(s: State, task: string, managed: boolean) {
    for (const attempt of s.attempts) assertObservedModelPolicy(attempt);
    const a = this.latest(s, task);
    if (!a || a.phase !== "completed" || !a.report)
      throw new Error(`Task ${task} needs a completed report`);
    if (a.instructionDigest !== s.instructions?.digest) throw new Error("Task instruction approval is stale; reconcile and retry");
    const problem = completionProblem(a);
    if (problem) throw new Error(`Task ${task}: ${problem}`);
    if (managed && (!a.worker?.exitedAt || a.worker.exitCode !== 0))
      throw new Error(`Managed task ${task} requires a successful supervised exit receipt`);
    if (a.fingerprint !== s.fingerprint)
      throw new Error("Task plan is stale; reconcile and retry");
    this.verifyResult(a, a.report, s.change);
    return { attempt: a, report: a.report };
  }
  private assertIntegrationWorktree(s: State) {
    const { path } = s.integration;
    if (!clean(path) || git(path, "rev-parse", "HEAD") !== s.head)
      throw new Error("Integration worktree must be clean at its recorded head");
    if (this.plan(s.change, undefined, path).fingerprint !== s.fingerprint)
      throw new Error("Integration planning artifacts drifted");
  }
  private integrateCore(change: string, ids: string[], mode?: "continue" | "abort") {
    if (mode !== "abort") this.assertExecutionAuthority(change);
    const observed = this.requireState(change);
    if (!observed.transaction && mode !== "abort") {
      this.checkInstructions(change, observed.instructions);
      this.checkInstructions(change, observed.instructions, observed.integration.path);
    }
    const result = this.lock(() => {
      this.assertActionIdentity(change);
      const s = this.requireState(change),
        path = s.integration.path;
      if (!s.transaction && mode !== "abort") this.checkInstructions(change, s.instructions);
      if (mode !== "abort") for (const attempt of s.attempts) assertObservedModelPolicy(attempt);
      if (mode === "abort") {
        if (!s.transaction) throw new Error("No integration to abort");
        if (git(path, "rev-parse", "HEAD") !== s.transaction.before)
          throw new Error(
            "Integration may already be committed; use --continue to reconcile",
          );
        if (attempt(() => git(path, "rev-parse", "--verify", "MERGE_HEAD")))
          git(path, "merge", "--abort");
        else git(path, "reset", "--hard", s.transaction.before);
        delete s.transaction;
        delete s.cleanupBatch;
        this.save(s);
        return { aborted: true, head: s.head };
      }
      const p = this.plan(change);
      const feature = implementationGate(this.repo.stateDir, p);
      this.drift(p, s);
      if (mode === "continue") {
        if (!s.transaction && !s.cleanupBatch) throw new Error("No interrupted integration");
        ids = s.cleanupBatch ?? s.transaction!.tasks;
      } else {
        if (s.transaction)
          throw new Error("Integration pending; use --continue or --abort");
        this.selection(p, ids);
      }
      s.cleanupBatch = [...new Set([...(s.cleanupBatch ?? []), ...ids])];
      this.save(s);
      for (const task of ids) {
        if (this.latest(s, task)?.phase === "integrated") continue;
        const { attempt: a, report } = this.integrationReport(s, task, !!feature);
        if (!s.transaction) {
          this.assertIntegrationWorktree(s);
          s.transaction = {
            tasks: ids,
            current: task,
            before: s.head,
            phase: "merging",
            marker: `openspec-runner:${a.id}`,
          };
          this.save(s);
        }
        const tx = s.transaction;
        if (tx.current !== task)
          throw new Error("Integration transaction task mismatch");
        const head = git(path, "rev-parse", "HEAD");
        if (head !== tx.before) {
          // A commit completed but the coordinator crashed before saving state.
          if (
            !git(path, "log", "-1", "--format=%B").includes(tx.marker) ||
            git(path, "rev-parse", "HEAD^1") !== tx.before ||
            !clean(path)
          )
            throw new Error(
              "Unexpected integration HEAD; inspect before continuing",
            );
          git(path, "merge-base", "--is-ancestor", report.commit!, head);
          if (this.execution) assertStoreCodeHistory(path, tx.before, head);
          if (!this.execution && (
            !tasksFrom(
              readFileSync(resolve(path, p.relativeDir, "tasks.md"), "utf8"),
            ).find((t) => t.id === task)?.completed
          ))
            throw new Error("Interrupted commit did not complete checkbox");
        } else {
          const merging = !!attempt(() =>
            git(path, "rev-parse", "--verify", "MERGE_HEAD"),
          );
          if (tx.phase === "merging" && !merging) {
            if (!clean(path))
              throw new Error("Unexpected worktree edits before merge");
            git(path, "merge", "--no-ff", "--no-commit", report.commit!);
          }
          if (git(path, "diff", "--name-only", "--diff-filter=U"))
            throw new Error(
              "Resolve and stage merge conflicts, then integrate --continue; or use --abort",
            );
          if (this.plan(change, undefined, path).fingerprint !== s.fingerprint)
            throw new Error("Merge changed planning artifacts");
          tx.phase = "checking";
          this.save(s);
          verify(this, s, p.config.verifyIntegration, "task", a.id, tx.before);
          if (this.plan(change, undefined, path).fingerprint !== s.fingerprint)
            throw new Error("Integration checks changed planning artifacts");
          if (!this.execution) {
            const file = resolve(path, p.relativeDir, "tasks.md"),
              text = readFileSync(file, "utf8"),
              tasks = tasksFrom(text),
              lines = text.split("\n");
            const target = tasks.find((t) => t.id === task)!;
            lines[target.line] = lines[target.line].replace(/\[[ xX]\]/, "[x]");
            writeFileSync(file, lines.join("\n"));
            git(path, "add", "--", `${p.relativeDir}/tasks.md`);
          }
          // Checks may inspect the merged index, but must not leave unstaged or untracked output.
          if (
            git(path, "diff", "--name-only") ||
            git(path, "ls-files", "--others", "--exclude-standard")
          )
            throw new Error(
              "Integration checks left files to review; clean/stage them before --continue",
            );
          if (this.execution) assertStoreCodeIndex(path);
          tx.phase = "committing";
          this.save(s);
          git(
            path,
            "commit",
            "-m",
            `Integrate OpenSpec task ${task}\n\n${tx.marker}`,
          );
        }
        if (this.plan(change, undefined, path).fingerprint !== s.fingerprint) throw new Error("Recovered merge changed planning or preset sources");
        s.head = git(path, "rev-parse", "HEAD");
        a.phase = "integrated";
        if (this.execution || s.instructions?.runnerHooks) a.integrationCommit = s.head;
        delete s.transaction;
        this.save(s);
      }
      const integrated = { branch: s.integration.branch, path, head: s.head };
      if (s.instructions && hasActions(s.instructions.apply) && !readFeature(this.repo.stateDir, change)?.delegated &&
          p.tasks.every(t => this.satisfied(s, t.id))) {
        try {
          const owner = { ...localOwner(this.repo.root, change), underRunnerLock: true };
          const lifecycle = applyGate(owner, change, hashParts(s.fingerprint, s.instructions.digest), "all_done");
          if (lifecycle.status === "pending") return { ...integrated, lifecycle };
        } catch (error) {
          return { ...integrated, lifecycle: { status: "inspect", reason: String(error),
            next: `openspec-runner lifecycle history ${change} --json` } };
        }
      }
      return integrated;
    });
    if (mode === "abort") return result;
    try {
      const state = this.requireState(change), plan = this.plan(change);
      if (state.cleanupBatch?.some(id => !this.satisfied(state, id))) return result;
      if (plan.config.cleanup === "manual") {
        this.lock(() => {
          const saved = this.requireState(change);
          delete saved.cleanupBatch;
          this.save(saved);
        });
        return result;
      }
      const complete = plan.tasks.every(t => this.satisfied(state, t.id)) && !state.attempts.some(active);
      const cleanup = this.cleanup(change, complete ? [] : [...new Set(state.attempts.filter(a => a.phase === "integrated").map(a => a.task))], { all: complete });
      this.lock(() => { const s = this.requireState(change); delete s.cleanupBatch; this.save(s); });
      return { ...result, cleanup };
    } catch (error: any) {
      return { ...result, cleanup: { warning: error.message } };
    }
  }
  cleanup(change: string, ids: string[], options: CleanupOptions = {}) {
    return this.lock(() => {
      const s = this.requireState(change);
      if ((options.all && ids.length) || (options.confirm && (!options.attempt || options.dryRun)))
        throw new Error("Use --all or --tasks; confirmation requires --attempt and cannot be a dry-run");
      if (!options.all && (!ids.length || new Set(ids).size !== ids.length))
        throw new Error("Select task IDs explicitly");
      if (s.transaction) throw new Error("Finish or abort pending integration before cleanup");
      if (options.all) {
        let tasks: string[];
        if (s.completion?.head === s.head && s.completion.fingerprint === s.fingerprint) {
          git(this.repo.root, "cat-file", "-e", `${s.head}^{commit}`);
          tasks = s.completion.tasks;
        } else {
          const plan = this.plan(change, undefined, s.integration.path);
          if (plan.fingerprint !== s.fingerprint || git(s.integration.path, "rev-parse", "HEAD") !== s.head || !clean(s.integration.path))
            throw new Error("Integration plan/head differs from recorded state; cannot prove completion");
          tasks = plan.tasks.map(t => t.id);
        }
        if (!tasks.length || !tasks.every(id => this.satisfied(s, id)) || s.attempts.some(active))
          throw new Error("All planned tasks must be satisfied with no active attempts before --all cleanup");
        if (!options.dryRun) s.completion = { tasks, fingerprint: s.fingerprint, head: s.head };
      }
      const selected = options.all ? s.attempts : ids.map((id) => {
        const a = this.latest(s, id);
        if (!a || a.phase !== "integrated")
          throw new Error(`Only integrated tasks can be cleaned: ${id}`);
        return a;
      });
      if (options.attempt && !selected.some(a => a.id === options.attempt)) throw new Error("Selected attempt is not eligible for this cleanup scope");
      const results: CleanupResult[] = [];
      for (const a of selected) {
        if (options.attempt && a.id !== options.attempt) continue;
        let inspected: CleanupResult;
        try {
          inspected = inspectCleanup(this.repo, s, a);
          if (options.confirm && options.confirm !== inspected.token) throw new Error("Cleanup approval is stale; inspect and confirm the current state again");
          if (!options.dryRun && (inspected.status === "eligible" || (inspected.status === "confirmation-required" && options.confirm))) {
            const again = inspectCleanup(this.repo, s, a);
            if (again.token !== inspected.token) throw new Error("Worktree or terminal changed during cleanup; inspect again");
            closeInspectedTerminal(this.repo.root, a, inspected.terminal!, resolve(this.repo.stateDir, "logs", `${a.id}-terminal.json`));
            a.terminal.closed = true;
            this.save(s);
            const after = inspectCleanup(this.repo, s, a);
            if (after.status === "skipped" || after.contentsToken !== inspected.contentsToken)
              throw new Error("Worktree changed while closing terminal; review again");
            removeInspectedWorktree(this.repo.root, a, inspected, !!options.confirm);
            inspected.status = "removed";
          }
          if (!options.dryRun && ["removed", "already-removed"].includes(inspected.status)) a.cleaned = true;
        } catch (error: any) {
          inspected = { attempt: a.id, task: a.task, path: a.path, status: "failed", reasons: [error.message] };
        }
        results.push(inspected);
        if (!options.dryRun) {
          s.cleanupResults = [...(s.cleanupResults ?? []).filter(r => r.attempt !== a.id), inspected];
          this.save(s);
        }
      }
      return { cleaned: results.filter(r => ["removed", "already-removed"].includes(r.status)).map(r => r.task), branchesRetained: true, scope: { all: !!options.all, tasks: ids }, results };
    });
  }
  reconcile(change: string) {
    requireClear(localRunnerGate(this, change));
    const instructions = this.resolveInstructions(change);
    if (this.execution) throw new Error("Store plan changes require renewed approval and a replacement assignment");
    return this.lock(() => {
      this.assertActionIdentity(change);
      const s = this.requireState(change),
        p = this.plan(change);
      if (s.transaction || s.attempts.some(active))
        throw new Error(
          "Finish/report all active attempts and integration before reconciling",
        );
      this.assertPlanCommitted(p);
      if (
        !clean(s.integration.path) ||
        git(s.integration.path, "rev-parse", "HEAD") !== s.head
      )
        throw new Error("Integration worktree must be clean at recorded HEAD");
      this.resolveInstructions(change);
      if (p.fingerprint === s.fingerprint) {
        if (instructions?.digest === s.instructions?.digest) return { unchanged: true };
        invalidateFeature(this.repo.stateDir, change, "Effective instructions changed; renew approval");
        for (const a of s.attempts) if (a.phase !== "integrated") a.phase = "stale";
        if (instructions) s.instructions = instructions; else delete s.instructions;
        s.inventoryDigest = saveInventory(this.repo.stateDir, p, instructions);
        delete s.completion; this.save(s);
        return { unchanged: false, instructionDigest: instructions?.digest, head: s.head };
      }
      invalidateFeature(this.repo.stateDir, change, "Planning artifacts changed; approve the reconciled plan");
      if (
        s.baseline.some((id) => !p.assignments[id]) ||
        s.attempts.some(
          (a) => a.phase === "integrated" && !p.assignments[a.task],
        )
      )
        throw new Error(
          "Cannot remove satisfied task IDs during reconciliation",
        );
      const old = this.plan(change, undefined, s.integration.path);
      git(
        s.integration.path,
        "restore",
        "--source",
        git(this.repo.root, "rev-parse", "HEAD"),
        "--staged",
        "--worktree",
        "--",
        ...new Set([...old.files, ...p.files]),
      );
      const file = resolve(s.integration.path, p.relativeDir, "tasks.md"),
        lines = readFileSync(file, "utf8").split("\n");
      for (const t of tasksFrom(lines.join("\n")))
        lines[t.line] = lines[t.line].replace(
          /\[[ xX]\]/,
          this.satisfied(s, t.id) ? "[x]" : "[ ]",
        );
      writeFileSync(file, lines.join("\n"));
      git(s.integration.path, "add", "--", `${p.relativeDir}/tasks.md`);
      git(
        s.integration.path,
        "commit",
        "-m",
        `Reconcile runner plan for ${change}`,
      );
      for (const a of s.attempts)
        if (a.phase !== "integrated") a.phase = "stale";
      if (instructions) s.instructions = instructions; else delete s.instructions;
      s.inventoryDigest = saveInventory(this.repo.stateDir, p, instructions);
      s.fingerprint = p.fingerprint;
      s.planTasks = p.tasks.map(t => t.id);
      delete s.completion;
      delete s.cleanupBatch;
      s.head = git(s.integration.path, "rev-parse", "HEAD");
      this.save(s);
      return {
        fingerprint: s.fingerprint,
        head: s.head,
        invalidated: "All unintegrated attempts; explicitly retry them.",
      };
    });
  }
}
