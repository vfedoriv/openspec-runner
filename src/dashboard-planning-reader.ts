import type { DashboardSnapshot } from "./dashboard-types.js";
import { createHash } from "node:crypto";
import { machineMapSource } from "./repository-map.js";

import { readPlanningAssignmentContext } from "./model-policy-cli.js";
import type { PlanningProjectSelection } from "./settings-types.js";
/** Explicit current planning read; imported snapshots use recommendation rows instead. */
export function readPlanningAssignments(selection: PlanningProjectSelection, change?: string) {
  return readPlanningAssignmentContext(selection, change);
}

export function conflictRevision(snapshot: DashboardSnapshot, selection: PlanningProjectSelection, change: string) {
  const context = selection.kind === "store" ? snapshot.storeContext : undefined;
  let mapDigest: string | undefined;
  if (context) {
    try {
      const { bytes } = machineMapSource(context.map);
      if (bytes) mapDigest = createHash("sha256").update(bytes).digest("hex");
    } catch { /* A removed or unreadable map invalidates previous evidence. */ }
  }
  return JSON.stringify([selection, change, context, mapDigest, snapshot.settings?.stale, snapshot.sources?.coordination?.stale,
    snapshot.features.map(f => [f.id, f.planFingerprint, f.phase, f.coordination?.head])]);
}
