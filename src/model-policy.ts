import { createHash } from "node:crypto";
import { parseDocument, visit } from "yaml";
import type { HarnessModelPolicy, ModelPolicy, ModelPolicySnapshot, ModelPolicyRole, ModelPolicyRule } from "./model-policy-types.js";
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
function harness(value: unknown): HarnessModelPolicy {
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
    const p = object(value, ["id", "label", "model", "effort", "contextWindowTokens"], "profile");
    return { id: id(p.id, "profile ID"), model: text(p.model, "profile model"), ...optionalText(p, "label"), ...optionalText(p, "effort"), ...optionalInteger(p, "contextWindowTokens") };
  }), p => p.id, "profile ID");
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
  for (const [name, policy] of Object.entries(object((row.harnesses === undefined ? {} : row.harnesses), ["codex", "claude"], "harnesses"))) harnesses[name as "codex" | "claude"] = harness(policy);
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
