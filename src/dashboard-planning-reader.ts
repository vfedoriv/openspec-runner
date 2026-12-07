import { readPlanningAssignmentContext } from "./model-policy-cli.js";
import type { PlanningProjectSelection } from "./settings-types.js";
/** Explicit current planning read; imported snapshots use recommendation rows instead. */
export function readPlanningAssignments(selection: PlanningProjectSelection, change?: string) {
  return readPlanningAssignmentContext(selection, change);
}
