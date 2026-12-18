import type { HarnessModelPolicy, ModelProfile, ModelPolicy, ModelCapabilitySnapshot, PolicyHarness } from "./model-policy-types.js";
import type { ModelCatalog } from "./model-catalog.js";
import type { SettingsField } from "./dashboard-settings.js";
import type { SettingsPatch } from "./settings-types.js";
import { evaluateModelPolicy } from "./model-policy.js";

export const planningSections = ["Rules", "Models", "Access", "Profiles & mappings", "Task & role assignments"] as const;
export type PlanningSection = typeof planningSections[number];
export const emptyPlanningHarness = (): HarnessModelPolicy => ({ access: { mode: "open", allow: [], deny: [] }, models: [], profiles: [], taskTypes: [], defaults: {}, rules: [] });
export function planningHarnessForForms(raw: any): HarnessModelPolicy {
  const empty = emptyPlanningHarness();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return empty;
  const rows = (name: string) => Array.isArray(raw[name]) ? raw[name].filter((row: unknown) => !!row && typeof row === "object" && !Array.isArray(row)) : [];
  return { ...empty, ...raw, models: rows("models"), profiles: rows("profiles"), taskTypes: rows("taskTypes"), rules: rows("rules"), defaults: raw.defaults && typeof raw.defaults === "object" && !Array.isArray(raw.defaults) ? raw.defaults : {}, access: { ...empty.access, ...raw.access, allow: Array.isArray(raw.access?.allow) ? raw.access.allow : [], deny: Array.isArray(raw.access?.deny) ? raw.access.deny : [] } };
}
export function planningPolicyFields(policy: HarnessModelPolicy, section: PlanningSection, harness: PolicyHarness = "codex"): SettingsField[] {
  const field = (label: string, path: string[], type: SettingsField["type"] = "text", choices?: string[]): SettingsField => ({ label, path, type, choices });
  if (section === "Access") return [field("Access mode", ["access", "mode"], "enum", ["open", "allowlist"]), field("Allow exact selectors (one per line; empty allows none in allowlist mode)", ["access", "allow"], "list"), field("Deny exact selectors (deny wins)", ["access", "deny"], "list")];
  if (section === "Models") return policy.models.flatMap((model, i) => [
    field(`${model.selector} · selector (rename does not rewrite references)`, ["models", String(i), "selector"], "model"),
    field(`${model.selector} · label`, ["models", String(i), "label"]),
    field(`${model.selector} · declared capacity (metadata only)`, ["models", String(i), "declaredContextWindowTokens"], "integer"),
    field(`${model.selector} · allowed runtime efforts`, ["models", String(i), "allowedEfforts"], "list"),
    field(`${model.selector} · allow harness default effort`, ["models", String(i), "allowDefaultEffort"], "boolean"),
  ]);
  if (section !== "Profiles & mappings") return [];
  return [
    ...policy.profiles.flatMap((profile, i) => [field(`${profile.id} · profile ID`, ["profiles", String(i), "id"]), field(`${profile.id} · label`, ["profiles", String(i), "label"]), field(`${profile.id} · model`, ["profiles", String(i), "model"], "model"), field(`${profile.id} · effort (blank = harness default)`, ["profiles", String(i), "effort"], "effort"), harness === "copilot" ? field(`${profile.id} · runtime context tier (blank = harness default)`, ["profiles", String(i), "contextTier"], "enum", ["", "default", "long_context"]) : field(`${profile.id} · runtime context override (blank = harness default)`, ["profiles", String(i), "contextWindowTokens"], "integer")]),
    ...policy.taskTypes.flatMap((type, i) => [field(`${type.id} · task type ID`, ["taskTypes", String(i), "id"]), field(`${type.id} · label`, ["taskTypes", String(i), "label"])]),
    ...["implementation", "review", "repair", "planning"].map(role => field(`${role} · default profile`, ["defaults", role], "enum", ["", ...policy.profiles.map(p => p.id)])),
    ...policy.rules.flatMap((rule, i) => [field(`${rule.id} · rule ID`, ["rules", String(i), "id"]), field(`${rule.id} · role`, ["rules", String(i), "role"], "enum", ["implementation", "review", "repair", "planning"]), field(`${rule.id} · task type`, ["rules", String(i), "taskType"], "enum", ["", ...policy.taskTypes.map(t => t.id)]), field(`${rule.id} · allowed profile IDs`, ["rules", String(i), "allowedProfiles"], "list"), field(`${rule.id} · recommendation`, ["rules", String(i), "recommendedProfile"], "enum", ["", ...policy.profiles.map(p => p.id)]), field(`${rule.id} · reason`, ["rules", String(i), "reason"])]),
  ];
}
export function planningProfilePatch(ids: string[], profile: ModelProfile, harness: PolicyHarness = "codex"): SettingsPatch {
  return { changes: ids.flatMap(id => (["model", "effort", "contextWindowTokens", ...(harness === "copilot" ? ["contextTier"] as const : [])] as const).map(field => ({ path: ["tasks", id, field], value: profile[field] ?? null }))) };
}
export function planningChoiceAllowed(policy: ModelPolicy | null | undefined, harness: PolicyHarness, model: string): boolean {
  // Access must be checked independently of default effort/profile requirements.
  const access = policy?.harnesses[harness]?.access;
  return !(harness === "copilot" && ["auto", "fusion"].includes(model)) && !access?.deny.includes(model) && (access?.mode !== "allowlist" || access.allow.includes(model));
}
export function planningCapabilitySnapshot(evidence: { catalog: ModelCatalog; capabilities: { contextWindow?: { status?: string }; contextTier?: { status?: string } } } | undefined): ModelCapabilitySnapshot | undefined {
  if (!evidence) return undefined;
  const status = evidence.capabilities?.contextWindow?.status;
  return {
    status: evidence.catalog.status === "unavailable" && !["supported", "unsupported"].includes(status ?? "") && !["supported", "conditional", "unsupported"].includes(evidence.capabilities?.contextTier?.status ?? "") ? "unavailable" : "available",
    fresh: true,
    exhaustive: evidence.catalog.status === "available" && evidence.catalog.exhaustive === true,
    models: evidence.catalog.entries.filter(entry => entry.provenance.includes("discovered")).map(entry => ({ selector: entry.selector, allowedEfforts: entry.effortSupport === "unsupported" ? [] : entry.efforts, maxContextWindowTokens: entry.discoveredContextWindowTokens, ...(entry.contextTiers !== undefined ? { contextTiers: entry.contextTiers } : {}) })),
    ...(["supported", "conditional"].includes(evidence.capabilities?.contextTier?.status ?? "") ? { contextTierOverrideSupported: true } : evidence.capabilities?.contextTier?.status === "unsupported" ? { contextTierOverrideSupported: false } : {}),
    ...(status === "supported" ? { contextOverrideSupported: true } : status === "unsupported" ? { contextOverrideSupported: false } : {}),
  };
}
export function planningExplain(policy: ModelPolicy | undefined, harness: PolicyHarness, role: "implementation" | "review" | "repair", choice: { model: string; effort?: string; contextWindowTokens?: number; contextTier?: "default" | "long_context" } | undefined, taskType?: string, subject: "task" | "role" = role === "implementation" ? "task" : "role", capabilities?: ModelCapabilitySnapshot) {
  return evaluateModelPolicy({ policy, harness, role, subject, taskType, choice, capabilities });
}
export function planningDecisionKey(selection: unknown, harness: string, digest: string, source: unknown, subject: string): string {
  return JSON.stringify([selection, harness, digest, source, subject]);
}

