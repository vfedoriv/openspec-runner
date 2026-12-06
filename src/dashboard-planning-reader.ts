import { loadPlan } from "./plan.js";
import { storeProjectRoot } from "./store-setup.js";
import type { PlanningProjectSelection } from "./settings-types.js";
/** Explicit current planning read; imported snapshots use recommendation rows instead. */
export function readPlanningAssignments(selection: PlanningProjectSelection, change: string) {
  const root = selection.kind === "local" ? selection.root : storeProjectRoot(selection.storeRoot, selection.componentId);
  const plan = loadPlan(root, change);
  return { harness: plan.agent, tasks: plan.tasks.map(task => ({ task, assignment: plan.assignments[task.id] })) };
}
