import { inspectScenarios } from "./scenario-diff.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { readComponentBinding } from "./component-state.js";
import { CoordinationStore, stableDigest } from "./coordination-state.js";
import { resolveBoundExecutionContext, type ExecutionContext } from "./execution-context.js";
import { readFeature } from "./feature-state.js";
import { safeContextPath } from "./openspec-context.js";
import { presetProject } from "./openspec-presets.js";
import type { InstructionSnapshot } from "./openspec-snapshot.js";
import { numberedTasks } from "./task-source.js";
import { unredirectedPath } from "./platform-paths.js";
import { removalWarnings, comparePlans, historicalInventory, inventory, readInventory, type PlanDiff, type PlanInventory } from "./plan-diff.js";
import { currentStoreInventory, storeInventory } from "./planning-source.js";
import { Runner } from "./runner.js";
import { git, repository } from "./system.js";

type Diagnosis = PlanDiff & { scenarioReview?: ReturnType<typeof inspectScenarios>[]; fingerprint?: string; errors?: string[] };
type Selection = { cwd: string; change: string; execution?: ExecutionContext; refresh: boolean };
function unavailable(next: string): Diagnosis {
  return { baseline: "unavailable", external: "unknown", entries: [], affected: [], warnings: [], next };
}

function describeInstructions(result: PlanDiff, previous?: InstructionSnapshot, current?: InstructionSnapshot) {
  const entry = result.entries.find(e => e.path === "instructions");
  if (entry) entry.fields = (["schema", "preset", "rules", "context", "apply", "archive"] as const)
    .filter(key => JSON.stringify(previous?.[key]) !== JSON.stringify(current?.[key]));
}

