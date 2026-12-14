import { presetLinks, presetProject, readPresetYaml } from "./openspec-presets.js";
import { resolve, dirname, join } from "node:path";
import { assertSupportedOpenSpecConfiguration, assertSupportedOpenSpecDeclarations } from "./openspec-capabilities.js";
import { isMap, parseDocument, visit } from "yaml";
export { readStoreConnections, editStoreConnections, storeConnectionArguments } from "./store-connections.js";
import { isAbsolute } from "node:path";
import { samePath } from "./platform-paths.js";
import { run } from "./system.js";
import { storeId } from "./planning-source.js";
import type { SettingsEdit, SettingsPatch } from "./settings-types.js";

export type OpenSpecSettingsCapabilities = { version?: string; schemas: string[]; reasons: string[]; verifiedPresetSchema?: string; referenceHealth?: string[] };
/** Public CLI only. cwd is a planning project path, never a registered Store ID. */
export async function readOpenSpecSettingsCapabilities(cwd: string): Promise<OpenSpecSettingsCapabilities> {
  const result: OpenSpecSettingsCapabilities = { schemas: [], reasons: [] };
  try {
    const project = presetProject(cwd);
    assertSupportedOpenSpecConfiguration({ ...project.config, presets: undefined });
    const links = presetLinks(project.config.presets);
    if (links.length && !project.config.schema) {
      const link = links[0];
      if (!link.path) throw new Error("Inherited schema needs verified preset source; inspect with --preset-map or set an explicit schema");
      const selected = readPresetYaml(join(resolve(dirname(project.path), link.path), "presets", `${link.use[0]}.yaml`));
      if (typeof selected.schema !== "string" || !selected.schema.trim()) throw new Error("Inherited schema needs a verified preset");
      result.verifiedPresetSchema = selected.schema;
    }
    result.version = run("openspec", ["--version"], cwd, 10000);
    if (links.length && result.version.trim() !== "2.4.0") throw new Error("Preset settings require verified OpenSpec 2.4.0; upgrade before editing");
    const help = run("openspec", ["schemas", "--help"], cwd, 10000);
    if (!help.includes("--json")) throw new Error("OpenSpec schemas --json is unavailable; upgrade OpenSpec");
    const version = /^(\d+)\.(\d+)\.(\d+)/.exec(result.version);
    if (!version || Number(version[1]) !== 2 || Number(version[2]) < 1) throw new Error("OpenSpec project settings require recognized OpenSpec 2.1 capabilities");
    const catalog = JSON.parse(run("openspec", ["schemas", "--json"], cwd, 10000));
    const reported = catalog?.root;
    if (reported && (typeof reported.path !== "string" || !isAbsolute(reported.path) || !samePath(reported.path, cwd))) throw new Error("OpenSpec reported a root outside the selected planning project; fallback Store pointers are inspect-only");
    const context = JSON.parse(run("openspec", ["context", "--json"], cwd, 10000));
    if (!context?.root || typeof context.root.path !== "string" || !isAbsolute(context.root.path) || !samePath(context.root.path, cwd)) throw new Error("OpenSpec cannot verify the selected planning project root; inspect context --json without changing the Store pointer");
    result.referenceHealth = [
      ...(Array.isArray(context.status) ? context.status.map((status: unknown) => `OpenSpec context status: ${JSON.stringify(status)}`) : ["OpenSpec reference health status unavailable"]),
      ...(Array.isArray(context.members) ? context.members.filter((member: any) => member?.role === "referenced_store").map((member: any) => `Reference health (local observation): ${JSON.stringify(member)}`) : ["OpenSpec reference members unavailable"]),
    ];
    const entries = Array.isArray(catalog) ? catalog : catalog.schemas;
    if (!Array.isArray(entries)) throw new Error("OpenSpec returned an invalid schema catalog");
    result.schemas = entries.map((entry: unknown) => {
      const name = typeof entry === "string" ? entry : entry && typeof entry === "object" && "name" in entry ? entry.name : undefined;
      if (typeof name !== "string" || !name.trim()) throw new Error("OpenSpec returned an invalid schema catalog entry");
      return name;
    });
    if (!result.schemas.length) throw new Error("No OpenSpec schemas available in the selected project");
  } catch (error) { result.reasons.push(error instanceof Error ? error.message : String(error)); }
  return result;
}
const object = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const own = (v: object, key: string) => Object.prototype.hasOwnProperty.call(v, key);
const list = (v: unknown) => Array.isArray(v) && v.every(item => typeof item === "string");
export function validateOpenSpecSettings(value: unknown, capabilities?: OpenSpecSettingsCapabilities, ownerId?: string) {
  if (!object(value)) throw new Error("OpenSpec settings require a mapping");
  presetLinks(value.presets);
  assertSupportedOpenSpecConfiguration({ ...value, presets: undefined });
  if (value.schema === undefined) {
    if (!capabilities?.verifiedPresetSchema) throw new Error("An explicit nonempty schema or a verified inherited preset schema is required");
  } else if (typeof value.schema !== "string" || !value.schema.trim()) throw new Error("An explicit nonempty schema is required");
  if (value.schema !== undefined && capabilities && !capabilities.schemas.includes(value.schema)) throw new Error(`Unknown OpenSpec schema: ${value.schema}; select an available project schema`);
  if (value.context !== undefined && (typeof value.context !== "string" || Buffer.byteLength(value.context) > 51200)) throw new Error("Context must be text at most 51,200 UTF-8 bytes");
  if (value.rules !== undefined && (!object(value.rules) || Object.entries(value.rules).some(([key, rules]) => !key.trim() || /[\x00-\x1f\x7f]/.test(key) || ["__proto__", "constructor", "prototype"].includes(key) || !list(rules)))) throw new Error("Artifact rules must map safe IDs to string lists");
  if (value.operations !== undefined) {
    if (!object(value.operations)) throw new Error("Operations require a mapping");
    for (const operation of ["apply", "archive"]) if (value.operations[operation] !== undefined && (!object(value.operations[operation]) || value.operations[operation].guidance !== undefined && !list(value.operations[operation].guidance))) throw new Error("Operation guidance must be a string list");
  }
  if (value.skillsScope !== undefined && !["global", "project"].includes(value.skillsScope)) throw new Error("skillsScope must be global or project");
  if (value.githubCopilot !== undefined && (!object(value.githubCopilot) || value.githubCopilot.cloudAgent !== undefined && typeof value.githubCopilot.cloudAgent !== "boolean")) throw new Error("githubCopilot.cloudAgent must be boolean");
  if (value.references !== undefined) {
    if (!Array.isArray(value.references)) throw new Error("References require a list");
    const seen = new Set<string>();
    for (const ref of value.references) {
      if (typeof ref !== "string" && (!object(ref) || Object.keys(ref).some(key => !["id", "remote"].includes(key)) || ref.remote !== undefined && (typeof ref.remote !== "string" || !ref.remote.trim()))) throw new Error("Invalid reference declaration");
      const id = typeof ref === "string" ? ref : ref.id;
      storeId(id);
      if (id === ownerId || seen.has(id)) throw new Error("Duplicate or self reference is unsupported");
      seen.add(id);
    }
  }
  return value;
}
export function openSpecSettingsPatch(bytes: Buffer, input: SettingsPatch, capabilities: OpenSpecSettingsCapabilities, ownerId?: string) {
  if (capabilities.reasons.length) throw new Error(capabilities.reasons.join("; "));
  if (bytes.length > 1024 * 1024) throw new Error("Settings exceed 1 MiB");
  const original = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const document = parseDocument(original || "{}\n", { uniqueKeys: true });
  if (document.errors.length) throw document.errors[0];
  visit(document, { Alias() { throw new Error("Settings YAML aliases are unsupported"); } });
  if (!isMap(document.contents)) throw new Error("OpenSpec settings require a mapping");
  const before = document.toJS();
  if (original) validateOpenSpecSettings(before, capabilities, ownerId);
  if (!object(input) || Object.keys(input).some(key => key !== "changes") || !Array.isArray(input.changes) || !input.changes.length || Buffer.byteLength(JSON.stringify(input)) > 1024 * 1024) throw new Error("Invalid settings patch");
  const changes: SettingsEdit[] = [], seen: string[][] = [];
  for (const edit of input.changes) {
    if (!object(edit) || Object.keys(edit).some(key => !["path", "value", "remove"].includes(key)) || !Array.isArray(edit.path) || !edit.path.length || edit.path.some(key => typeof key !== "string" || !key || ["__proto__", "prototype", "constructor"].includes(key)) || own(edit, "value") === own(edit, "remove") || own(edit, "remove") && edit.remove !== true || own(edit, "value") && edit.value === undefined) throw new Error("Invalid settings edit");
    const path: string[] = edit.path;
    const allowed = path.length === 1 && ["schema", "context", "references", "skillsScope"].includes(path[0]) || path.length === 2 && path[0] === "rules" || path.length === 2 && path[0] === "githubCopilot" && path[1] === "cloudAgent" || path.length === 3 && path[0] === "operations" && ["apply", "archive"].includes(path[1]) && path[2] === "guidance";
    if (!allowed) throw new Error(`Unsupported OpenSpec settings field: ${path.join(".")}`);
    if (seen.some(other => other.every((part, i) => path[i] === part) || path.every((part, i) => other[i] === part))) throw new Error("Duplicate or overlapping edits");
    seen.push(path);
    if (edit.remove) { if (!document.hasIn(path)) continue; document.deleteIn(path); }
    else { if (JSON.stringify(document.getIn(path, true) ? (document.getIn(path, true) as any).toJSON() : undefined) === JSON.stringify(edit.value)) continue; document.setIn(path, edit.value); }
    changes.push(edit as SettingsEdit);
  }
  const effective = validateOpenSpecSettings(document.toJS(), capabilities, ownerId);
  let next = changes.length ? document.toString() : original;
  if (original.includes("\r\n")) next = next.replace(/\r?\n/g, "\r\n");
  const nextBytes = Buffer.from(next);
  if (nextBytes.length > 1024 * 1024) throw new Error("Settings exceed 1 MiB");
  const at = (value: any, path: string[]) => path.reduce((current, key) => current?.[key], value);
  const show = (value: unknown) => value === undefined ? "unset" : JSON.stringify(value);
  return { next, nextBytes, effective, changes, diff: changes.flatMap(edit => [`- ${edit.path.join(".")}: ${show(at(before, edit.path))}`, `+ ${edit.path.join(".")}: ${show(at(effective, edit.path))}`]).join("\n") };
}

