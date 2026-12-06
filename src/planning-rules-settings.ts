import { planningTarget, planningSource, planningDigest, publishPlanningSettings, observePlanningSettings } from "./planning-settings-guards.js";
import { runnerSettingsPatch } from "./settings-document.js";
import { discoverStoreSettings, editStoreSettings } from "./store-settings.js";
import { safeContextPath } from "./openspec-context.js";
import { configFrom } from "./plan.js";
import { parseDocument } from "yaml";
import type { PlanningProjectSelection, SettingsDocument, SettingsPatch, SettingsPreview } from "./settings-types.js";

function harnessFrom(harness: string): "codex" | "claude" {
  if (harness !== "codex" && harness !== "claude") throw new Error("Planning guidance editing supports Codex and Claude only");
  return harness;
}
function supplementPath(path: string) {
  safeContextPath(path);
  if (/^(?:openspec\/(?:runner\.ya?ml|model-policy\.yaml|config\.ya?ml|changes(?:\/|$)|specs(?:\/|$))|\.openspec-runner(?:\/|$)|\.openspec-store(?:\/|$)|runner(?:\/|$)|harnesses(?:\/|$)|\.agents(?:\/|$)|skills(?:\/|$)|\.git(?:\/|$))/i.test(path)) throw new Error("Planning supplement cannot alias protected configuration, artifacts, bundled rules or runtime evidence");
  return path;
}
function configuredSupplement(selection: PlanningProjectSelection, harness: string) {
  const id = harnessFrom(harness), runner = planningTarget(selection, "runner", "openspec/runner.yaml");
  const bytes = planningSource(runner.path);
  if (!bytes) return undefined;
  const doc = parseDocument(bytes.toString(), { uniqueKeys: true });
  if (doc.errors.length) throw doc.errors[0];
  const path = configFrom(doc.toJS()).agents[id]?.planningRules;
  return path ? planningTarget(selection, "planning-rules", supplementPath(path)) : undefined;
}
export function readPlanningSupplement(input: { selection: PlanningProjectSelection; harness: string }): SettingsDocument<PlanningProjectSelection> {
  const target = configuredSupplement(input.selection, input.harness) ?? planningTarget(input.selection, "planning-rules", `openspec/planning-rules/${harnessFrom(input.harness)}.md`);
  const result: SettingsDocument<PlanningProjectSelection> = { target, explicit: undefined, effective: null, sourceDigest: "", errors: [] };
  try {
    const bytes = planningSource(target.path);
    result.sourceDigest = planningDigest(bytes?.toString("base64") ?? null);
    if (bytes) { result.explicit = bytes.toString(); result.effective = result.explicit; }
    try { observePlanningSettings(target); } catch (error) { target.editable = false; target.reason = error instanceof Error ? error.message : String(error); }
    if (!configuredSupplement(input.selection, input.harness)) { result.effective = null; target.editable = false; target.reason = "No active project supplement; create or inspect the retained file, then save its pointer separately"; }
  } catch (error) { result.errors.push(error instanceof Error ? error.message : String(error)); target.editable = false; }
  return result;
}
/** Only the configured project supplement is editable; package documents are never targets. */
export function editPlanningSupplement(input: { selection: PlanningProjectSelection; harness: string; patch: SettingsPatch; confirm?: string }): SettingsPreview<PlanningProjectSelection> {
  const target = configuredSupplement(input.selection, input.harness);
  if (!target) throw new Error("No configured supplement; create content and save its pointer separately");
  const patch = input.patch;
  if (!patch || Object.keys(patch).some(key => key !== "changes") || !Array.isArray(patch.changes) || patch.changes.length !== 1 || Buffer.byteLength(JSON.stringify(patch)) > 1024 * 1024) throw new Error("Supplement requires one content edit");
  const edit = patch.changes[0];
  if (!edit || Object.keys(edit).some(key => !["path", "value"].includes(key)) || JSON.stringify(edit.path) !== '["content"]' || typeof edit.value !== "string") throw new Error("Supplement requires text content");
  return publishPlanningSettings(target, patch, bytes => {
    if (!bytes) throw new Error("Configured supplement is missing; create it separately");
    const old = bytes.toString(), next = edit.value as string;
    return { next, changes: next === old ? [] : [edit], diff: next === old ? "" : `- content: ${JSON.stringify(old)}\n+ content: ${JSON.stringify(next)}` };
  }, input.confirm, false, () => configuredSupplement(input.selection, input.harness));
}
export function createPlanningSupplement(input: { selection: PlanningProjectSelection; harness: string; content: string; confirm?: string }): SettingsPreview<PlanningProjectSelection> {
  const harness = harnessFrom(input.harness);
  if (typeof input.content !== "string" || Buffer.byteLength(input.content) > 1024 * 1024) throw new Error("Supplement requires text at most 1 MiB");
  const target = planningTarget(input.selection, "planning-rules", `openspec/planning-rules/${harness}.md`);
  const patch: SettingsPatch = { changes: [{ path: ["content"], value: input.content }] };
  const result = publishPlanningSettings(target, patch, () => ({ next: input.content, changes: patch.changes, diff: `+ content: ${JSON.stringify(input.content)}` }), input.confirm, true);
  result.nextSteps.push(`File remains inactive until a separate reviewed runner.yaml pointer save: openspec/planning-rules/${harness}.md`, "If pointer save fails, retain and inspect this file before retrying; Create never overwrites it");
  return result;
}

export function editPlanningRulesPointer(input: { selection: PlanningProjectSelection; harness: string; path: string | null; confirm?: string }): SettingsPreview<PlanningProjectSelection> {
  const harness = harnessFrom(input.harness);
  const evidence = () => input.path === null ? null : planningSource(planningTarget(input.selection, "planning-rules", input.path).path)?.toString("base64") ?? null;
  if (input.path !== null) {
    supplementPath(input.path);
    const file = planningTarget(input.selection, "planning-rules", input.path);
    if (planningSource(file.path) === null) throw new Error("Create the supplement separately before saving its pointer");
  }
  const patch: SettingsPatch = { changes: [{ path: ["agents", harness, "planningRules"], ...(input.path === null ? { remove: true as const } : { value: input.path }) }] };
  const target = planningTarget(input.selection, "runner", "openspec/runner.yaml");
  if (input.selection.kind === "store") {
    const componentId = input.selection.componentId;
    const runner = discoverStoreSettings({ storeRoot: input.selection.storeRoot, componentId }).find(item => item.kind === "runner" && item.selection.componentId === componentId);
    if (!runner) throw new Error("Canonical Store runner settings unavailable");
    const result = editStoreSettings(runner, patch, input.confirm, evidence);
    return { ...result, target: { ...result.target, selection: target.selection } };
  }
  const result = publishPlanningSettings(target, patch, bytes => {
    if (bytes === null) throw new Error("Initialize planning project separately");
    return runnerSettingsPatch(bytes, patch);
  }, input.confirm, false, evidence);
  result.nextSteps.push("Removing the pointer retains supplement content; bundled package rules are read-only");
  return result;
}
