import { createHash } from "node:crypto";
import { planningSource } from "./settings-files.js";
import { resolve } from "node:path";
import { isAlias, isScalar, parseDocument, visit } from "yaml";
import type { FeatureSettings } from "./feature.js";
import type { Plan } from "./plan.js";
import { validateClaudeModelSettings } from "./harnesses/claude.js";
import type { HarnessSettings } from "./harnesses/types.js";
import { materializeProfile, type PolicyHarness } from "./model-policy.js";
import { assertSettingsPolicy } from "./model-policy-enforcement.js";
import { resolvePlanningTaskChoice } from "./planning-choice.js";
import { containedPath, unredirectedPath } from "./platform-paths.js";
import type { SettingsPatch } from "./settings-types.js";

export const executionRoles = ["implementation", "review", "repair"] as const;
type Role = typeof executionRoles[number];
type Reference = { harness: PolicyHarness; modelProfile: string };
interface Template {
  id: string;
  roles?: Partial<Record<Role, Reference>>;
  maxParallel?: number;
  maxFixRounds?: number;
  requireIndependentReview?: true;
  requiredChecks?: string[][];
}
export interface ExecutionCatalog { profiles: Template[]; sourceDigest: string }

function mapping(value: unknown, keys?: readonly string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype ||
      !Object.keys(value).length || keys && Object.keys(value).some(key => !keys.includes(key)))
    throw new Error("Expected nonempty execution profile mapping with known fields");
}
function identifier(value: unknown) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value) || Object.hasOwn(Object.prototype, value))
    throw new Error("Unsafe execution profile identifier");
}

export function readExecutionProfiles(root: string): ExecutionCatalog {
  const path = resolve(root, "openspec/execution-profiles.yaml");
  if (!unredirectedPath(path) || !containedPath(root, path)) throw new Error("Redirected execution catalog");
  const bytes = planningSource(path);
  if (!bytes) return { profiles: [], sourceDigest: "" };
  const doc = parseDocument(new TextDecoder("utf8", { fatal: true }).decode(bytes), { uniqueKeys: true });
  if (doc.errors.length || doc.warnings.length) throw doc.errors[0] ?? doc.warnings[0];
  visit(doc, {
    Node(_, node) { if (isAlias(node) || node.tag) throw new Error("Execution catalog aliases and tags are unsupported"); },
    Pair(_, pair) { if (!isScalar(pair.key) || typeof pair.key.value !== "string") throw new Error("Expected string key"); },
  });
  const data: unknown = doc.toJS();
  mapping(data, ["version", "profiles"]);
  if (data.version !== 1) throw new Error("Expected execution catalog version 1");
  mapping(data.profiles);
  const profiles = Object.entries(data.profiles).map(([id, value]) => {
    identifier(id);
    mapping(value, ["roles", "maxParallel", "maxFixRounds", "requireIndependentReview", "requiredChecks"]);
    for (const key of ["maxParallel", "maxFixRounds"]) {
      const n = value[key];
      if (n !== undefined && (typeof n !== "number" || !Number.isSafeInteger(n) || n < (key === "maxParallel" ? 1 : 0)))
        throw new Error("Invalid " + key);
    }
    if ("requireIndependentReview" in value && value.requireIndependentReview !== true) throw new Error("Cannot disable independent review");
    if ("roles" in value) {
      mapping(value.roles, executionRoles);
      for (const ref of Object.values(value.roles)) {
        mapping(ref, ["harness", "modelProfile"]);
        if (!["codex", "claude", "copilot"].some(h => h === ref.harness)) throw new Error("Unsupported profile harness");
        identifier(ref.modelProfile);
      }
    }
    const checks = value.requiredChecks;
    if (checks !== undefined && (!Array.isArray(checks) || !checks.length || checks.some(cmd => !Array.isArray(cmd) ||
        !cmd.length || cmd.some(arg => typeof arg !== "string" || !arg.trim() || /[\0\r\n]/.test(arg)))))
      throw new Error("Expected nonempty requiredChecks argument arrays");
    return { id, ...value } as Template;
  });
  return { profiles, sourceDigest: createHash("sha256").update(bytes).digest("hex") };
}

