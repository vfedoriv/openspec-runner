import { createHash } from "node:crypto";
import { parseDocument, visit } from "yaml";
import type { PolicyHarness, HarnessModelPolicy, ModelPolicy, ModelPolicySnapshot, ModelPolicyRole, ModelPolicyRule, ModelChoice, PolicyFieldSources, PolicyEvaluationInput, PolicyDecision, PolicyDiagnostic, PolicyVerification } from "./model-policy-types.js";
export type * from "./model-policy-types.js";
const roles = ["implementation", "review", "repair", "planning"];
function object(value: unknown, keys: string[], at: string): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) throw new Error(`${at} requires a mapping`);
  for (const key of Object.keys(value)) if (!keys.includes(key) || ["__proto__", "constructor", "prototype"].includes(key)) throw new Error(`Unknown or unsafe ${at} field: ${key}`);
  return value;
}
function text(value: unknown, at: string): string {
  if (typeof value !== "string" || !value.trim() || /[\x00-\x1f\x7f]/.test(value)) throw new Error(`${at} requires nonempty plain text`);
  return value;
}
function id(value: unknown, at: string): string { const result = text(value, at); if (!/^[a-z][a-z0-9-]*$/.test(result)) throw new Error(`${at} requires a portable lowercase ID`); return result; }
function list(value: unknown, at: string): any[] { if (!Array.isArray(value)) throw new Error(`${at} requires an array`); return value; }
function strings(value: unknown, at: string): string[] {
  const result = list(value, at).map(v => text(v, at));
  if (new Set(result).size !== result.length) throw new Error(`Duplicate ${at}`);
  return result;
}
function integer(value: unknown, at: string): number { if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) throw new Error(`${at} requires a positive safe integer`); return value; }
function unique<T>(rows: T[], key: (v:T) => string, at: string): T[] { if (new Set(rows.map(key)).size !== rows.length) throw new Error(`Duplicate ${at}`); return rows; }
function optionalText(row: Record<string, any>, key: string) { return row[key] === undefined ? {} : { [key]: text(row[key], key) }; }
function optionalInteger(row: Record<string, any>, key: string) { return row[key] === undefined ? {} : { [key]: integer(row[key], key) }; }
const copilotEfforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
const contextTiers = ["default", "long_context"];
function harness(value: unknown, name: PolicyHarness): HarnessModelPolicy {
  const row = object(value, ["access", "models", "profiles", "taskTypes", "defaults", "rules"], "harness policy");
  const access = object((row.access === undefined ? {} : row.access), ["mode", "allow", "deny"], "access");
  const mode = access.mode === undefined ? "open" : access.mode;
  if (mode !== "open" && mode !== "allowlist") throw new Error("Invalid access mode");
  const allow = strings(access.allow === undefined ? [] : access.allow, "access.allow"), deny = strings(access.deny === undefined ? [] : access.deny, "access.deny");
  if (mode === "open" && allow.length) throw new Error("Open access cannot specify allow entries");
  const models = unique(list((row.models === undefined ? [] : row.models), "models").map(value => {
    const m = object(value, ["selector", "label", "declaredContextWindowTokens", "allowedEfforts", "allowDefaultEffort"], "model");
    if (m.allowDefaultEffort !== undefined && typeof m.allowDefaultEffort !== "boolean") throw new Error("allowDefaultEffort requires boolean");
    return { selector: text(m.selector, "selector"), ...optionalText(m, "label"), ...optionalInteger(m, "declaredContextWindowTokens"), ...(m.allowedEfforts === undefined ? {} : { allowedEfforts: strings(m.allowedEfforts, "allowedEfforts") }), allowDefaultEffort: m.allowDefaultEffort ?? true };
  }), m => m.selector, "model selector");
  const profiles = unique(list((row.profiles === undefined ? [] : row.profiles), "profiles").map(value => {
    const p = object(value, ["id", "label", "model", "effort", "contextWindowTokens", "contextTier"], "profile");
    if (p.contextTier !== undefined && (name !== "copilot" || !contextTiers.includes(p.contextTier))) throw new Error("Invalid profile contextTier");
    if (name === "copilot" && (p.contextWindowTokens !== undefined || ["auto", "fusion", "session"].includes(p.model) || p.effort !== undefined && !copilotEfforts.includes(p.effort))) throw new Error("Invalid Copilot profile tuple");
    return { ...optionalText(p, "contextTier"), id: id(p.id, "profile ID"), model: text(p.model, "profile model"), ...optionalText(p, "label"), ...optionalText(p, "effort"), ...optionalInteger(p, "contextWindowTokens") };
  }), p => p.id, "profile ID") as HarnessModelPolicy["profiles"];
  const taskTypes = unique(list((row.taskTypes === undefined ? [] : row.taskTypes), "taskTypes").map(value => { const t = object(value, ["id", "label"], "task type"); return { id: id(t.id, "task type ID"), ...optionalText(t, "label") }; }), t => t.id, "task type ID");
  const reference = (value: unknown) => { const name = text(value, "profile reference"); if (!profiles.some(p => p.id === name)) throw new Error(`Unknown profile reference: ${name}`); return name; };
  const defaults: Partial<Record<ModelPolicyRole, string>> = {};
  for (const [role, name] of Object.entries(object((row.defaults === undefined ? {} : row.defaults), roles, "defaults"))) defaults[role as ModelPolicyRole] = reference(name);
  const rules: ModelPolicyRule[] = unique(list((row.rules === undefined ? [] : row.rules), "rules").map(value => {
    const r = object(value, ["id", "role", "taskType", "allowedProfiles", "recommendedProfile", "reason"], "rule");
    if (!roles.includes(r.role)) throw new Error("Invalid rule role");
    if (r.taskType !== undefined && (r.role !== "implementation" || !taskTypes.some(t => t.id === r.taskType))) throw new Error("Unknown or invalid rule taskType");
    const allowedProfiles = strings(r.allowedProfiles, "allowedProfiles").map(reference);
    if (r.recommendedProfile !== undefined && !allowedProfiles.includes(reference(r.recommendedProfile))) throw new Error("Recommendation must belong to allowedProfiles");
    return { id: id(r.id, "rule ID"), role: r.role as ModelPolicyRole, ...optionalText(r, "taskType"), allowedProfiles, ...optionalText(r, "recommendedProfile"), ...optionalText(r, "reason") };
  }), r => r.id, "rule ID");
  unique(rules, r => `${r.role}:${r.taskType ?? ""}`, "rule role/taskType key");
  return { access: { mode, allow, deny }, models, profiles, taskTypes, defaults, rules };
}
export function validateModelPolicy(value: unknown): ModelPolicy {
  const row = object(value, ["version", "harnesses"], "model policy");
  if (row.version !== 1) throw new Error("Model policy requires version 1; regenerate unsupported policy");
  const harnesses: ModelPolicy["harnesses"] = {};
  for (const [name, policy] of Object.entries(object((row.harnesses === undefined ? {} : row.harnesses), ["codex", "claude", "copilot"], "harnesses"))) harnesses[name as PolicyHarness] = harness(policy, name as PolicyHarness);
  return { version: 1, harnesses };
}
export function parseModelPolicy(text: string): ModelPolicy {
  if (Buffer.byteLength(text, "utf8") > 1024 * 1024) throw new Error("Model policy exceeds 1 MiB");
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length) throw document.errors[0];
  visit(document, { Alias() { throw new Error("Model policy aliases are unsupported"); } });
  return validateModelPolicy(document.toJS());
}
function canonical(value: any): any { if (Array.isArray(value)) return value.map(canonical); if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])); return value; }
export function modelPolicyDigest(policy: ModelPolicy): string { return createHash("sha256").update(JSON.stringify(canonical(validateModelPolicy(policy)))).digest("hex"); }
export function createModelPolicySnapshot(policy: ModelPolicy): ModelPolicySnapshot { const normalized = validateModelPolicy(policy); return { version: 1, policy: normalized, digest: modelPolicyDigest(normalized) }; }
export function decodeModelPolicySnapshot(value: unknown): ModelPolicySnapshot {
  const row = object(value, ["version", "policy", "digest"], "model policy snapshot");
  if (row.version !== 1) throw new Error("Unsupported model policy snapshot; regenerate and reapprove");
  const snapshot = createModelPolicySnapshot(row.policy);
  if (row.digest !== snapshot.digest) throw new Error("Invalid model policy snapshot digest; regenerate and reapprove");
  return snapshot;
}

