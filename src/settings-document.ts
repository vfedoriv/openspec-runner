import { isMap, parseDocument, visit } from "yaml";
import { configFrom } from "./plan.js";
import { getHarness, hasHarness } from "./harnesses/registry.js";
import { safeContextPath } from "./openspec-context.js";
import type { SettingsEdit, SettingsPatch } from "./settings-types.js";

const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

export function validateRunnerSettings(raw: unknown) {
  const config = configFrom(raw);
  for (const [id, agent] of Object.entries(config.agents)) {
    if (agent.planningRules) safeContextPath(agent.planningRules);
    // Session inheritance stays unresolved; saving must never probe a live caller.
    if (agent.defaultModel !== "session" || id.startsWith("copilot"))
      getHarness(id).resolveSettings({ model: agent.defaultModel, parallel: false, dependsOn: [] }, undefined, agent);
  }
  return config;
}

export function runnerSettingsPatch(bytes: Buffer, input: SettingsPatch) {
  if (bytes.length > 1024 * 1024) throw new Error("Settings exceed 1 MiB");
  const original = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const document = parseDocument(original, { uniqueKeys: true });
  if (document.errors.length) throw document.errors[0];
  visit(document, { Alias() { throw new Error("Settings YAML aliases are unsupported"); } });
  if (!isMap(document.contents)) throw new Error("Runner settings require a mapping");
  const before = document.toJS();
  const beforeEffective = validateRunnerSettings(before);
  if (!object(input) || Object.keys(input).some(key => key !== "changes") || !Array.isArray(input.changes) || !input.changes.length)
    throw new Error("Settings patch requires changes");
  if (Buffer.byteLength(JSON.stringify(input)) > 1024 * 1024) throw new Error("Settings patch exceeds 1 MiB");
  const seen: string[][] = [], changes: SettingsEdit[] = [];
  for (const edit of input.changes) {
    if (!object(edit) || Object.keys(edit).some(key => !["path", "value", "remove"].includes(key)) || !Array.isArray(edit.path) ||
        !edit.path.length || edit.path.some(key => typeof key !== "string" || !key || ["__proto__", "constructor", "prototype"].includes(key)) ||
        own(edit, "value") === own(edit, "remove") || (own(edit, "remove") && edit.remove !== true) || (own(edit, "value") && edit.value === undefined))
      throw new Error("Invalid settings edit");
    const path = edit.path as string[];
    if (path[0] === "agents" && path[1] === "codex" && ["permissionMode", "allowedTools"].includes(path[2]))
      throw new Error("Codex permissionMode and allowedTools are read-only ineffective fields");
    const top = ["defaultModel", "defaultAgent", "maxParallel", "worktrees", "terminal", "cleanup", "setup", "verifyIntegration"];
    const agentFields = ["defaultModel", "permissionMode", "allowedTools", "planningRules"];
    const allowed = path.length === 1 && top.includes(path[0]) || path[0] === "agents" && hasHarness(path[1]) &&
      (path.length === 3 && agentFields.includes(path[2]) || path.length === 4 && path[1].startsWith("copilot") && path[2] === "options" &&
        ["hookFormat", "startupTimeoutMs", "completionTimeoutMs", "allowedTools", ...(path[1] === "copilot-vscode" ? ["executable", "profile"] : [])].includes(path[3]));
    if (!allowed) throw new Error(`Unsupported runner settings field: ${path.join(".")}`);
    if (seen.some(other => other.every((part, i) => path[i] === part) || path.every((part, i) => other[i] === part))) throw new Error("Duplicate or overlapping settings edits");
    seen.push(path);
    const old = document.getIn(path);
    if (edit.remove === true) { if (!document.hasIn(path)) continue; document.deleteIn(path); }
    else { if (JSON.stringify(old) === JSON.stringify(edit.value)) continue; document.setIn(path, edit.value); }
    changes.push(edit as SettingsEdit);
  }
  const effective = validateRunnerSettings(document.toJS());
  let next = changes.length ? document.toString() : original;
  if (changes.length && original.includes("\r\n")) next = next.replace(/\r?\n/g, "\r\n");
  const nextBytes = Buffer.from(next);
  if (nextBytes.length > 1024 * 1024) throw new Error("Settings exceed 1 MiB");
  const valueAt = (value: any, path: string[]) => path.reduce((current, key) => current?.[key], value);
  const describe = (explicit: unknown, effectiveValue: unknown) => explicit === undefined ? `inherit (default: ${JSON.stringify(effectiveValue) ?? "unset"})` : JSON.stringify(explicit);
  const after = document.toJS();
  const diff = changes.flatMap(change => [
    `- ${change.path.join(".")}: ${describe(valueAt(before, change.path), valueAt(beforeEffective, change.path))}`,
    `+ ${change.path.join(".")}: ${describe(valueAt(after, change.path), valueAt(effective, change.path))}`,
  ]).join("\n");
  return { original, next, nextBytes, changes, effective, diff };
}

/** Canonical metadata retains all fields except the explicitly selected remote. */
export function metadataSettingsPatch(bytes: Buffer, input: SettingsPatch) {
  if (bytes.length > 1024 * 1024) throw new Error("Metadata exceeds 1 MiB");
  const original = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const document = parseDocument(original, { uniqueKeys: true });
  if (document.errors.length) throw document.errors[0];
  visit(document, { Alias() { throw new Error("Metadata aliases are unsupported"); } });
  if (!isMap(document.contents)) throw new Error("Metadata requires a mapping");
  const before = document.toJS();
  if (before.version !== 1 || typeof before.id !== "string" || !before.id.trim()) throw new Error("Metadata requires version 1 and an exact Store ID");
  if (!object(input) || Object.keys(input).some(key => key !== "changes") || !Array.isArray(input.changes) || input.changes.length !== 1) throw new Error("Metadata permits one remote edit only");
  const edit = input.changes[0];
  if (!object(edit) || Object.keys(edit).some(key => !["path", "value", "remove"].includes(key)) || JSON.stringify(edit.path) !== '["remote"]' || own(edit, "value") === own(edit, "remove") || own(edit, "remove") && edit.remove !== true || own(edit, "value") && (typeof edit.value !== "string" || !edit.value.trim() || /[\x00-\x1f]/.test(edit.value))) throw new Error("Metadata permits remote text or removal only");
  const changed = edit.remove ? document.has("remote") : before.remote !== edit.value;
  if (changed) { if (edit.remove) document.delete("remote"); else document.set("remote", edit.value); }
  let next = changed ? document.toString() : original;
  if (original.includes("\r\n")) next = next.replace(/\r?\n/g, "\r\n");
  if (Buffer.byteLength(next) > 1024 * 1024) throw new Error("Metadata exceeds 1 MiB");
  return { next, nextBytes: Buffer.from(next), changes: changed ? [edit as SettingsEdit] : [], effective: document.toJS(), diff: changed ? `- remote: ${JSON.stringify(before.remote)}\n+ remote: ${JSON.stringify(edit.remove ? undefined : edit.value)}` : "" };
}