export type ExecutionProposal = ReturnType<typeof proposeExecutionProfile>;
export function proposeExecutionProfile({ catalog, id, plan, settings, managed, defaults = {} }: {
  catalog: ExecutionCatalog; id: string; plan: Plan; settings: Partial<FeatureSettings>; managed: boolean;
  defaults?: Partial<Record<Role, HarnessSettings>> & { maxFixRounds?: number };
}) {
  const template = catalog.profiles.find(p => p.id === id);
  if (!template) throw new Error("Unknown execution profile: " + id);
  const diagnostics: string[] = [];
  const roles: Partial<Pick<FeatureSettings, Role>> = {};
  const tasks: Record<string, HarnessSettings> = {};
  const sources: Record<string, string> = {};
  if (!managed && template.requireIndependentReview) diagnostics.push("Independent review requires a managed feature");
  for (const role of executionRoles) {
    const ref = template.roles?.[role];
    try {
      if (ref && !plan.modelPolicy) throw new Error("Model policy required for " + ref.modelProfile);
      const suggestion = ref && { harness: ref.harness, ...materializeProfile(plan.modelPolicy!.policy, ref.harness, ref.modelProfile) };
      const previous = defaults[role];
      const choice = settings[role] ?? suggestion ?? previous;
      if (!choice?.harness || !choice.model || choice.model === "session") throw new Error("Supply an explicit harness and model");
      // A model tuple never grants tools. Retain the adapter options from the
      // previous approval, including an explicitly empty tool allowlist.
      const options = previous?.harness === choice.harness ? previous.options : undefined;
      roles[role] = { ...choice, harness: choice.harness, ...(options ? { options } : {}) };
      if (choice.harness === "claude") validateClaudeModelSettings(choice);
      sources[role] = settings[role] ? "explicit" : ref ? ref.harness + "/" + ref.modelProfile : "existing";
      if (role === "implementation" && choice.harness !== plan.agent) throw new Error("Must match the plan implementation harness");
      assertSettingsPolicy({ settings: choice, role, subject: "role", modelPolicy: plan.modelPolicy });
      if (choice.harness === "codex" && !choice.effort) throw new Error("Resolve explicit Codex effort before approval");
    } catch (error) { diagnostics.push(role + ": " + String(error)); }
  }
  const harness = plan.agent;
  if (harness !== "codex" && harness !== "claude" && harness !== "copilot") diagnostics.push("Unsupported implementation harness");
  else for (const task of plan.tasks) {
    if (task.completed) continue;
    try {
      const assignment = plan.assignments[task.id];
      const result = resolvePlanningTaskChoice({ harness, assignment, implementation: roles.implementation,
        implementationSource: sources.implementation, config: plan.config.agents[harness], defaultModel: plan.config.agents[harness]?.defaultModel });
      if (!result.choice) throw new Error("Unresolved task model");
      if (harness === "claude") validateClaudeModelSettings(result.choice);
      tasks[task.id] = result.choice;
      sources["task/" + task.id] = result.requestedSource;
      assertSettingsPolicy({ settings: result.choice, role: "implementation", subject: "task", taskType: assignment.taskType, modelPolicy: plan.modelPolicy });
      if (harness === "codex" && !result.choice.effort) throw new Error("Resolve explicit Codex effort before approval");
    } catch (error) { diagnostics.push(task.id + ": " + String(error)); }
  }
  const maxFixRounds = settings.maxFixRounds ?? template.maxFixRounds ?? defaults.maxFixRounds ?? 2;
  if (!Number.isSafeInteger(maxFixRounds) || maxFixRounds < 0) diagnostics.push("Invalid maxFixRounds");
  const projectPatch: SettingsPatch = { changes: [] };
  if (template.maxParallel !== undefined && template.maxParallel !== plan.config.maxParallel)
    projectPatch.changes.push({ path: ["maxParallel"], value: template.maxParallel });
  const checks = [...plan.config.verifyIntegration];
  for (const cmd of template.requiredChecks ?? []) {
    if (!checks.some(c => JSON.stringify(c) === JSON.stringify(cmd))) {
      diagnostics.push("Missing required check " + JSON.stringify(cmd));
      checks.push(cmd);
    }
  }
  if (checks.length !== plan.config.verifyIntegration.length) projectPatch.changes.push({ path: ["verifyIntegration"], value: checks });
  return { id, roles, tasks, sources, maxFixRounds, projectPatch, diagnostics,
    canApply: !diagnostics.length && !projectPatch.changes.length, sourceDigest: catalog.sourceDigest };
}

export function executionDraftDigest(root: string, plan: Plan, head: string, sourceDigest: string, current: unknown, settings: unknown) {
  return createHash("sha256").update(JSON.stringify([root, plan.change, head, plan.fingerprint, plan.fileDigests,
    plan.modelPolicy?.digest, sourceDigest, current, settings])).digest("hex");
}
