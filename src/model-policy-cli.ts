import { parseArgs } from "node:util";
import { createHash } from "node:crypto";
import { parse } from "yaml";
import { openSync, closeSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { repository } from "./system.js";
import { storeProjectRoot } from "./store-setup.js";
import { readModelPolicySettings, editModelPolicySettings } from "./model-policy-settings.js";
import { createPlanningSupplement, editPlanningRulesPointer, readPlanningSupplement, editPlanningSupplement } from "./planning-rules-settings.js";
import { evaluateModelPolicy } from "./model-policy.js";
import { loadPlan, configFrom } from "./plan.js";
import { getHarness, planningRules } from "./harnesses/registry.js";
import { planningSource } from "./settings-files.js";
import { modelCatalog } from "./model-catalog.js";
import { readFeature } from "./feature-state.js";
import { readCanonicalStoreSettingsManifests } from "./store-settings.js";
import { samePath } from "./platform-paths.js";
import type { HarnessSettings } from "./harnesses/types.js";
import { resolveBoundExecutionContext } from "./execution-context.js";
import { readComponentBinding } from "./component-state.js";
import { loadSourcePlan } from "./planning-source.js";
import type { PlanningProjectSelection, SettingsPatch } from "./settings-types.js";
import type { ModelPolicy, ModelPolicyRole } from "./model-policy-types.js";
import { resolvePlanningTaskChoice } from "./planning-choice.js";

/** Bounded JSON transport shared by the local planning editors. */
export function readPlanningInput(path: string, cwd: string): unknown {
  const fd = path === "-" ? 0 : openSync(resolve(cwd, path), "r"), bytes = Buffer.alloc(1024 * 1024 + 1);
  let length = 0;
  try { while (length < bytes.length) { const count = readSync(fd, bytes, length, bytes.length - length, null); if (!count) break; length += count; } }
  finally { if (path !== "-") closeSync(fd); }
  if (length === bytes.length) throw new Error("Planning input exceeds 1 MiB");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
}
const options = {
  store: { type: "string" }, component: { type: "string" }, feature: { type: "string" }, assignment: { type: "string" },
  change: { type: "string" }, agent: { type: "string" }, file: { type: "string" }, "dry-run": { type: "boolean" },
  confirm: { type: "string" }, check: { type: "boolean" }, json: { type: "boolean" },
} as const;
function selection(values: Record<string, any>, cwd: string): PlanningProjectSelection {
  if (values.component && !values.store || values.feature && (!values.store || !values.component) || values.assignment && !values.feature)
    throw new Error("Store identifiers require --store; pinned inspection requires --feature and --component");
  return values.store ? { kind: "store", storeRoot: resolve(cwd, values.store), ...(values.component ? { componentId: values.component } : {}) }
    : { kind: "local", root: repository(cwd).root };
}
function project(selected: PlanningProjectSelection) {
  return selected.kind === "local" ? selected.root : storeProjectRoot(selected.storeRoot, selected.componentId);
}
function inspection(values: Record<string, any>, cwd: string, change?: string) {
  if (values.component && !values.store || values.feature && (!values.store || !values.component) || values.assignment && !values.feature)
    throw new Error("Store identifiers require --store; pinned inspection requires --feature and --component");
  if (!values.store && !change) {
    try { repository(cwd); } catch {
      return { selection: { kind: "local" as const, root: resolve(cwd) }, scope: "current" as const, plan: undefined,
        policy: undefined, modelPolicy: null, assignment: undefined, document: null };
    }
  }
  const selected = selection(values, cwd);
  if (values.feature && !change) throw new Error("Pinned inspection requires a change");
  const execution = values.feature ? resolveBoundExecutionContext({ implementationRoot: cwd, storeRoot: values.store,
    featureId: values.feature, componentId: values.component, change: change!, assignmentId: values.assignment }) : undefined;
  const binding = execution && change ? readComponentBinding({ stateDir: execution.runtimeDir, change }) : undefined;
  if (binding && binding.phase !== "retired") {
    const assignment = binding.assignment;
    if (assignment.version !== 2) throw new Error("Unsupported imported assignment; regenerate and reapprove");
    const plan = loadSourcePlan(assignment.planningSource);
    return { selection: selected, scope: "pinned" as const, plan, policy: assignment.modelPolicy?.policy,
      modelPolicy: assignment.modelPolicy, assignment, document: null };
  }
  if (execution) throw new Error("Pinned assignment unavailable; obtain a fresh coordinator assignment");
  const document = readModelPolicySettings(selected);
  return { selection: selected, scope: "current" as const, plan: change && !document.errors.length ? loadPlan(project(selected), change) : undefined,
    policy: (document.effective ?? undefined) as ModelPolicy | undefined, modelPolicy: null, assignment: undefined, document };
}
function savedRoleScopes(context: ReturnType<typeof inspection>) {
  const plan = context.plan;
  const scopes: { source: Record<string, string>; settings?: { implementation: HarnessSettings; review: HarnessSettings; repair: HarnessSettings } }[] = [];
  if (!plan) return scopes;
  if (context.assignment) scopes.push({ source: { kind: "assignment-snapshot", featureId: context.assignment.featureId,
    componentId: context.assignment.componentId, assignmentId: context.assignment.id }, settings: context.assignment.settings });
  else if (context.selection.kind === "local") {
    const feature = readFeature(repository(context.selection.root).stateDir, plan.change);
    if (feature?.approval && samePath(feature.planningRoot, context.selection.root)) scopes.push({ source: { kind: "feature-approval",
      change: plan.change, planningRoot: feature.planningRoot, approvedAt: feature.approval.at }, settings: feature.approval });
  } else {
    for (const manifest of readCanonicalStoreSettingsManifests(context.selection.storeRoot)) {
      if (manifest.version !== 2 || !context.selection.componentId) continue;
      for (const [componentId, component] of Object.entries(manifest.components)) {
        if (component.change !== plan.change || component.planning.openspecRoot !== `components/${context.selection.componentId}/openspec`) continue;
        scopes.push({ source: { kind: "coordination-manifest", featureId: manifest.featureId, componentId,
          coordinationBranch: manifest.coordinationBranch, path: `runner/features/${manifest.featureId}/manifest.yaml` }, settings: component.settings });
      }
    }
  }
  return scopes;
}
function decisions(context: ReturnType<typeof inspection>) {
  const plan = context.plan;
  if (!plan) throw new Error("Specify a change for policy evaluation");
  if (plan.agent !== "codex" && plan.agent !== "claude" && plan.agent !== "copilot") throw new Error("Model policy supports codex, claude and copilot only");
  const harness = plan.agent;
  const evaluate = (role: ModelPolicyRole, subject: "task" | "role" | "planning", choice?: HarnessSettings, taskType?: string) =>
    evaluateModelPolicy({ harness: choice?.harness === "claude" || choice?.harness === "codex" || choice?.harness === "copilot" ? choice.harness : harness, role, subject, choice: choice && choice.model !== "session" ? { model: choice.model,
      ...(choice.effort !== undefined ? { effort: choice.effort } : {}),
      ...(choice.contextTier !== undefined ? { contextTier: choice.contextTier } : {}),
      ...(choice.contextWindowTokens !== undefined ? { contextWindowTokens: choice.contextWindowTokens } : {}) } : undefined,
    taskType, policy: context.policy });
  const scopes = savedRoleScopes(context);
  if (!scopes.length) scopes.push({ source: { kind: "unconfigured" } });
  const tasks = scopes.flatMap(scope => plan.tasks.map(task => {
    const assignment = plan.assignments[task.id];
    const pinned = context.assignment?.settings.tasks[task.id];
    const configured = plan.config.agents[harness];
    const saved = scope.settings?.implementation;
    const resolved = context.assignment ? undefined : resolvePlanningTaskChoice({ harness, assignment, implementation: saved, implementationSource: scope.source.kind, defaultModel: configured?.defaultModel });
    const choice = context.assignment ? pinned : resolved?.choice;
    const satisfied = task.completed || !!context.assignment?.satisfiedTasks.some(done => done.task === task.id);
    const requestedSource = context.assignment ? "assignment-snapshot" : resolved!.requestedSource;
    const decision = evaluate("implementation", "task", choice, assignment.taskType);
    if (resolved) decision.fieldSources = resolved.fieldSources;
    else if (choice) decision.fieldSources = {
      contextTier: choice.contextTier === undefined ? "harness-default" : "assignment-snapshot",
      model: requestedSource,
      effort: choice.effort === undefined ? "harness-default" : context.assignment ? "assignment-snapshot" : assignment.effort != null ? "task-setting" : saved && saved.model !== "session" ? scope.source.kind : "project-default",
      contextWindowTokens: choice.contextWindowTokens === undefined ? "harness-default" : context.assignment ? "assignment-snapshot" : assignment.contextWindowTokens != null ? "task-setting" : saved && saved.model !== "session" ? scope.source.kind : "project-default",
    };
    return { task: task.id, taskType: assignment.taskType, satisfied, source: scope.source,
      requestedSource, ...decision };
  }));
  const roles = scopes.flatMap(scope => (["implementation", "review", "repair"] as const).map(role => {
    const decision = evaluate(role, "role", scope.settings?.[role]);
    for (const field of ["model", "effort", "contextWindowTokens", "contextTier"] as const)
      if (decision.fieldSources[field] === "explicit-choice") decision.fieldSources[field] = scope.source.kind;
    return { role, source: scope.source, ...decision };
  }));
  const planning = evaluate("planning", "planning");
  const diagnostics = [...tasks.filter(task => !task.satisfied).flatMap(task => task.diagnostics.map(d => ({ task: task.task, source: task.source, ...d }))),
    ...roles.flatMap(role => role.diagnostics.map(d => ({ role: role.role, source: role.source, ...d }))), ...planning.diagnostics];
  return { harness, tasks, roles, planning, diagnostics, valid: !diagnostics.some(d => d.severity !== "warning") };
}

/** Minimal read-only dashboard data; exclude provider options, setup and environment. */
export function readPlanningAssignmentContext(selected: PlanningProjectSelection, change?: string) {
  const context = inspection(selected.kind === "store" ? { store: selected.storeRoot, component: selected.componentId } : {}, selected.kind === "local" ? selected.root : selected.storeRoot, change);
  const plan = context.plan;
  if (change && !plan) throw new Error(context.document?.errors.join("; ") || "Choose a current change for assignment inspection");
  const bytes = !plan ? planningSource(resolve(project(selected), "openspec/runner.yaml")) : undefined;
  const config = plan?.config ?? (bytes ? configFrom(parse(bytes.toString("utf8"))) : undefined);
  const tuple = (settings: HarnessSettings) => ({ harness: settings.harness, model: settings.model,
    ...(settings.contextTier !== undefined ? { contextTier: settings.contextTier } : {}),
    ...(settings.effort !== undefined ? { effort: settings.effort } : {}), ...(settings.contextWindowTokens !== undefined ? { contextWindowTokens: settings.contextWindowTokens } : {}) });
  return { harness: plan?.agent ?? config?.defaultAgent, tasks: plan?.tasks.map(task => ({ task, assignment: plan.assignments[task.id] })) ?? [],
    defaults: Object.fromEntries(["codex", "claude", "copilot"].map(harness => [harness, config?.agents[harness]?.defaultModel])),
    roleScopes: savedRoleScopes(context).map(scope => ({ source: scope.source, settings: scope.settings && {
      implementation: tuple(scope.settings.implementation), review: tuple(scope.settings.review), repair: tuple(scope.settings.repair),
    } })) };
}
export async function modelPolicyCommand(args: string[], cwd: string): Promise<unknown> {
  const { values, positionals } = parseArgs({ args, options, allowPositionals: true });
  if (positionals.length || values.agent || values.file && (values.change || values.check || !values["dry-run"] === !values.confirm) ||
      !values.file && (values["dry-run"] || values.confirm) || values.check && !values.change)
    throw new Error("Use model-policy [scope] [--file PATCH (--dry-run | --confirm TOKEN) | --change CHANGE --check] --json");
  // Editing must permit semantic repairs without loading a rejected change plan.
  const context = inspection(values, cwd, values.file ? undefined : values.change);
  if (values.file) {
    if (context.scope === "pinned" || values.feature) throw new Error("Imported planning is inspect-only; edit the canonical coordinator project");
    return editModelPolicySettings({ selection: context.selection, patch: readPlanningInput(values.file, cwd) as SettingsPatch, confirm: values.confirm });
  }
  const errors = context.document?.errors ?? [];
  const result = { scope: context.scope, selection: context.selection, policy: context.policy ?? null,
    modelPolicy: context.modelPolicy, document: context.document,
    ...(values.check && !errors.length ? decisions(context) : {}),
    ...(errors.length ? { valid: false, diagnostics: errors.map(message => ({ code: "invalid-policy", message })) } : {}) };
  return result;
}
export async function recommendModelsCommand(args: string[], cwd: string): Promise<unknown> {
  const { values, positionals } = parseArgs({ args, options, allowPositionals: true });
  if (positionals.length !== 1 || values.change || values.file || values.confirm || values["dry-run"] || values.check || values.agent)
    throw new Error("Use recommend-models CHANGE [scope] --json");
  const context = inspection(values, cwd, positionals[0]);
  if (context.document?.errors.length) return { scope: context.scope, selection: context.selection, policy: null, valid: false,
    tasks: [], roles: [], planning: null, diagnostics: context.document.errors.map(message => ({ code: "invalid-policy", message })) };
  return { scope: context.scope, selection: context.selection, policy: context.policy ?? null, ...decisions(context) };
}

/** Each operation publishes at most one file; creation never activates a pointer. */
export async function planningSupplementCommand(args: string[], cwd: string): Promise<unknown> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { ...options,
    create: { type: "boolean" }, pointer: { type: "string" }, "remove-pointer": { type: "boolean" } } });
  const pointer = values.pointer !== undefined || values["remove-pointer"];
  const mutation = !!values.file || pointer;
  if (positionals.length || !["codex", "claude", "copilot"].includes(values.agent ?? "") || values.change || values.check || values.feature || values.assignment ||
      values.pointer !== undefined && values["remove-pointer"] || values.create && !values.file || pointer && values.file ||
      (mutation ? !!values["dry-run"] === !!values.confirm : !!values["dry-run"] || values.confirm !== undefined))
    throw new Error("Use planning-supplement --agent codex|claude|copilot [scope] [--file PATCH [--create] | --pointer PATH | --remove-pointer] (--dry-run | --confirm TOKEN) --json");
  const base = { selection: selection(values, cwd), harness: values.agent!, confirm: values.confirm };
  if (pointer) return editPlanningRulesPointer({ ...base, path: values["remove-pointer"] ? null : values.pointer! });
  if (!values.file) return readPlanningSupplement(base);
  const input = readPlanningInput(values.file, cwd);
  if (values.create) {
    if (!input || typeof input !== "object" || Object.keys(input).length !== 1 || typeof (input as any).content !== "string") throw new Error("Create requires {content:string}");
    return createPlanningSupplement({ ...base, content: (input as { content: string }).content });
  }
  return editPlanningSupplement({ ...base, patch: input as SettingsPatch });
}

