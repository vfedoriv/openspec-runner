import { replayStatus, stableDigest, type CoordinationSnapshot, type CommitTuple } from "./coordination-state.js";
import { blocking, readFeature, validateFeatureReport, type FeatureState } from "./feature-state.js";
import { completionProblem } from "./harnesses/lifecycle.js";
import { buildQueue, hashParts, pending } from "./lifecycle-actions.js";
import { histories, localOwner, startQueue, type LifecycleOwner } from "./lifecycle-journal.js";
import { missingCompletions, workflowStatus, type Gate } from "./lifecycle-workflow.js";
import type { Action } from "./openspec-instructions.js";
import type { RunnerHook } from "./runner-hook-source.js";
import { Runner, type State } from "./runner.js";
import { shellCommand } from "./system.js";

export type RunnerEvidence = { scope: string } & (
  { state?: State; feature?: FeatureState } | { snapshot: CoordinationSnapshot; approvalId?: string }
);
export type RunnerEvent = {
  hook: RunnerHook; scope: string; evidenceId: string; digest: string; task?: string; actions: Action[];
};

export function runnerEvents(evidence: RunnerEvidence): RunnerEvent[] {
  const { scope } = evidence;
  const events: RunnerEvent[] = [];
  const shared = "snapshot" in evidence;
  const approval = shared ? evidence.snapshot.records.find(r => r.kind === "approval" && r.id === evidence.approvalId) : undefined;
  const instructions = shared
    ? (approval?.kind === "approval" ? approval.instructions : undefined)
    : evidence.feature?.approval?.instructions ?? evidence.state?.instructions;
  if (!instructions?.runnerHooks) return [];
  const { digest, runnerHooks } = instructions;
  function add(hook: RunnerHook, evidenceId: string, task?: string) {
    const actions = runnerHooks[hook];
    if (actions?.length) events.push({ scope, digest, hook, evidenceId, actions, ...(task ? { task } : {}) });
  }
  if (shared) {
    const { snapshot, approvalId } = evidence;
    add("custom.runner.plan.approved", approvalId!);
    const deliveries = new Map<number, CommitTuple>();
    if (runnerHooks["custom.runner.delivery.completed"]) replayStatus({ snapshot, approvalId, deliveries });
    const seen = new Set<string>();
    for (const record of snapshot.records.filter(r => r.kind === "event").sort((a, b) => a.sequence - b.sequence)) {
      if (record.type === "reviewed" && record.approvalId === approvalId) add("custom.runner.review.completed", record.id);
      const tuple = deliveries.get(record.sequence);
      if (tuple) {
        const id = [snapshot.manifest.featureId, approvalId, stableDigest({ value: tuple })].join(":");
        if (!seen.has(id)) add("custom.runner.delivery.completed", id);
        seen.add(id);
      }
    }
    return events;
  }
  const { state, feature } = evidence;
  if (feature?.delegated) return [];
  const plan = feature?.approval;
  if (plan) add("custom.runner.plan.approved", plan.token);
  for (const a of [...state?.attempts ?? []].sort((a, b) => (a.runnerSequence ?? 0) - (b.runnerSequence ?? 0))) {
    if (a.instructionDigest !== digest || a.runnerApproval && a.runnerApproval !== plan?.token) continue;
    if (a.phase === "integrated" && a.integrationCommit) add("custom.runner.integration.completed", a.id + ":" + a.integrationCommit, a.task);
    else if (a.worker?.exitedAt && !a.worker.terminationUncertain &&
        (a.phase === "failed" || a.phase === "completed" && a.worker.exitCode !== undefined && a.worker.exitCode !== 0))
      add("custom.runner.task.failed", a.id, a.task);
  }
  if (!plan || !feature) return events;
  for (const job of feature.jobs) {
    const report = job.report;
    if (job.role !== "review" || job.phase !== "completed" || job.approvalToken !== plan.token || job.instructionDigest !== digest ||
        !job.worker?.exitedAt || job.worker.exitCode !== 0 || completionProblem(job) || report?.outcome !== "completed" ||
        report.attempt !== job.id || report.session !== job.session || report.head !== job.base ||
        report.fingerprint !== plan.fingerprint || job.fingerprint !== plan.fingerprint) continue;
    validateFeatureReport(report, "review");
    add("custom.runner.review.completed", job.id);
    if (job.round >= plan.maxFixRounds && report.findings!.some(blocking))
      add("custom.runner.repair.exhausted", plan.token + ":" + job.id);
  }
  return events;
}

