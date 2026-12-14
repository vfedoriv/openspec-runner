import { replayStatus, type CoordinationSnapshot, type CoordinationEvent, type AssignmentRecord, type SubmissionRecord, type SatisfiedTaskBaseline } from "./coordination-state.js";
import { loadSourcePlan, type StorePlanningSource } from "./planning-source.js";
import { tasksFrom, uncheckedTaskContent, type Plan } from "./plan.js";
import { git, attempt } from "./system.js";
import type { HarnessSettings } from "./harnesses/types.js";
import type { PinnedContext } from "./openspec-context.js";

interface HistoricalInput { snapshot: CoordinationSnapshot; componentId: string; plan: Plan; source?: StorePlanningSource; contract: PinnedContext }

/** An editor can retain historical tuples, but cannot issue executable baseline proof. */
export function historicalTaskSettingsForEdit(options: HistoricalInput): Record<string, HarnessSettings> {
  return historicalSnapshot(options, () => true).historical;
}

/** Only authoritative accepted code already contained in the new base can become baseline. */
export function satisfiedTaskSnapshot(options: HistoricalInput & { root: string; base: string }) {
  return historicalSnapshot(options, commit => !!attempt(() => { git(options.root, "merge-base", "--is-ancestor", commit, options.base); return true; }));
}

