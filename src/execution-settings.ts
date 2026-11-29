import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isAlias, isMap, isScalar, parseDocument, visit } from "yaml";
import { readComponentBinding } from "./component-state.js";
import { featureActive, readFeature } from "./feature-state.js";
import { agentMayBeActive } from "./harnesses/lifecycle.js";
import { getHarness } from "./harnesses/registry.js";
import { assignmentsFrom, initExecution, loadPlan } from "./plan.js";
import { publishExclusive, replaceBytes } from "./platform-files.js";
import { containedPath, samePath, unredirectedPath } from "./platform-paths.js";
import { Runner } from "./runner.js";
import { attempt, git } from "./system.js";
import { discoverStoreSettings } from "./store-settings.js";
import { observeStoreSettings } from "./store-settings-guards.js";
import { withOptionalStoreSettingsMutation } from "./store-settings-mutation.js";

export function editExecutionSettings(change: string, input: unknown, confirm?: string, cwd = process.cwd(), planningProject?: string) {
  const runner = new Runner(cwd);
  const root = planningProject ?? runner.repo.root, { stateDir } = runner.repo;
  if (!planningProject) {
    const revisions = new Set([...(attempt(() => git(runner.repo.root, "rev-parse", "--verify", "HEAD")) ? ["HEAD"] : []),
      ...git(runner.repo.root, "for-each-ref", "--format=%(objectname)", "refs/heads").split("\n").filter(Boolean)]);
    const store = lstatSync(resolve(runner.repo.root, ".openspec-store", "store.yaml"), { throwIfNoEntry: false }) ||
      [...revisions].some(revision => git(runner.repo.root, "ls-tree", "-r", "--name-only", revision, "--", "runner/features").split("\n")
        .some(path => /^runner\/features\/[^/]+\/manifest\.yaml$/.test(path)));
    if (store) throw new Error("Store execution settings require explicit --store selection; use execution-settings CHANGE --store STORE_PATH [--component ID] --file PATCH --dry-run --json");
  }
  if (planningProject && (!containedPath(runner.repo.root, root) || !unredirectedPath(root)))
    throw new Error("Store planning root must remain inside the selected Store root without redirects");
  const edit = () => {
    const storeTarget = planningProject ? discoverStoreSettings({ storeRoot: runner.repo.root, change }).find(target =>
      target.kind === "execution" && samePath(target.path, resolve(root, "openspec", "changes", change, "execution.yaml"))) : undefined;
    if (planningProject && !storeTarget) throw new Error("Canonical Store execution target is unavailable");
    const observation = storeTarget ? observeStoreSettings(storeTarget) : undefined;
    if (observation && (observation.pending.length || observation.impacts.some(impact => impact.blockers.length)))
      throw new Error("Obtain revised settings from the coordinator after active assignments and pending work are quiescent");
    const feature = readFeature(stateDir, change);
    const state = runner.read(change);
    if (feature?.delegated || readComponentBinding({ stateDir, change }))
      throw new Error("Obtain revised settings from the coordinator for delegated work");
    if (feature && !samePath(feature.planningRoot, root))
      throw new Error("Open the recorded planning checkout to edit assignments");
    if (state?.completion || state?.transaction || feature?.archive || feature?.transaction || feature?.phase === "completed" ||
        state?.attempts.some(attempt => ["preparing", "manual", "launching", "running"].includes(attempt.phase) || agentMayBeActive(attempt)) ||
        feature?.jobs.some(job => featureActive(job) || job.role === "repair" && job.phase === "completed" && job.report?.outcome === "completed"))
      throw new Error("Finish active work and pending integration before editing assignments");
    const starter = initExecution(root, change, { dryRun: true });
    const path = resolve(root, starter.path);
    if (!unredirectedPath(path)) throw new Error("Expected an ordinary planning file");
    const readExisting = () => {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat) return undefined;
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1) throw new Error("Expected an ordinary planning file");
      if (stat.size > 1024 * 1024) throw new Error("execution.yaml exceeds 1 MiB");
      return readFileSync(path);
    };
    const bytes = readExisting();
    const original = bytes?.toString("utf8") ?? starter.yaml;
    if (bytes && !Buffer.from(original).equals(bytes)) throw new Error("execution.yaml must be valid UTF-8");
    const document = parseDocument(original);
    if (document.errors.length) throw document.errors[0];
    visit(document, (_, node) => { if (isAlias(node)) throw new Error("Resolve YAML aliases before editing assignments"); });
    const plan = loadPlan(root, change, original);
    const beforeRaw = document.toJS();
    if (state && plan.tasks.some(task => !task.completed && !runner.satisfied(state, task.id) &&
        runner.latest(state, task.id)?.phase === "completed"))
      throw new Error("Integrate completed task work before editing assignments");
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype ||
        Object.keys(input).some(key => !["agent", "tasks"].includes(key))) throw new Error("Invalid execution settings patch");
    const patch = input as { agent?: unknown; tasks?: unknown };
    const tasks = patch.tasks === undefined ? [] : patch.tasks;
    if (!Array.isArray(tasks)) throw new Error("Invalid tasks patch");
    if (patch.agent !== undefined) {
      if (document.get("version") === 1) {
        if (patch.agent !== "codex" && patch.agent !== null) throw new Error("Version 1 agent changes require explicit migration to version 2 outside this editor");
      } else if (patch.agent === null) document.delete("agent");
      else document.set("agent", patch.agent);
    }
    const effortKey = document.get("version") === 1 ? "reasoningEffort" : "effort";
    const mappings = document.get("tasks", true);
    if (!isMap(mappings)) throw new Error("Expected task mappings");
    const seen = new Set<string>();
    for (const row of tasks) {
      if (!row || typeof row !== "object" || Array.isArray(row) || Object.getPrototypeOf(row) !== Object.prototype || Object.keys(row).some(key => !["id", "model", "effort", "dependsOn", "parallel"].includes(key)))
        throw new Error("Invalid task settings patch");
      const task = plan.tasks.find(task => task.id === row.id);
      if (!task || seen.has(task.id)) throw new Error(`Unknown or duplicate task: ${row.id}`);
      if (task.completed || state && runner.satisfied(state, task.id)) throw new Error(`Task is already satisfied: ${task.id}`);
      seen.add(task.id);
      const node = mappings.items.find(pair => isScalar(pair.key) && String(pair.key.value) === task.id)?.value;
      if (!isMap(node)) throw new Error(`Expected a task mapping: ${task.id}`);
      if (row.dependsOn !== undefined && !Array.isArray(row.dependsOn)) throw new Error(`Invalid dependencies: ${task.id}`);
      for (const field of ["dependsOn", "parallel"] as const) {
        if (row[field] !== undefined) node.set(field, row[field]);
      }
      for (const [field, key] of [["model", "model"], ["effort", effortKey]]) {
        const value: unknown = row[field];
        if (value === undefined) continue;
        if (value === null) node.delete(key);
        else {
          if (typeof value !== "string" || !value.trim() || /[\x00-\x1f\x7f]/.test(value)) throw new Error(`Invalid ${field}`);
          node.set(key, value);
        }
      }
    }
    const assignments = assignmentsFrom(document.toJS(), plan.tasks);
    const candidate = loadPlan(root, change, document.toString());
    const agentChanged = candidate.agent !== plan.agent || document.get("agent") !== beforeRaw.agent;
    if (agentChanged && plan.tasks.some(task => task.completed || state && runner.satisfied(state, task.id)))
      throw new Error("Cannot change the harness while tasks are already satisfied");
    const adapter = getHarness(candidate.agent);
    const config = candidate.config.agents[candidate.agent];
    const configuredModel = config?.defaultModel;
    const inherited = (!agentChanged ? feature?.approval?.implementation : undefined) ??
      (configuredModel && configuredModel !== "session" ? { model: configuredModel } : undefined);
    const resolved = new Map<string, ReturnType<typeof adapter.resolveSettings> | undefined>();
    for (const task of candidate.tasks) {
      const after = assignments[task.id];
      const canResolve = inherited || after.model && after.model !== "session";
      try {
        resolved.set(task.id, canResolve || candidate.agent.startsWith("copilot") ? adapter.resolveSettings(after, inherited, config) : undefined);
      } catch (error) { throw new Error(`Incompatible execution settings for task ${task.id}: ${error instanceof Error ? error.message : String(error)}`); }
    }
    const changes = [...new Set([...seen, ...(agentChanged ? plan.tasks.map(task => task.id) : [])])].filter(task => agentChanged || JSON.stringify(document.toJS().tasks[task]) !== JSON.stringify(beforeRaw.tasks[task])).map(task => {
      const after = assignments[task];
      const effective = resolved.get(task);
      const effort = after.effort ?? after.reasoningEffort;
      const modelSource = after.model && after.model !== "session" ? "Task setting"
        : !effective ? "Unresolved" : !agentChanged && feature?.approval ? "Approved implementation default" : "Project default";
      const effortSource = effort ? "Task setting"
        : !effective ? "Unresolved" : effective.effort ?? effective.reasoningEffort
          ? "Approved implementation default" : "Harness default";
      const validation = !effective && effort ? "Validate effort after the model resolves at launch or approval" : undefined;
      return { task, before: plan.assignments[task], after, effective, modelSource, effortSource, validation };
    });
    const next = original.includes("\r\n") ? document.toString().replace(/\n/g, "\r\n") : document.toString();
    const diff = (agentChanged ? [`- agent: ${beforeRaw.agent ?? `inherit (${plan.agent})`}\n+ agent: ${document.get("agent") ?? `inherit (${candidate.agent})`}`] : []).concat(changes.map(({ task }) => {
      const before = beforeRaw.tasks[task], after = document.toJS().tasks[task];
      const fields = ["model", effortKey, "dependsOn", "parallel"].map(field => [field, field === "dependsOn" ? JSON.stringify(before[field]) : before[field], field === "dependsOn" ? JSON.stringify(after[field]) : after[field]]);
      return [`Task ${task}`, ...fields.filter(([, oldValue, newValue]) => oldValue !== newValue)
        .flatMap(([field, oldValue, newValue]) => [`- ${field}: ${oldValue ?? "inherit"}`, `+ ${field}: ${newValue ?? "inherit"}`])].join("\n");
    })).join("\n");
    const token = createHash("sha256").update(JSON.stringify([
      planningProject ? { head: git(runner.repo.root, "rev-parse", "HEAD"), fingerprint: plan.fingerprint } : runner.actionIdentity(change, original), path, bytes?.toString("base64") ?? null,
      plan.tasks.map(task => [task.id, task.completed]), next, input, observation,
    ])).digest("hex");
    if (confirm !== undefined) {
      const current = readExisting();
      if (token !== confirm || !unredirectedPath(path) || (bytes ? !current?.equals(bytes) : current !== undefined))
        throw new Error("Assignment preview is stale; review it again");
      if (changes.length) (bytes ? replaceBytes : publishExclusive)(path, Buffer.from(next));
    }
    const nextSteps = changes.length ? [
      "Review and commit execution.yaml",
      ...(state ? ["Reconcile the committed plan. All unintegrated attempts become stale."] : []),
      ...(feature ? ["Approve the updated managed plan"] : []),
    ] : [];
    return { path, token, changes, diff, createsFile: !bytes && changes.length > 0,
      message: changes.length ? undefined : "No assignment changes", applied: confirm !== undefined && changes.length > 0, nextSteps };
  };
  return confirm === undefined ? edit() : withOptionalStoreSettingsMutation(planningProject ? runner.repo.root : undefined, () => runner.lock(edit));
}