export function runnerOperation({ scope, digest, hook, evidenceId }: RunnerEvent) {
  return "runner-" + hashParts(scope, digest, hook, evidenceId);
}

export function eventQueue(event: RunnerEvent) {
  return buildQueue(event.scope, runnerOperation(event), event.hook, event.actions);
}

export function offerRunnerEvent(owner: LifecycleOwner, event: RunnerEvent): Gate {
  const queue = startQueue(owner, eventQueue(event));
  const current = pending(queue);
  if (!current) return { status: "clear" };
  const args = ["openspec-runner", "lifecycle", "list", owner.kind === "local" ? owner.change ?? owner.scope : owner.store.readManifest().sharedChange, "--json"];
  if (owner.kind === "shared") args.push("--store", owner.store.root, "--feature", owner.store.featureId, "--expected-head", owner.store.readSnapshot().head);
  return { status: "pending", operationId: queue.operationId, key: current.key, next: shellCommand(args) };
}

/** Offline projection. Only a coordinator mutation may reserve the first eligible queue. */
export function observedEvents(owner: LifecycleOwner, cwd: string) {
  const { scope } = owner;
  if (owner.kind === "shared") {
    if (owner.component) return [];
    const snapshot = owner.store.readSnapshot();
    const approval = owner.store.authoritativeApproval({ snapshot });
    if (!approval?.instructions?.runnerHooks || missingCompletions(owner.store, snapshot, approval).length) return [];
    return runnerEvents({ snapshot, approvalId: approval.id, scope });
  }
  const change = owner.change!;
  const state = new Runner(cwd).read(change), feature = readFeature(owner.stateDir, change);
  const snapshot = feature?.approval?.instructions ?? state?.instructions;
  if (!snapshot?.runnerHooks) return [];
  const done = !!state?.planTasks?.every(id => state.baseline.includes(id) || state.attempts.some(a => a.task === id && a.phase === "integrated"));
  if (snapshot.apply.completed.length && workflowStatus(cwd, change, snapshot, done).lifecycle?.next) return [];
  return runnerEvents({ scope, feature, state });
}

export function nextRunnerEvent(owner: LifecycleOwner, events: RunnerEvent[]) {
  if (!events.length) return;
  const queues = histories(owner).map(h => h.queue);
  if (queues.some(q => pending(q)?.key.hook.startsWith("change."))) return;
  const byId = new Map(queues.map(q => [q.operationId, q]));
  for (const event of events) {
    const existing = byId.get(runnerOperation(event));
    if (!existing || pending(existing)) return event;
  }
}

export function localRunnerGate(runner: Runner, change: string): Gate {
  if (runner.execution) return { status: "clear" };
  const cwd = runner.repo.root;
  const feature = readFeature(runner.repo.stateDir, change);
  if (feature?.delegated || !(feature?.approval?.instructions ?? runner.read(change)?.instructions)?.runnerHooks) return { status: "clear" };
  const owner = localOwner(cwd, change);
  const event = nextRunnerEvent(owner, observedEvents(owner, cwd));
  return event ? offerRunnerEvent(owner, event) : { status: "clear" };
}

export function localRunnerFollowup(runner: Runner, change: string) {
  try {
    const lifecycle = localRunnerGate(runner, change);
    return lifecycle.status === "pending" ? { lifecycle } : {};
  } catch (error) {
    return { lifecycle: { status: "inspect", reason: String(error) } };
  }
}

/** Ordinary status exposes references only, even for historical shared snapshots. */
export function runnerReferences(evidence: RunnerEvidence): { runnerEvents?: (Omit<RunnerEvent, "actions" | "scope"> & { operationId: string })[] } {
  const events = runnerEvents(evidence);
  if (!events.length) return {};
  return { runnerEvents: events.map(event => ({
    operationId: runnerOperation(event), hook: event.hook, evidenceId: event.evidenceId, digest: event.digest, task: event.task,
  })) };
}

export function localRunnerReferences(cwd: string, change: string, state?: State, feature?: FeatureState): ReturnType<typeof runnerReferences> {
  if (feature?.delegated || !(feature?.approval?.instructions ?? state?.instructions)?.runnerHooks) return {};
  return runnerReferences({ scope: localOwner(cwd, change).scope, state, feature });
}