export function readPlanDiff(input: Selection): Diagnosis {
  const { cwd, change, execution, refresh } = input;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(change)) throw new Error("Expected a change name");
  const scope = execution?.store;
  const result = unavailable(scope ? "renew-coordinator-approval" : "reconcile");
  let runner: Runner | undefined;
  let feature: ReturnType<typeof readFeature>, state: ReturnType<Runner["read"]>;
  let before: PlanInventory | undefined, after: PlanInventory | undefined;
  let previous: InstructionSnapshot | undefined, current: InstructionSnapshot | undefined;
  let root = cwd;
  const satisfied = new Set<string>();
  // Stale assignments can invalidate a plan after a task has been removed.
  // Preserve the reconciliation warning even when full validation fails.
  function inspectTasks(text: string) {
    if (!before || !satisfied.size) return;
    const remaining = new Set(numberedTasks(text).map(task => task.id));
    result.warnings.push(...removalWarnings(before, remaining, [...satisfied]));
  }
  try {
    runner = new Runner(cwd, undefined, execution);
    const dir = runner.repo.stateDir;
    feature = readFeature(dir, change);
    state = runner.read(change);
    for (const task of feature?.approval?.satisfiedTasks ?? []) satisfied.add(task.task);
    for (const id of state?.baseline ?? []) satisfied.add(id);
    if (state) for (const attempt of state.attempts)
      if (attempt.phase === "integrated" && runner.satisfied(state, attempt.task)) satisfied.add(attempt.task);
    root = feature?.planningRoot ?? runner.repo.root;
    const record = feature?.approval ?? state;
    previous = record?.instructions;
    if (feature) result.next = feature.delegated ? "renew-coordinator-approval" : "renew-approval";
    if (record && /^[0-9a-f]{64}$/.test(record.fingerprint)) result.fingerprint = record.fingerprint;
    if (scope) {
      const binding = readComponentBinding({ stateDir: dir, change });
      if (!binding || binding.assignment.version !== 2 || binding.assignmentId !== scope.assignmentId ||
          binding.featureId !== scope.featureId || binding.assignment.componentId !== scope.componentId ||
          stableDigest({ value: binding.assignment.planningSource }) !== stableDigest({ value: execution.planningSource }))
        throw new Error("Unverified assignment");
      const source = binding.assignment.planningSource;
      before = storeInventory(source);
      result.fingerprint = before.fingerprint;
      result.baseline = "verified";
      const store = new CoordinationStore({ root: scope.storeRoot, featureId: scope.featureId });
      const branch = store.readManifest({ revision: binding.historyRevision }).coordinationBranch;
      const revision = git(store.root, "rev-parse", `refs/heads/${branch}^{commit}`);
      after = currentStoreInventory({ storeRoot: scope.storeRoot, source, revision }, inspectTasks, files => { result.scenarioReview = [inspectScenarios(store.root, change, "component/" + scope.componentId, source.openspecRoot, revision, files)]; });
    } else if (record) {
      const base = feature?.approval?.base ?? state!.integration.base;
      before = record.inventoryDigest !== undefined ? readInventory(dir, record.inventoryDigest)
        : historicalInventory(runner.repo.root, change, base, record.fingerprint, previous);
      if (before.fingerprint !== record.fingerprint || before.instructionDigest !== previous?.digest) throw new Error("Identity mismatch");
      result.baseline = "verified";
    }
  } catch (error) {
    if (scope && result.baseline === "verified") {
      result.errors = [/missing|unknown revision|bad revision/i.test(String(error)) ? "Missing committed Store inputs or coordination branch." : "Invalid committed Store inputs."];
      result.warnings.push("Renew coordinator approval and replace the imported assignment.");
      return result;
    }
    before = undefined;
    if (scope || !runner) {
      result.warnings.push("Imported evidence unavailable or inconsistent. Verify the assignment and obtain renewed approval.");
      return result;
    }
  }
  if (!before) result.warnings.push("Approved inventory unavailable. Missing, corrupt or unverifiable evidence prevents a comparison.");
  const live = refresh && !scope && !feature?.delegated;
  if (!scope) {
    try {
      if (repository(root).common !== runner.repo.common) throw new Error("Invalid planning checkout");
      const taskPath = join(root, "openspec/changes", change, "tasks.md");
      if (before && satisfied.size && existsSync(taskPath) && unredirectedPath(taskPath))
        inspectTasks(readFileSync(taskPath, "utf8"));
      const missing = ["openspec/runner.yaml", ...["tasks.md", "execution.yaml"].map(name => `openspec/changes/${change}/${name}`)]
        .filter(path => !existsSync(join(root, path)));
      if (missing.length) {
        result.errors = missing.map(path => `Missing planning file: ${path}`);
        return result;
      }
      const plan = runner.plan(change, undefined, root);
      presetProject(root, change);
      current = live ? runner.resolveInstructions(change, root) : previous;
      after = inventory(plan, undefined, current);
      result.scenarioReview = [inspectScenarios(root, change, "local", "openspec", "", undefined, after.files)];
    } catch {
      result.errors = [live ? "Invalid current plan or instruction refresh failed." : "Invalid current planning files or planning checkout."];
      return result;
    }
  }
  if (!before || !after) return result;
  const diff = comparePlans(before, after, [...satisfied]);
  if (live) describeInstructions(diff, previous, current);
  else diff.external = "unknown";
  for (const entry of diff.entries) {
    try { safeContextPath(entry.path); } catch { entry.path = "[redacted]"; }
  }
  if (diff.entries.length && result.next === "renew-coordinator-approval")
    diff.warnings.push("Renew coordinator approval and replace the imported assignment.");
  return { ...diff, scenarioReview: result.scenarioReview, fingerprint: before.fingerprint, next: diff.entries.length ? result.next : "none" };
}

export function planDiffCommand(args: string[], cwd: string): Diagnosis {
  const { values: v, positionals } = parseArgs({ args, allowPositionals: true, options: {
    json: { type: "boolean" }, refresh: { type: "boolean" }, store: { type: "string" },
    feature: { type: "string" }, component: { type: "string" }, assignment: { type: "string" },
  } });
  const [action, change] = positionals;
  if (action !== "diff" || positionals.length !== 2 || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(change) ||
      (v.store ? !v.feature || !v.component : v.feature || v.component || v.assignment))
    throw new Error("Use plan diff CHANGE [--refresh] [--store PATH --feature ID --component ID --assignment ID] --json");
  let execution: ExecutionContext | undefined;
  if (v.store) {
    try {
      execution = resolveBoundExecutionContext({ implementationRoot: cwd, change, storeRoot: v.store,
        featureId: v.feature!, componentId: v.component!, assignmentId: v.assignment });
    } catch {
      return { ...unavailable("renew-coordinator-approval"), warnings: ["No verified matching Store assignment. Check selectors and imported evidence."] };
    }
  }
  return readPlanDiff({ cwd, change, execution, refresh: !!v.refresh });
}