/** The policy/context envelope is shared by guidance and catalog inspection. */
export async function planningContextCommand(kind: "catalog" | "guidance", args: string[], cwd: string) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { ...options, catalog: { type: "boolean" } } });
  if (positionals.length || values.file || values.check || values.confirm || values["dry-run"] || kind === "guidance" && (!values.agent || values.catalog))
    throw new Error("Use models --catalog | planning-rules --agent ID [scope] [--change CHANGE] --json");
  const context = inspection(values, cwd, values.change);
  const root = project(context.selection);
  const bytes = context.scope === "current" ? planningSource(resolve(root, "openspec/runner.yaml")) : null;
  const config = context.plan?.config ?? (bytes ? configFrom(parse(bytes.toString("utf8"))) : undefined);
  const harness = values.agent ?? context.plan?.agent ?? config?.defaultAgent ?? "codex";
  if (!["codex", "claude", "copilot"].includes(harness)) throw new Error("Unknown harness or planning policy excludes this harness");
  const adapter = getHarness(harness), policy = context.policy ?? null;
  const diagnostics = (context.document?.errors ?? []).map(message => ({ code: "invalid-policy", message }));
  const common = { harness, scope: context.scope, selection: context.selection, policy, diagnostics };
  if (kind === "catalog") {
    const configured = config?.agents[harness]?.defaultModel;
    const savedRoles = savedRoleScopes(context).flatMap(scope => scope.settings ? [scope.settings.implementation, scope.settings.review, scope.settings.repair] : []);
    const savedSelectors = context.assignment ? [...Object.values(context.assignment.settings.tasks), context.assignment.settings.implementation,
      context.assignment.settings.review, context.assignment.settings.repair].filter(settings => (settings.harness ?? context.plan?.agent) === harness && settings.model !== "session").map(settings => settings.model)
      : [...(context.plan?.agent === harness ? Object.values(context.plan.assignments).flatMap(row => row.model && row.model !== "session" ? [row.model] : []) : []),
        ...savedRoles.filter(row => (row.harness ?? context.plan?.agent) === harness && row.model !== "session").map(row => row.model)];
    const harnessPolicy = harness === "codex" || harness === "claude" || harness === "copilot" ? policy?.harnesses[harness] : undefined;
    const models = harnessPolicy ? [...harnessPolicy.models,
      ...[...new Set([...harnessPolicy.access.allow, ...harnessPolicy.access.deny, ...harnessPolicy.profiles.map(profile => profile.model)])]
        .filter(selector => !harnessPolicy.models.some(model => model.selector === selector)).map(selector => ({ selector, allowDefaultEffort: true }))] : undefined;
    const discoveryRoot = context.scope === "pinned" ? cwd : root;
    const capabilities = harness === "codex" || harness === "claude" || harness === "copilot" ? await adapter.capabilities(discoveryRoot) : undefined;
    return { ...common, capabilities: { supported: capabilities?.supported, reasons: capabilities?.reasons ?? [],
      contextTier: capabilities?.contextTier,
      coverage: harness === "copilot" ? "Runner-requested parent settings only. Internal routing/subagents and effective application are outside coverage; observations unavailable. Explicit selection is plan-dependent: Free may offer only Fusion and override --model. Catalog metadata does not certify account eligibility. Fusion routing/profile controls are outside scope." : undefined,
      contextWindow: capabilities?.contextWindow ?? { status: "unknown", reason: "Context override capability has not been verified" },
      effort: capabilities?.features.effort ?? false, supportedEfforts: capabilities?.supportedEfforts },
      catalog: await modelCatalog(harness, discoveryRoot, configured, false, { models, savedSelectors }) };
  }
  if (context.scope !== "pinned") {
    if ((harness === "codex" || harness === "claude" || harness === "copilot") && config?.agents[harness]?.planningRules) {
      const supplement = readPlanningSupplement({ selection: context.selection, harness });
      if (supplement.errors.length || typeof supplement.effective !== "string") throw new Error(supplement.errors.join("; ") || "Configured planning supplement is missing");
      const content = supplement.effective;
      return { ...common, guidance: { harness, bundledScope: "current", documents: [...planningRules(harness).documents,
        { source: config.agents[harness]!.planningRules!, content, version: content.match(/^revision:\s*(.+)$/m)?.[1]?.trim() ?? "unknown",
          hash: createHash("sha256").update(content).digest("hex") }] } };
    }
    return { ...common, guidance: { ...planningRules(harness, root, config?.agents[harness]), bundledScope: "current" } };
  }
  // Only project supplements are pinned; package guidance is explicitly current.
  const bundled = planningRules(harness);
  const path = config?.agents[harness]?.planningRules;
  const source = context.assignment!.planningSource;
  const prefix = source.openspecRoot.slice(0, -"openspec".length);
  const file = path ? source.files.find(file => file.path === `${prefix}${path}`) : undefined;
  if (path && !file) throw new Error("Pinned planning supplement is missing; regenerate and reapprove");
  const documents = bundled.documents.map(document => ({ ...document, scope: "current" }));
  if (file) documents.push({ source: path!, version: file.content.match(/^revision:\s*(.+)$/m)?.[1]?.trim() ?? "unknown",
    content: file.content, hash: createHash("sha256").update(file.content).digest("hex"), scope: "pinned" });
  return { ...common, guidance: { harness, documents, bundledScope: "current" } };
}