/** Materializes a complete tuple, never inheriting omitted profile fields. */
export function materializeProfile(policy: ModelPolicy, harness: PolicyHarness, profileId: string): ModelChoice {
  const profile = policy.harnesses[harness]?.profiles.find(p => p.id === profileId);
  if (!profile) throw new Error(`Unknown profile: ${harness}/${profileId}`);
  return { ...(profile.contextTier === undefined ? {} : { contextTier: profile.contextTier }), model: profile.model, ...(profile.effort === undefined ? {} : { effort: profile.effort }), ...(profile.contextWindowTokens === undefined ? {} : { contextWindowTokens: profile.contextWindowTokens }) };
}
function choiceSources(choice: ModelChoice | undefined, source: string): PolicyFieldSources {
  return { contextTier: choice?.contextTier === undefined ? "harness-default" : source, model: choice ? source : "unresolved", effort: choice?.effort === undefined ? "harness-default" : source, contextWindowTokens: choice?.contextWindowTokens === undefined ? "harness-default" : source };
}
function sameChoice(a: ModelChoice, b: ModelChoice): boolean {
  return a.model === b.model && a.effort === b.effort && a.contextWindowTokens === b.contextWindowTokens && a.contextTier === b.contextTier;
}
/** Pure policy evaluation. Discovery is supplied by adapters; no discovery or mutation occurs here. */
export function evaluateModelPolicy(input: PolicyEvaluationInput): PolicyDecision {
  const diagnostics: PolicyDiagnostic[] = [];
  const result: PolicyDecision = {
    allowed: true, readyForLaunch: false, resolution: input.choice ? "resolved" : "unresolved",
    ...(input.choice ? { requested: { ...input.choice }, effective: { ...input.choice } } : {}),
    fieldSources: choiceSources(input.choice, "explicit-choice"), matchingRuleIds: [], admissibleProfiles: [],
    verification: "unverified", diagnostics, controlsCurrentSession: false,
  };
  let normalized: ModelPolicy | undefined;
  try { normalized = input.policy === undefined ? undefined : validateModelPolicy(input.policy); }
  catch (error) {
    diagnostics.push({ code: "invalid-policy", message: error instanceof Error ? error.message : String(error) });
    result.allowed = false;
    return result;
  }
  const policy = normalized?.harnesses[input.harness];
  const roleRules = policy?.rules.filter(r => r.role === input.role) ?? [];
  const typed = input.subject === "task" && input.role === "implementation";
  if (typed && roleRules.some(r => r.taskType !== undefined) && !input.taskType) diagnostics.push({ code: "missing-task-type", message: "Choose an explicit task type before approval or launch." });
  if (typed && input.taskType && policy && !policy.taskTypes.some(t => t.id === input.taskType)) diagnostics.push({ code: "unknown-task-type", message: `Unknown task type: ${input.taskType}` });
  const rules = roleRules.filter(r => r.taskType === undefined || (typed && r.taskType === input.taskType));
  result.matchingRuleIds = rules.map(r => r.id);
  const eligible = (id: string) => rules.every(r => r.allowedProfiles.includes(id));
  const snapshot = input.capabilities;
  const usable = snapshot?.status === "available" && snapshot.fresh !== false;
  const check = (choice: ModelChoice): { diagnostics: PolicyDiagnostic[]; verification: PolicyVerification } => {
    const issues: PolicyDiagnostic[] = [];
    const issue = (code: PolicyDiagnostic["code"], message: string, field: keyof ModelChoice) => issues.push({ code, message, field });
    if (typeof choice.model !== "string" || !choice.model.trim() || (choice.effort !== undefined && (typeof choice.effort !== "string" || !choice.effort.trim())) || (choice.contextWindowTokens !== undefined && (!Number.isSafeInteger(choice.contextWindowTokens) || choice.contextWindowTokens <= 0))) issue("invalid-choice", "Model, effort and context must form a valid complete tuple.", "model");
    if (!["codex", "claude", "copilot"].includes(input.harness)) issue("invalid-choice", "Harness is outside model policy controls.", "model");
    if (input.harness === "copilot" && (["auto", "fusion", "session"].includes(choice.model) || choice.effort !== undefined && !copilotEfforts.includes(choice.effort))) issue("invalid-choice", "Copilot requires an explicit selector and known effort vocabulary.", "model");
    if (choice.contextTier !== undefined && (input.harness !== "copilot" || !contextTiers.includes(choice.contextTier))) issue("invalid-choice", "Invalid context tier for this harness.", "contextTier");
    if (input.harness === "copilot" && choice.contextWindowTokens !== undefined) issue("unsupported-context-override", "Copilot does not support numeric context overrides.", "contextWindowTokens");
    if (choice.contextTier !== undefined && choice.contextWindowTokens !== undefined) issue("invalid-choice", "Numeric context and context tier cannot be combined.", "contextTier");
    if (policy?.access.deny.includes(choice.model)) issue("model-denied", `Selector is denied: ${choice.model}`, "model");
    if (policy?.access.mode === "allowlist" && !policy.access.allow.includes(choice.model)) issue("model-not-allowed", `Selector is absent from the allowlist: ${choice.model}`, "model");
    const configured = policy?.models.find(m => m.selector === choice.model);
    if (choice.effort === undefined && configured?.allowDefaultEffort === false) issue("default-effort-not-allowed", "Policy requires explicit effort.", "effort");
    if (choice.effort !== undefined && configured?.allowedEfforts !== undefined && !configured.allowedEfforts.includes(choice.effort)) issue("effort-not-allowed", `Policy does not allow effort: ${choice.effort}`, "effort");
    const discovered = usable ? snapshot.models.find(m => m.selector === choice.model) : undefined;
    if (usable && snapshot.exhaustive && !discovered) issue("unsupported-model", `Discovery does not support selector: ${choice.model}`, "model");
    if (choice.effort !== undefined && discovered?.allowedEfforts !== undefined && !discovered.allowedEfforts.includes(choice.effort)) issue("unsupported-effort", `Provider does not support effort: ${choice.effort}`, "effort");
    if (choice.effort === undefined && discovered?.allowDefaultEffort === false) issue("unsupported-default-effort", "Provider requires explicit effort.", "effort");
    if (choice.contextWindowTokens !== undefined) {
      if (usable && snapshot.contextOverrideSupported === false) issue("unsupported-context-override", "This adapter/deployment does not support numeric context overrides.", "contextWindowTokens");
      const caps = [configured?.declaredContextWindowTokens, discovered?.maxContextWindowTokens].filter((n): n is number => n !== undefined);
      if (caps.some(cap => choice.contextWindowTokens! > cap)) issue("context-exceeds-capacity", "Requested context exceeds declared or discovered capacity.", "contextWindowTokens");
    }
    if (choice.contextTier !== undefined) {
      if (usable && snapshot.contextTierOverrideSupported === false) issue("unsupported-context-override", "This adapter/deployment does not support context tier overrides.", "contextTier");
      if (discovered?.contextTiers !== undefined && !discovered.contextTiers.includes(choice.contextTier)) issue("unsupported-context-override", "Provider does not support the requested context tier.", "contextTier");
    }
    const unsupported = issues.some(d => d.code.startsWith("unsupported-"));
    const verified = discovered !== undefined
      && (choice.effort === undefined ? discovered.allowDefaultEffort === true : discovered.allowedEfforts?.includes(choice.effort) === true)
      && (choice.contextTier === undefined || (snapshot?.contextTierOverrideSupported === true && discovered.contextTiers?.includes(choice.contextTier) === true))
      && (choice.contextWindowTokens === undefined || (snapshot?.contextOverrideSupported === true && discovered.maxContextWindowTokens !== undefined));
    return { diagnostics: issues, verification: unsupported ? "unsupported" : verified ? "verified" : "unverified" };
  };
  for (const profile of policy?.profiles ?? []) {
    const choice = materializeProfile(normalized!, input.harness, profile.id);
    const checked = check(choice);
    if (eligible(profile.id) && !checked.diagnostics.length) result.admissibleProfiles.push({ id: profile.id, choice, verification: checked.verification, fieldSources: choiceSources(choice, `profile:${profile.id}`) });
  }
  const typedRecommendation = rules.find(r => r.taskType !== undefined && r.recommendedProfile !== undefined);
  const roleRecommendation = rules.find(r => r.taskType === undefined && r.recommendedProfile !== undefined);
  const recommendedRule = typedRecommendation ?? roleRecommendation;
  const recommendedId = recommendedRule?.recommendedProfile ?? policy?.defaults[input.role];
  if (recommendedId && normalized) {
    const choice = materializeProfile(normalized, input.harness, recommendedId);
    const checked = check(choice);
    if (!eligible(recommendedId)) checked.diagnostics.push({ code: "profile-mismatch", message: "Recommendation does not satisfy all matching rules.", profileId: recommendedId });
    result.recommendation = { profileId: recommendedId, choice, allowed: !checked.diagnostics.length, source: recommendedRule ? `rule:${recommendedRule.id}` : `default:${input.role}`, verification: checked.verification, diagnostics: checked.diagnostics, fieldSources: choiceSources(choice, `profile:${recommendedId}`) };
    if (checked.diagnostics.length) diagnostics.push({ code: "blocked-recommendation", severity: input.choice ? "warning" : "error", message: `Recommended profile is blocked: ${recommendedId}`, profileId: recommendedId });
  }
  if (input.choice) {
    const checked = check(input.choice);
    diagnostics.push(...checked.diagnostics);
    result.verification = checked.verification;
    if (rules.length && !result.admissibleProfiles.some(p => sameChoice(p.choice, input.choice!))) diagnostics.push({ code: "profile-mismatch", message: "Choice must equal a complete admissible profile tuple." });
  }
  result.allowed = !diagnostics.some(d => d.severity !== "warning");
  result.readyForLaunch = input.choice !== undefined && result.allowed;
  return result;
}

/** Shared guard used by approvals, allocation and the final worker process. */
export function assertPolicyDecision(decision: PolicyDecision): void {
  const errors = decision.diagnostics.filter(d => d.severity !== "warning");
  if (!decision.allowed || errors.length)
    throw new Error(`Model policy rejected settings: ${errors.map(d => `${d.code}: ${d.message}`).join("; ") || "policy-denied"}`);
  if (decision.resolution !== "resolved") throw new Error("Model policy rejected settings: unresolved-choice: resolve concrete settings before execution");
}
