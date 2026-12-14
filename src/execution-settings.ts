import { createHash } from "node:crypto";
import { assertSettingsPolicy, evaluatePlanPolicy } from "./model-policy-enforcement.js";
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
        Object.keys(input).some(key => key !== "changes") || !Array.isArray((input as any).changes))
      throw new Error("Invalid execution SettingsPatch; regenerate patch using changes/path/value or remove");
    const edits = (input as import("./settings-types.js").SettingsPatch).changes;
    const seen = new Set<string>(), paths: string[][] = [];
    const mappings = document.get("tasks", true);
    if (!isMap(mappings)) throw new Error("Expected task mappings");
    for (const edit of edits) {
      if (!edit || typeof edit !== "object" || Array.isArray(edit) || Object.getPrototypeOf(edit) !== Object.prototype ||
          Object.keys(edit).some(key => !["path", "value", "remove"].includes(key)) || !Array.isArray(edit.path) ||
          edit.path.some(key => typeof key !== "string" || !key || ["__proto__", "constructor", "prototype"].includes(key)) ||
          Object.hasOwn(edit, "value") === Object.hasOwn(edit, "remove") || Object.hasOwn(edit, "remove") && edit.remove !== true ||
          Object.hasOwn(edit, "value") && edit.value === undefined) throw new Error("Invalid execution settings edit");
      const p = edit.path;
      if (paths.some(other => other.every((part, i) => p[i] === part) || p.every((part, i) => other[i] === part)))
        throw new Error("Duplicate or overlapping execution settings paths");
      paths.push(p);
      if (p.length === 1 && p[0] === "agent") {
        if (edit.remove) document.delete("agent"); else document.set("agent", edit.value);
        continue;
      }
      if (p.length !== 3 || p[0] !== "tasks" || !["model", "effort", "contextWindowTokens", "contextTier", "taskType", "dependsOn", "parallel"].includes(p[2]))
        throw new Error("Unsupported execution settings path; regenerate patch using the current contract");
      const task = plan.tasks.find(task => task.id === p[1]);
      if (!task) throw new Error(`Unknown task: ${p[1]}`);
      if (task.completed || state && runner.satisfied(state, task.id)) throw new Error(`Task is already satisfied: ${task.id}`);
      seen.add(task.id);
    }
    for (const edit of edits) {
      if (edit.path[0] === "agent") continue;
      const [, id, field] = edit.path;
      const node = mappings.items.find(pair => isScalar(pair.key) && String(pair.key.value) === id)?.value;
      if (!isMap(node)) throw new Error(`Expected a task mapping: ${id}`);
      if (field === "model" && (edit.remove ? undefined : edit.value) !== beforeRaw.tasks[id].model) {
        for (const dependent of ["effort", "contextWindowTokens", "contextTier"]) {
          if (!edits.some(other => other.path[0] === "tasks" && other.path[1] === id && other.path[2] === dependent)) node.delete(dependent);
        }
      }
      if (edit.remove) node.delete(field); else node.set(field, edit.value);
    }
    if (document.get("agent") !== beforeRaw.agent) {
      for (const task of plan.tasks) {
        const node = mappings.items.find(pair => isScalar(pair.key) && String(pair.key.value) === task.id)?.value;
        if (!isMap(node)) throw new Error(`Expected a task mapping: ${task.id}`);
        for (const dependent of ["effort", "contextWindowTokens", "contextTier"]) {
          if (!edits.some(edit => edit.path[0] === "tasks" && edit.path[1] === task.id && edit.path[2] === dependent))
            node.delete(dependent);
        }
      }
    }
    const effortKey = "effort";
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
    evaluatePlanPolicy(candidate, { inherited, satisfied: task => !!state && runner.satisfied(state, task) });
    for (const task of candidate.tasks) {
      const after = assignments[task.id];
      const canResolve = inherited || after.model && after.model !== "session";
      try {
        resolved.set(task.id, canResolve || candidate.agent.startsWith("copilot") ? adapter.resolveSettings(after, inherited, config) : undefined);
      } catch (error) { throw new Error(`Incompatible execution settings for task ${task.id}: ${error instanceof Error ? error.message : String(error)}`); }
      const settings = resolved.get(task.id);
      if (settings && !task.completed && !(state && runner.satisfied(state, task.id)))
        assertSettingsPolicy({ settings, modelPolicy: candidate.modelPolicy, subject: "task", role: "implementation", taskType: after.taskType });
    }
    const changes = [...new Set([...seen, ...(agentChanged ? plan.tasks.map(task => task.id) : [])])].filter(task => agentChanged || JSON.stringify(document.toJS().tasks[task]) !== JSON.stringify(beforeRaw.tasks[task])).map(task => {
      const after = assignments[task];
      const effective = resolved.get(task);
      const effort = after.effort;
      const modelSource = after.model && after.model !== "session" ? "Task setting"
        : !effective ? "Unresolved" : !agentChanged && feature?.approval ? "Approved implementation default" : "Project default";
      const effortSource = effort === null ? "Harness default" : effort ? "Task setting"
        : !effective ? "Unresolved" : effective.effort
          ? "Approved implementation default" : "Harness default";
      const contextWindowSource = after.contextWindowTokens === null ? "Harness default" : after.contextWindowTokens !== undefined ? "Task setting"
        : !effective ? "Unresolved" : effective.contextWindowTokens !== undefined ? "Approved implementation default" : "Harness default";
      const validation = !effective && effort ? "Validate effort after the model resolves at launch or approval" : undefined;
      const contextTierSource = after.contextTier === null ? "Harness default" : after.contextTier !== undefined ? "Task setting"
        : effective?.contextTier !== undefined ? "Approved implementation default" : "Harness default";
      return { task, contextTierSource, before: plan.assignments[task], after, effective, modelSource, effortSource, contextWindowSource, validation };
    });
    const next = original.includes("\r\n") ? document.toString().replace(/\n/g, "\r\n") : document.toString();
    const diff = (agentChanged ? [`- agent: ${beforeRaw.agent ?? `inherit (${plan.agent})`}\n+ agent: ${document.get("agent") ?? `inherit (${candidate.agent})`}`] : []).concat(changes.map(({ task }) => {
      const before = beforeRaw.tasks[task], after = document.toJS().tasks[task];
      const fields = ["model", effortKey, "contextWindowTokens", "contextTier", "taskType", "dependsOn", "parallel"].map(field => [field, field === "dependsOn" ? JSON.stringify(before[field]) : before[field], field === "dependsOn" ? JSON.stringify(after[field]) : after[field]]);
      return [`Task ${task}`, ...fields.filter(([, oldValue, newValue]) => oldValue !== newValue)
        .flatMap(([field, oldValue, newValue]) => [`- ${field}: ${oldValue === null ? "Harness default" : oldValue ?? "inherit"}`, `+ ${field}: ${newValue === null ? "Harness default" : newValue ?? "inherit"}`])].join("\n");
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
