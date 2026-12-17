import { readExecutionProfiles } from "./execution-profiles.js";
import { planningTarget } from "./planning-settings-guards.js";
import type { DashboardSnapshot } from "./dashboard-types.js";
import { createHash } from "node:crypto";
import { readdirSync, lstatSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { checkedPath, safeName } from "./conflict-sources.js";
import { git } from "./system.js";
import { machineMapSource, parseMachineMap } from "./repository-map.js";

import { readPlanningAssignmentContext } from "./model-policy-cli.js";
import type { PlanningProjectSelection } from "./settings-types.js";
/** Explicit current planning read; imported snapshots use recommendation rows instead. */
export function readPlanningAssignments(selection: PlanningProjectSelection, change?: string) {
  const context = readPlanningAssignmentContext(selection, change);
  if (!change) return context;
  try {
    const target = planningTarget(selection, "runner", "openspec/runner.yaml");
    return { ...context, templates: readExecutionProfiles(resolve(target.path, "../..")).profiles.map(p => p.id) };
  } catch (error) { return { ...context, templateError: String(error) }; }
}

// Only called for an explicit scan or while its evidence is open.
function localRevision(root: string, change: string) {
  const digest = createHash("sha256");
  const base = checkedPath(root, ["openspec", "changes"])!;
  const names = readdirSync(base).sort().filter(name => name !== "archive" && name !== change);
  for (const name of [change, ...names.slice(0, 199)]) {
    if (!safeName(name)) continue;
    const dir = checkedPath(base, [name], true);
    if (!dir) continue;
    const specs = checkedPath(dir, ["specs"], true);
    const deltas = specs ? readdirSync(specs).sort().filter(safeName).map(cap => ["specs", cap, "spec.md"]) : [];
    for (const parts of [["proposal.md"], ["design.md"], ["tasks.md"], ...deltas]) {
      const file = checkedPath(dir, parts, true);
      if (!file) continue;
      const stat = lstatSync(file);
      digest.update(JSON.stringify([file, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]));
    }
  }
  return digest.digest("hex");
}

export function conflictRevision(snapshot: DashboardSnapshot, selection: PlanningProjectSelection, change: string) {
  const context = selection.kind === "store" ? snapshot.storeContext : undefined;
  const inputs: unknown[] = [];
  try {
    if (selection.kind === "local") inputs.push(localRevision(selection.root, change));
    else if (context) {
      const { bytes } = machineMapSource(context.map);
      if (!bytes) throw Error("Missing map");
      inputs.push(createHash("sha256").update(bytes).digest("hex"));
      const paths = new Set(Object.values(parseMachineMap(bytes)));
      if (paths.size > 200) throw Error("Map exceeds scan limit");
      for (const path of paths) {
        const root = resolve(dirname(context.map), path);
        try { inputs.push(git(root, "rev-parse", "--verify", "HEAD")); }
        catch { inputs.push(null); }
      }
    }
  } catch { inputs.push("unknown", snapshot.collectedAt); }
  return JSON.stringify([selection, change, context, inputs, snapshot.settings?.stale, snapshot.sources?.coordination?.stale,
    snapshot.features.map(f => [f.id, f.planFingerprint, f.phase, f.coordination?.head])]);
}
