import { isMap, isSeq, parseDocument, visit } from "yaml";
import { validateModelPolicy, modelPolicyDigest, evaluateModelPolicy } from "./model-policy.js";
import { planningTarget, planningSource, planningDigest, publishPlanningSettings, observePlanningSettings } from "./planning-settings-guards.js";
import type { PlanningProjectSelection, SettingsDocument, SettingsPatch, SettingsPreview } from "./settings-types.js";

const fields: Record<string, string[]> = {
  access: ["mode", "allow", "deny"], models: ["selector", "label", "declaredContextWindowTokens", "allowedEfforts", "allowDefaultEffort"],
  profiles: ["id", "label", "model", "effort", "contextWindowTokens", "contextTier"], taskTypes: ["id", "label"],
  rules: ["id", "role", "taskType", "allowedProfiles", "recommendedProfile", "reason"], defaults: ["implementation", "review", "repair", "planning"],
};

/** Collection rows use exact selector (models) or ID (profiles/taskTypes/rules), never array offsets. */
export function modelPolicySettingsPatch(bytes: Buffer | null, patch: SettingsPatch) {
  const original = bytes?.toString("utf8") ?? "version: 1\nharnesses: {}\n";
  const document = parseDocument(original, { uniqueKeys: true });
  if (document.errors.length) throw document.errors[0];
  visit(document, { Alias() { throw new Error("Model policy aliases are unsupported"); } });
  if (!isMap(document.contents)) throw new Error("Model policy requires a mapping; repair YAML explicitly before editing");
  const before = document.toJS();
  if (!patch || Object.getPrototypeOf(patch) !== Object.prototype || Object.keys(patch).some(key => key !== "changes") || !Array.isArray(patch.changes) || !patch.changes.length || Buffer.byteLength(JSON.stringify(patch)) > 1024 * 1024) throw new Error("Model policy patch requires changes");
  const paths: string[][] = [], changes: SettingsPatch["changes"] = [];
  for (const edit of patch.changes) {
    if (!edit || Object.getPrototypeOf(edit) !== Object.prototype || Object.keys(edit).some(key => !["path", "value", "remove"].includes(key)) || !Array.isArray(edit.path) || edit.path.some(key => typeof key !== "string" || !key || ["__proto__", "prototype", "constructor"].includes(key)) || Object.hasOwn(edit, "value") === Object.hasOwn(edit, "remove") || Object.hasOwn(edit, "remove") && edit.remove !== true || Object.hasOwn(edit, "value") && edit.value === undefined) throw new Error("Invalid model policy edit");
    const p = edit.path, collection = p[2];
    if (p[0] !== "harnesses" || !["codex", "claude", "copilot"].includes(p[1]) || !(p.length === 2 || p.length === 3 && Object.hasOwn(fields, collection) || p.length === 4 && Object.hasOwn(fields, collection) && (["access", "defaults"].includes(collection) ? fields[collection].includes(p[3]) : true) || p.length === 5 && ["models", "profiles", "taskTypes", "rules"].includes(collection) && fields[collection].includes(p[4]))) throw new Error(`Unsupported model policy path: ${p.join(".")}`);
    if (paths.some(other => other.every((part, i) => p[i] === part) || p.every((part, i) => other[i] === part))) throw new Error("Duplicate or overlapping policy paths");
    paths.push(p);
    let nodePath: (string | number)[] = [...p];
    if (p.length >= 4 && ["models", "profiles", "taskTypes", "rules"].includes(collection)) {
      const seq = document.getIn(p.slice(0, 3), true);
      if (!isSeq(seq)) throw new Error(`Policy collection unavailable: ${collection}; replace its typed collection explicitly`);
      const identity = collection === "models" ? "selector" : "id";
      const index = seq.items.findIndex(row => isMap(row) && row.get(identity) === p[3]);
      if (index < 0) throw new Error(`Unknown ${collection} row: ${p[3]}; add through collection replacement`);
      nodePath = [...p.slice(0, 3), index, ...p.slice(4)];
    }
    if (edit.remove) { if (!document.hasIn(nodePath)) continue; document.deleteIn(nodePath); }
    else {
      if (JSON.stringify(document.getIn(nodePath)) === JSON.stringify(edit.value)) continue;
      const old = document.getIn(nodePath, true), replacement = document.createNode(edit.value);
      if (old && typeof old === "object") {
        for (const key of ["comment", "commentBefore", "spaceBefore", "flow"] as const) if (key in old) (replacement as any)[key] = (old as any)[key];
      }
      document.setIn(nodePath, replacement);
    }
    changes.push(edit);
  }
  // Validate the complete draft, including references; malformed semantic values may be repaired explicitly.
  const effective = validateModelPolicy(document.toJS());
  let next = changes.length ? document.toString() : original;
  if (original.includes("\r\n")) next = next.replace(/\r?\n/g, "\r\n");
  return { next, changes, effective, diff: changes.length ? `- ${JSON.stringify(before)}\n+ ${JSON.stringify(document.toJS())}` : "" };
}

export function readModelPolicySettings(selection: PlanningProjectSelection): SettingsDocument<PlanningProjectSelection> {
  const target = planningTarget(selection, "model-policy", "openspec/model-policy.yaml");
  const result: SettingsDocument<PlanningProjectSelection> = { target, explicit: undefined, effective: undefined, sourceDigest: "", errors: [] };
  try { observePlanningSettings(target); } catch (error) { target.editable = false; target.reason = error instanceof Error ? error.message : String(error); }
  try {
    const bytes = planningSource(target.path);
    result.sourceDigest = planningDigest(bytes?.toString("base64") ?? null);
    if (bytes === null) { result.effective = null; return result; }
    const doc = parseDocument(bytes.toString(), { uniqueKeys: true });
    if (doc.errors.length) throw doc.errors[0];
    visit(doc, { Alias() { throw new Error("Model policy aliases are unsupported"); } });
    result.explicit = doc.toJS(); result.effective = validateModelPolicy(result.explicit);
  } catch (error) { result.errors.push(error instanceof Error ? error.message : String(error)); }
  return result;
}

export function editModelPolicySettings(input: { selection: PlanningProjectSelection; patch: SettingsPatch; confirm?: string }): SettingsPreview<PlanningProjectSelection> {
  const target = planningTarget(input.selection, "model-policy", "openspec/model-policy.yaml");
  let diagnostics: string[] = [];
  const result = publishPlanningSettings(target, input.patch, bytes => {
    const parsed = modelPolicySettingsPatch(bytes, input.patch);
    diagnostics = [];
    for (const harness of ["codex", "claude", "copilot"] as const) for (const profile of parsed.effective.harnesses[harness]?.profiles ?? []) {
      const scope = parsed.effective.harnesses[harness]!;
      const policy = { ...parsed.effective, harnesses: { ...parsed.effective.harnesses, [harness]: { ...scope, defaults: {}, rules: [] } } };
      const decision = evaluateModelPolicy({ subject: "planning", role: "planning", harness, policy, choice: profile });
      if (!decision.allowed) diagnostics.push(`Retained profile ${harness}/${profile.id}: ${decision.diagnostics.map(d => d.message).join("; ")}`);
    }
    // Normalized policy is included in preview identity alongside exact source bytes.
    return { ...parsed, diff: `${parsed.diff}\nPolicy digest: ${modelPolicyDigest(parsed.effective)}` };
  }, input.confirm);
  result.nextSteps.push(...diagnostics, "Policy changes affect future approval/launch; running attempts continue under their approved snapshot");
  return result;
}