/** Only persisted selector inputs seed catalog rows; observation timestamps do not. */
export function planningCatalogInputs(input: { harness?: string; defaults?: Record<string, string | undefined>; tasks?: { task: { id: string }; assignment: { model?: string } }[]; roleScopes?: { source: Record<string, string>; settings?: Record<string, { harness?: string; model: string }> }[] } | undefined): string {
  if (!input) return "unobserved";
  const scopes = (input.roleScopes ?? []).map(scope => [
    Object.entries(scope.source).filter(([key]) => !["approvedAt", "fetchedAt", "observedAt"].includes(key)).sort(([a], [b]) => a.localeCompare(b)),
    ["implementation", "review", "repair"].map(role => [role, scope.settings?.[role]?.harness ?? input.harness ?? null, scope.settings?.[role]?.model ?? null]),
  ]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return JSON.stringify([input.harness ?? null, ["codex", "claude", "copilot"].map(agent => [agent, input.defaults?.[agent] ?? null]),
    (input.tasks ?? []).map(row => [row.task.id, row.assignment.model ?? null]).sort(([a], [b]) => String(a).localeCompare(String(b))), scopes]);
}

type TemplatePreview = ReturnType<typeof import("./execution-profile-cli.js").previewExecutionProfile>;

export function executionTemplateView(result: TemplatePreview, roles: object = {}, assignments: Record<string, unknown> = {}) {
  const previous = (values: object, id: string) => JSON.stringify((values as Record<string, unknown>)[id] ?? "unset");
  const canApprove = result.canApply && !!result.settings;
  const next = result.projectPatch.changes.length ? "Review project-wide runner.yaml patch"
    : result.manifestPatch?.changes.length ? "Review manifest patch" : canApprove ? "Review local approval" : undefined;
  return {
    selectedExecutionProfile: result.id, canApprove, next,
    lines: [
      `Execution template ${result.id} · ${result.sourceDigest}`,
      `Project scope · ${result.projectImpact.join(", ")}`,
      ...result.diagnostics,
      ...Object.entries(result.roles).map(([role, value]) => `${role} (${result.sources[role]}) ${previous(roles, role)} → ${JSON.stringify(value)}`),
      ...Object.entries(result.tasks).map(([id, value]) => `Task ${id} (${result.sources["task/" + id]}) ${previous(assignments, id)} → ${JSON.stringify(value)}`),
      `Fix rounds · ${result.maxFixRounds}`,
      ...[...result.projectPatch.changes, ...result.manifestPatch?.changes ?? []].map(edit => JSON.stringify(edit)),
      next ? `Enter · ${next} separately` : "Close and resolve conflicts or choose another template.",
    ],
  };
}