function historicalSnapshot(options: HistoricalInput, contains: (commit: string) => boolean) {
  const { snapshot, componentId, plan } = options;
  const result: { satisfiedTasks: SatisfiedTaskBaseline[]; historical: Record<string, HarnessSettings> } = { satisfiedTasks: [], historical: {} };
  const status = replayStatus({ snapshot }), progress = status.components[componentId];
  if (!progress || progress.dependencyStale) return result;
  const events = snapshot.records.filter((r): r is CoordinationEvent => r.kind === "event");
  const delivered = progress.mergedHistory?.at(-1);
  const merged = progress.acceptedCommit && (progress.acceptedCommit !== delivered?.commit || progress.submissionId !== delivered?.submissionId) ? undefined : delivered;
  const acceptance = events.filter((r): r is Extract<CoordinationEvent, { type: "accepted" }> => r.type === "accepted" && r.componentId === componentId &&
    (merged ? r.assignmentId === merged.assignmentId && r.submissionId === merged.submissionId && r.commit === merged.commit
      : !progress.requiresReapproval && r.assignmentId === progress.assignmentId && r.submissionId === progress.submissionId && r.commit === progress.acceptedCommit)).at(-1);
  if (!acceptance) return result;
  const assignment = snapshot.records.find((r): r is AssignmentRecord => r.kind === "assignment" && r.id === acceptance.assignmentId);
  const receipt = snapshot.records.find((r): r is SubmissionRecord => r.kind === "submission" && r.id === acceptance.submissionId);
  if (!assignment || assignment.version !== 2 || !receipt || receipt.version !== 2 || assignment.componentId !== componentId ||
      assignment.repository !== snapshot.manifest.components[componentId].repository || receipt.assignmentId !== assignment.id ||
      receipt.owner !== assignment.owner || receipt.repository !== assignment.repository || receipt.change !== assignment.change ||
      receipt.outcome !== "completed" || receipt.result?.commit !== acceptance.commit || receipt.review?.commit !== acceptance.commit) return result;
  const merge = merged ? events.find((r): r is Extract<CoordinationEvent, { type: "merged" }> => r.type === "merged" && r.componentId === componentId &&
    r.submissionId === receipt.id && r.commit === acceptance.commit && r.deliveryCommit === merged.deliveryCommit && r.sequence > acceptance.sequence) : undefined;
  if (merged && !merge) return result;
  if (events.some(r => r.type === "revoked" && r.assignmentId === assignment.id && r.sequence < (merge?.sequence ?? Number.POSITIVE_INFINITY))) return result;
  if (events.some(r => r.type === "invalidated" && r.componentId === componentId && r.sequence > acceptance.sequence)) return result;
  const currentApproval = snapshot.records.find(r => r.kind === "approval" && r.id === status.approvalId);
  const inventory = (dependencies: { componentId: string; milestone: string }[]) => dependencies
    .map(dependency => `${dependency.componentId}:${dependency.milestone}`).sort().join("\n");
  const visited = new Set<string>();
  const dependenciesCurrent = (selected: AssignmentRecord): boolean => {
    const identity = `${selected.componentId}:${selected.id}`;
    if (visited.has(identity)) return true;
    visited.add(identity);
    if (inventory(selected.dependencies) !== inventory(snapshot.manifest.components[selected.componentId].dependencies)) return false;
    if (events.some(event => event.type === "invalidated" && event.componentId === selected.componentId && event.sequence > acceptance.sequence)) return false;
    for (const dependency of selected.dependencies) {
      const upstream = status.components[dependency.componentId];
      const commit = dependency.milestone === "merged" ? upstream?.deliveryCommit : upstream?.acceptedCommit;
      if (!upstream || upstream.dependencyStale || !commit || commit !== dependency.commit) return false;
      const deliveredUpstream = upstream.mergedHistory?.find(history => history.deliveryCommit === commit);
      const upstreamAcceptance = events.find((event): event is Extract<CoordinationEvent, { type: "accepted" }> => event.type === "accepted" &&
        event.componentId === dependency.componentId && (dependency.milestone === "merged" ? event.assignmentId === deliveredUpstream?.assignmentId && event.submissionId === deliveredUpstream.submissionId
          : event.commit === commit && event.submissionId === upstream.submissionId));
      const upstreamAssignment = snapshot.records.find((record): record is AssignmentRecord => record.kind === "assignment" && record.id === upstreamAcceptance?.assignmentId);
      if (!upstreamAcceptance || !upstreamAssignment || !dependenciesCurrent(upstreamAssignment)) return false;
      if (upstream.requiresReapproval) {
        // Approval renewal alone is harmless only when the current approval
        // explicitly pins the same reviewed upstream work as its baseline.
        const proof = currentApproval?.kind === "approval" ? currentApproval.components[dependency.componentId]?.satisfiedTasks : undefined;
        const upstreamReceipt = snapshot.records.find((record): record is SubmissionRecord => record.kind === "submission" && record.id === upstreamAcceptance.submissionId);
        if (!upstreamReceipt || !upstreamReceipt.tasks.every(task => proof?.some(done => done.task === task.id && done.assignmentId === upstreamAssignment.id &&
            done.acceptanceId === upstreamAcceptance.id && done.submissionId === upstreamReceipt.id && done.commit === upstreamAcceptance.commit &&
            (dependency.milestone !== "merged" || done.deliveryCommit === commit)))) return false;
      }
    }
    return true;
  };
  if (!dependenciesCurrent(assignment)) return result;
  // Squash/rebase delivery has its own validated canonical commit identity.
  if (!contains(merge?.deliveryCommit ?? acceptance.commit)) return result;
  const previous = loadSourcePlan(assignment.planningSource);
  const nextSource = options.source;
  if (!nextSource || nextSource.kind !== "store") return result;
  const reviewed = (files: typeof assignment.planningSource.files) => files.filter(file => !/\/(?:model-policy|runner|execution)\.yaml$/.test(file.path))
    .map(file => [file.path, file.path.endsWith("/tasks.md") ? uncheckedTaskContent(file.content, tasksFrom(file.content)) : file.content]).sort(([a], [b]) => a.localeCompare(b));
  if (JSON.stringify(reviewed(assignment.planningSource.files)) !== JSON.stringify(reviewed(nextSource.files))) return result;
  const context = (value: PinnedContext): unknown => ({ repository: value.repository, change: value.change, storeId: value.storeId,
    selections: value.selections, files: reviewed(value.files), references: value.references?.map(context) });
  if (JSON.stringify(context(assignment.contract)) !== JSON.stringify(context(options.contract))) return result;
  for (const task of receipt.tasks) {
    const oldTask = previous.tasks.find(t => t.id === task.id), current = plan.tasks.find(t => t.id === task.id);
    if (!task.completed || !oldTask || !current || oldTask.description !== current.description ||
        JSON.stringify(previous.assignments[task.id].dependsOn) !== JSON.stringify(plan.assignments[task.id].dependsOn) ||
        previous.assignments[task.id].parallel !== plan.assignments[task.id].parallel) continue;
    result.satisfiedTasks.push({ task: task.id, assignmentId: assignment.id, submissionId: receipt.id, acceptanceId: acceptance.id,
      commit: acceptance.commit, ...(merge ? { mergeId: merge.id, deliveryCommit: merge.deliveryCommit } : {}) });
    result.historical[task.id] = structuredClone(assignment.settings.tasks[task.id]);
  }
  return result;
}
