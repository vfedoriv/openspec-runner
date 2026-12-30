import { supportsPresetsAndDedicated } from "./openspec-capabilities.js";
import { resolveRunnerHooks } from "./runner-hook-source.js";
import { tasksFrom } from "./task-source.js";
import { parse } from "yaml";
import { existsSync, lstatSync, readFileSync, readdirSync, openSync, fstatSync, closeSync, readSync, constants } from "node:fs";
import { join, resolve, isAbsolute, dirname, relative, sep } from "node:path";
import { parseDocument, visit } from "yaml";
import { readOpenSpecJson } from "./openspec-instructions.js";
import type { OpenSpecExecutor } from "./openspec-context.js";
import { createInstructionSnapshot, instructionDigest, type InstructionSnapshot } from "./openspec-snapshot.js";
import { assertTaskTracking, decodeInstructions } from "./openspec-instructions.js";
import { committedTreeEntries, committedBlob, safeContextPath } from "./openspec-context.js";
import { git, assertRepositoryIdentity, run } from "./system.js";
import { samePath } from "./platform-paths.js";

export interface PresetLink { repo?: string; sha?: string; path?: string; use: string[] }
export interface PresetSelection { schema: string; preset?: { name: string; collectionIndex: number }; taskPath: string }
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
function boundedFile(path: string): Buffer {
  for (let cursor = resolve(path); ; cursor = dirname(cursor)) {
    const stat = lstatSync(cursor);
    if (stat.isSymbolicLink()) throw new Error("Preset source path contains a symlink");
    if (dirname(cursor) === cursor) break;
  }
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.size > 1024 * 1024) throw new Error("Preset source requires a bounded regular file at most 1 MiB");
    const buffer = Buffer.alloc(before.size + 1), count = readSync(fd, buffer, 0, buffer.length, 0), after = fstatSync(fd);
    if (count > 1024 * 1024 || count !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new Error("Preset source changed during bounded read");
    return buffer.subarray(0, count);
  } finally { closeSync(fd); }
}
export function readPresetYaml(path: string): Record<string, any> {
  return existsSync(path) ? parsePresetBytes(boundedFile(path)) : {};
}
function projectYaml(path: string): Record<string, any> {
  const bytes = boundedFile(path), raw = parse(bytes.toString("utf8"), { uniqueKeys: true });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("OpenSpec configuration requires a mapping");
  return raw.presets !== undefined || raw.preset !== undefined ? parsePresetBytes(bytes) : raw;
}
export function presetProject(cwd: string, change?: string) {
  const paths = ["config.yaml", "config.yml"].map(name => join(cwd, "openspec", name)).filter(existsSync);
  if (paths.length > 1) throw new Error("Ambiguous OpenSpec configuration");
  if (change && !identifier.test(change)) throw new Error("Invalid change ID");
  const metadata = change ? [".openspec.yaml", ".openspec.yml"].map(name => join(cwd, "openspec", "changes", change, name)).filter(existsSync) : [];
  if (metadata.length > 1) throw new Error("Ambiguous OpenSpec change metadata");
  return { path: paths[0] ?? join(cwd, "openspec/config.yaml"), config: paths[0] ? projectYaml(paths[0]) : {}, metadata: metadata[0] ? projectYaml(metadata[0]) : {} };
}
export function presetLinks(value: unknown): PresetLink[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error("Presets must be a list of collections");
  const seen = new Set<string>();
  return value.map(link => {
    if (!link || typeof link !== "object" || Array.isArray(link) || Object.keys(link).some(key => !["repo", "sha", "path", "use"].includes(key)) ||
        (!!link.repo === !!link.path) || !Array.isArray(link.use) || !link.use.length) throw new Error("Invalid preset collection link");
    if (link.repo !== undefined && (typeof link.repo !== "string" || !/^(https:\/\/|ssh:\/\/|git@)/.test(link.repo) || /[\x00-\x20?#]/.test(link.repo) || /https:\/\/[^/]*@/.test(link.repo) || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(link.sha))) throw new Error("Preset Git link requires a credential-free repository and full pinned sha");
    if (link.repo?.startsWith("ssh://") && new URL(link.repo).password) throw new Error("Preset Git source must not contain credentials");
    if (link.path !== undefined && (typeof link.path !== "string" || !link.path.trim() || /^~|^[A-Za-z]:(?![\\/])/.test(link.path) || link.sha !== undefined)) throw new Error("Invalid preset folder link");
    for (const name of link.use) {
      if (typeof name !== "string" || !identifier.test(name)) throw new Error("Invalid preset name");
      if (seen.has(name)) throw new Error(`Duplicate preset name: ${name}`);
      seen.add(name);
    }
    return link as PresetLink;
  });
}
export function inspectPreset(cwd: string, change: string, execute?: OpenSpecExecutor, repositories?: Readonly<Record<string, string>>): PresetSelection {
  const project = presetProject(cwd, change), links = presetLinks(project.config.presets);
  if (links.length || project.metadata.preset !== undefined) {
    const version = (execute ?? (request => run(request.command, request.args, request.cwd)))({ command: "openspec", args: ["--version"], cwd }).trim();
    if (!supportsPresetsAndDedicated(version)) throw new Error("Preset declarations require stable OpenSpec 2.x from 2.4.0; upgrade before inspection or execution");
  }
  const raw = readOpenSpecJson(cwd, ["status", "--change", change, "--json"], execute);
  if (!raw.root || typeof raw.root.path !== "string" || !isAbsolute(raw.root.path) || !samePath(raw.root.path, cwd) || raw.changeName !== undefined && raw.changeName !== change) throw new Error("OpenSpec status root/change differs from selected planning project");
  validateInstructionProject(raw, cwd, change);
  const schema = raw.schemaName;
  if (typeof schema !== "string" || !identifier.test(schema)) throw new Error("OpenSpec status schemaName is unavailable; upgrade OpenSpec");
  const name = project.metadata.preset;
  if (name !== undefined && (typeof name !== "string" || !identifier.test(name))) throw new Error("Invalid change preset selection");
  const index = name === undefined ? -1 : links.findIndex(link => link.use.includes(name));
  if (name !== undefined && index < 0) throw new Error("Selected change preset is not linked; link it again with openspec preset add");
  if (raw.preset !== undefined && raw.preset !== name || name !== undefined && raw.preset !== name) throw new Error("OpenSpec preset selection differs from change metadata; upgrade OpenSpec and recheck");
  const explicit = project.metadata.schema ?? (name === undefined ? project.config.schema : undefined);
  if (explicit !== undefined && explicit !== schema) throw new Error("OpenSpec schema differs from explicit configuration");
  if (name !== undefined && links[index].path) {
    const file = join(resolve(dirname(project.path), links[index].path!), "presets", `${name}.yaml`);
    if (!existsSync(file)) throw new Error("Selected preset source is missing; restore the collection or link pinned Git");
    if (readPresetYaml(file).schema !== schema) throw new Error("Preset schema differs from status");
  }
  if (name !== undefined && links[index].repo) {
    const verified = collectionReader(cwd, project.path, links[index], repositories);
    if (parsePresetBytes(verified.file(`presets/${name}.yaml`)).schema !== schema) throw new Error("Verified preset schema differs from status");
  }
  const taskArtifacts = Array.isArray(raw.artifacts) ? raw.artifacts.filter((artifact: any) => artifact.outputPath === "tasks.md") : [];
  const unsupported = (detail: string): never => { throw Object.assign(new Error(`Unsupported task source: ${detail}; use tasks.md with unique numbered checkbox IDs`), { code: "unsupported-task-source" }); };
  if (taskArtifacts.length !== 1 || raw.apply?.tracks === false || raw.tracks === false) unsupported("schema tracking is incompatible");
  const taskPath = `openspec/changes/${change}/tasks.md`;
  try { tasksFrom(boundedFile(join(cwd, taskPath)).toString("utf8")); } catch (error) { unsupported((error as Error).message); }
  return { schema, ...(name === undefined ? {} : { preset: { name, collectionIndex: index } }), taskPath };
}

/** Only explicit previews call upstream. Replay consumes the strict snapshot codec. */
export function resolveInstructionSnapshot(cwd: string, change: string, execute?: OpenSpecExecutor, repositories?: Readonly<Record<string, string>>): InstructionSnapshot | undefined {
  const project = presetProject(cwd, change);
  if (project.config.lifecycle === undefined && project.config.presets === undefined && project.metadata.preset === undefined) return undefined;
  if (project.path.endsWith(".yml")) throw new Error("Normalize config.yml to config.yaml before approving effective inputs");
  const selected = inspectPreset(cwd, change, execute, repositories);
  let preset: InstructionSnapshot["preset"], settings: Record<string, any> = {};
  if (selected.preset) {
    const link = presetLinks(project.config.presets)[selected.preset.collectionIndex];
    const read = collectionReader(cwd, project.path, link, repositories);
    settings = parsePresetBytes(read.file(`presets/${selected.preset.name}.yaml`));
    if (settings.schema !== selected.schema) throw new Error("Verified preset schema differs from OpenSpec status");
    const schemaPath = `schemas/${selected.schema}`;
    let schemaFiles = read.tree(schemaPath);
    let schema: Record<string, any>;
    if (schemaFiles.length) schema = parsePresetBytes(schemaFiles.find(file => file.path === `${schemaPath}/schema.yaml`)?.bytes ?? Buffer.alloc(0));
    else {
      const found = readOpenSpecJson(cwd, ["schema", "which", selected.schema, "--json"], execute);
      if (found.name !== selected.schema || found.source !== "package" || typeof found.path !== "string" || !isAbsolute(found.path)) throw new Error("Cannot verify preset schema content; commit the schema in its collection");
      schemaFiles = folderTree(found.path).map(file => ({ ...file, path: `${schemaPath}/${file.path}` }));
      schema = parsePresetBytes(schemaFiles.find(file => file.path === `${schemaPath}/schema.yaml`)?.bytes ?? Buffer.alloc(0));
    }
    if (schema.apply?.tracks !== "tasks.md") throw Object.assign(new Error("Unsupported task source; use schema apply.tracks: tasks.md"), { code: "unsupported-task-source" });
    const files = [{ path: `presets/${selected.preset.name}.yaml`, bytes: read.file(`presets/${selected.preset.name}.yaml`) }, ...schemaFiles];
    preset = { name: selected.preset.name, source: link.repo ? "git" : "folder", sourceId: link.repo ?? `collection:${selected.preset.collectionIndex}`,
      ...(link.sha ? { sha: link.sha } : {}), contentDigest: instructionDigest(files.sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0).map(file => [file.path, file.bytes.toString("base64")])) };
  }
  for (const input of [settings, project.config]) {
    if (input.context !== undefined && typeof input.context !== "string") throw new Error("Invalid preset/project context");
    for (const kind of ["apply", "archive"]) if (input.operations?.[kind]?.guidance !== undefined && (!Array.isArray(input.operations[kind].guidance) || input.operations[kind].guidance.some((item: unknown) => typeof item !== "string"))) throw new Error("Invalid preset/project operation guidance");
  }
  const context = [settings.context, project.config.context].filter((item): item is string => typeof item === "string" && !!item.trim()).map(item => item.trim());
  const rules: Record<string, string[]> = Object.create(null);
  for (const source of [settings.rules, project.config.rules]) for (const [key, list] of Object.entries(source ?? {})) {
    if (!Array.isArray(list) || list.some(item => typeof item !== "string") || ["__proto__", "constructor", "prototype"].includes(key)) throw new Error("Invalid effective artifact rules");
    rules[key] = [...(rules[key] ?? []), ...list];
  }
  for (const [artifact, expected] of Object.entries(rules)) {
    const raw = readOpenSpecJson(cwd, ["instructions", artifact, "--change", change, "--json"], execute);
    validateInstructionProject(raw, cwd, change);
    if (raw.preset !== selected.preset?.name || raw.schemaName !== selected.schema || JSON.stringify(raw.rules ?? []) !== JSON.stringify(expected) || (raw.context ?? "") !== context.join("\n\n")) throw new Error("Artifact instructions differ from verified context/rules");
  }
  const operation = (kind: "apply" | "archive") => {
    const raw = readOpenSpecJson(cwd, ["instructions", kind, "--change", change, "--json"], execute);
    if (!raw.root || !samePath(raw.root.path, cwd) || raw.preset !== selected.preset?.name || raw.schemaName !== undefined && raw.schemaName !== selected.schema || raw.changeName !== undefined && raw.changeName !== change) throw new Error("Instruction selection differs from verified preset");
    validateInstructionProject(raw, cwd, change);
    const result = decodeInstructions(raw);
    if (kind === "apply" && !["ready", "all_done"].includes(raw.state)) throw new Error(`OpenSpec is not ready: ${raw.instruction ?? raw.state}`);
    const guidance = [settings.operations, project.config.operations].flatMap(ops => ops?.[kind]?.guidance ?? []);
    if (JSON.stringify(result.guidance) !== JSON.stringify(guidance) || (raw.context ?? "") !== context.join("\n\n")) throw new Error("Upstream instructions differ from verified source; recheck the preset map and collection");
    if (kind === "apply") assertTaskTracking(raw, cwd, change);
    return result;
  };
  const runnerHooks = resolveRunnerHooks(cwd, project.config, settings, preset?.name, execute);
  return createInstructionSnapshot({ version: 1, ...(runnerHooks ? { runnerHooks } : {}), schema: selected.schema, ...(preset ? { preset } : {}), context, rules, apply: operation("apply"), archive: operation("archive") });
}
function parsePresetBytes(bytes: Buffer): Record<string, any> {
  const doc = parseDocument(new TextDecoder("utf-8", { fatal: true }).decode(bytes), { uniqueKeys: true });
  if (doc.errors.length) throw doc.errors[0];
  visit(doc, { Alias() { throw new Error("Preset YAML aliases are unsupported"); } });
  const value = doc.toJS();
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Preset/schema requires a mapping");
  return value;
}
function folderTree(root: string): { path: string; bytes: Buffer }[] {
  let total = 0;
  const files: { path: string; bytes: Buffer }[] = [];
  const walk = (directory: string, prefix: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      safeContextPath(path);
      const absolute = join(directory, entry.name), stat = lstatSync(absolute);
      if (stat.isSymbolicLink()) throw new Error("Preset collection cannot contain symlinks");
      if (stat.isDirectory()) walk(absolute, path);
      else if (stat.isFile() && stat.size <= 1024 * 1024 && (total += stat.size) <= 16 * 1024 * 1024 && files.length < 2048) files.push({ path, bytes: boundedFile(absolute) });
      else throw new Error("Preset collection requires bounded regular files");
    }
  };
  // Check ancestors too: a symlinked collection must not redirect trusted reads.
  for (let path = resolve(root); ; path = dirname(path)) {
    if (lstatSync(path).isSymbolicLink()) throw new Error("Preset collection path contains a symlink");
    if (dirname(path) === path) break;
  }
  walk(root, ""); return files;
}
function collectionReader(cwd: string, config: string, link: PresetLink, repositories?: Readonly<Record<string,string>>) {
  if (link.repo) {
    const root = repositories?.[link.repo];
    if (!root) throw new Error("Preset Git source is unverified; provide --preset-map FILE mapping its repository identity to a local clone with the pinned commit");
    assertRepositoryIdentity({ root, repository: link.repo });
    if (git(root, "rev-parse", `${link.sha}^{commit}`) !== link.sha) throw new Error("Preset source pinned commit is missing; fetch it explicitly before rechecking");
    const retained = new Map<string, Buffer>(); let total = 0;
    const retain = (entry: ReturnType<typeof committedTreeEntries>[number]) => {
      safeContextPath(entry.path);
      if (entry.type !== "blob" || !["100644", "100755"].includes(entry.mode)) throw new Error("Verified preset source file is missing or not regular");
      if (retained.has(entry.path)) return retained.get(entry.path)!;
      if (retained.size >= 2048) throw new Error("Selected preset inventory exceeds 2048 files");
      const bytes = committedBlob({ root, object: entry.object });
      if (bytes.length > 1024 * 1024 || total + bytes.length > 16 * 1024 * 1024) throw new Error("Selected preset content exceeds bounded file/aggregate limits");
      total += bytes.length; retained.set(entry.path, bytes); return bytes;
    };
    return { file: (path: string) => { safeContextPath(path); const entry = committedTreeEntries(root, link.sha!, path).find(entry => entry.path === path); if (!entry) throw new Error("Verified preset source file is missing"); return retain(entry); },
      tree: (path: string) => { const entries = committedTreeEntries(root, link.sha!, path); if (entries.length + retained.size > 2048) throw new Error("Selected preset inventory exceeds 2048 files"); return entries.map(entry => ({ path: entry.path, bytes: retain(entry) })); } };
  }
  const root = resolve(dirname(config), link.path!);
  return { file: (path: string) => { safeContextPath(path); return boundedFile(join(root, path)); },
    tree: (path: string) => { safeContextPath(path); const directory = join(root, path); return existsSync(directory) ? folderTree(directory).map(file => ({ path: `${path}/${file.path}`, bytes: file.bytes })) : []; } };
}
function validateInstructionProject(raw: Record<string, any>, cwd: string, change: string) {
  if (raw.root === undefined || raw.root !== undefined && (!raw.root || typeof raw.root.path !== "string" || !isAbsolute(raw.root.path) || !samePath(raw.root.path, cwd)) ||
      raw.changeName !== undefined && raw.changeName !== change ||
      raw.planningHome !== undefined && (!raw.planningHome || typeof raw.planningHome.root !== "string" || !isAbsolute(raw.planningHome.root) || !samePath(raw.planningHome.root, cwd)) ||
      raw.changeDir !== undefined && (typeof raw.changeDir !== "string" || !samePath(resolve(cwd, raw.changeDir), join(cwd, "openspec/changes", change))) ||
      raw.changeRoot !== undefined && (typeof raw.changeRoot !== "string" || !samePath(resolve(cwd, raw.changeRoot), join(cwd, "openspec/changes", change)))) throw new Error("OpenSpec instruction root/project/change selection is redirected or ambiguous");
}
/** Selected committed sources join the offline Git inventory; external folders remain digest-only. */
export function selectedPresetFiles(cwd: string, change: string): string[] {
  try {
    const project = presetProject(cwd, change), name = project.metadata.preset;
    if (typeof name !== "string") return [];
    const link = presetLinks(project.config.presets).find(link => link.use.includes(name));
    if (!link?.path) return [];
    const root = resolve(dirname(project.path), link.path), prefix = relative(cwd, root).split(sep).join("/");
    if (!prefix || prefix === ".." || prefix.startsWith("../") || isAbsolute(prefix)) return [];
    safeContextPath(prefix);
    const source = readPresetYaml(join(root, "presets", `${name}.yaml`));
    const files = [`presets/${name}.yaml`, ...(typeof source.schema === "string" && !/[\\/:]/.test(source.schema) && ![".", ".."].includes(source.schema) && existsSync(join(root, "schemas", source.schema)) ? folderTree(join(root, "schemas", source.schema)).map(file => `schemas/${source.schema}/${file.path}`) : [])];
    return files.map(path => `${prefix}/${safeContextPath(path)}`).sort();
  } catch { return []; } // Passive legacy reads remain available; explicit resolution supplies diagnostics.
}

/** Git-only/local observation for publication guards; never invokes OpenSpec or providers. */
export function instructionInputsIdentity(cwd: string, change: string, repositories?: Readonly<Record<string,string>>): string {
  const project = presetProject(cwd, change), links = presetLinks(project.config.presets);
  if (project.config.lifecycle === undefined && project.config.presets === undefined && project.metadata.preset === undefined) return instructionDigest(["legacy"]);
  const name = project.metadata.preset;
  const index = name === undefined ? -1 : links.findIndex(link => link.use.includes(name));
  if (name !== undefined && index < 0) throw new Error("Selected preset is no longer linked; renew approval");
  const reader = index < 0 ? undefined : collectionReader(cwd, project.path, links[index], repositories);
  const selected = reader ? reader.file(`presets/${name}.yaml`) : undefined;
  const schema = selected ? parsePresetBytes(selected).schema : undefined;
  return instructionDigest([project.config, project.metadata, selected?.toString("base64") ?? null,
    reader ? reader.tree(`schemas/${schema}`).map(file => [file.path, file.bytes.toString("base64")]).sort() : []]);
}
export function portablePresetPaths(cwd: string): string[] {
  const project = presetProject(cwd);
  return presetLinks(project.config.presets).flatMap(link => {
    if (!link.path) return [];
    if (isAbsolute(link.path) || /^[A-Za-z]:[\\/]|^\\\\/.test(link.path)) throw new Error("Portable preset folder links must be relative to config.yaml");
    const root = resolve(dirname(project.path), link.path), path = relative(cwd, root).split(sep).join("/");
    if (!path || path === ".." || path.startsWith("../") || isAbsolute(path)) throw new Error("Portable preset folder must be contained in the selected project; commit a contained collection or link pinned Git");
    safeContextPath(path); folderTree(root);
    return [path];
  });
}

/** Validate captured declarations without resolving links or invoking OpenSpec. */
export function assertPinnedInstructionDeclarations(files: { path: string; content: string }[], openspecRoot: string, change: string, instructions?: InstructionSnapshot) {
  const read = (path: string) => {
    const file = files.find(file => file.path === path);
    if (!file) return {};
    try { return parse(file.content, { uniqueKeys: true }) ?? {}; }
    catch (error) { if (/^(?:presets|preset|"presets"|"preset"|'presets'|'preset')\s*:/m.test(file.content)) throw error; return {}; }
  };
  const config = read(`${openspecRoot}/config.yaml`), metadata = read(`${openspecRoot}/changes/${change}/.openspec.yaml`);
  if (config.lifecycle === undefined && config.presets === undefined && metadata.preset === undefined) return;
  for (const path of [`${openspecRoot}/config.yaml`, `${openspecRoot}/changes/${change}/.openspec.yaml`]) { const file = files.find(file => file.path === path); if (file) parsePresetBytes(Buffer.from(file.content)); }
  if (!instructions) throw new Error("Preset declarations require a verified instruction snapshot; renew coordinator approval");
  if (metadata.preset !== instructions.preset?.name) throw new Error("Pinned change preset differs from approved instruction snapshot");
  const links = presetLinks(config.presets);
  if (instructions.preset) {
    const index = links.findIndex(link => link.use.includes(instructions.preset!.name));
    const link = links[index];
    if (!link || (link.repo ? instructions.preset.source !== "git" || link.repo !== instructions.preset.sourceId || link.sha !== instructions.preset.sha : instructions.preset.source !== "folder" || instructions.preset.sourceId !== `collection:${index}`)) throw new Error("Pinned source differs from approved instruction provenance");
  } else if ((metadata.schema ?? config.schema) !== instructions.schema) throw new Error("Pinned schema differs from instruction snapshot");
}

/** Offline identity for settings previews, including presets not yet selected by a change. */
export function settingsPresetSources(cwd: string, repositories?: Readonly<Record<string, string>>) {
  const project = presetProject(cwd);
  let total = 0;
  return presetLinks(project.config.presets).flatMap(link => {
    const reader = collectionReader(cwd, project.path, link, repositories);
    return link.use.map(name => {
      const bytes = reader.file(`presets/${name}.yaml`);
      total += bytes.length;
      if (total > 16 * 1024 * 1024) throw Error("Linked presets exceed settings inspection limit");
      const config = parsePresetBytes(bytes);
      if (typeof config.schema !== "string" || !identifier.test(config.schema)) throw Error("Invalid linked preset schema");
      const files = reader.tree(`schemas/${config.schema}`);
      total += files.reduce((sum, file) => sum + file.bytes.length, 0);
      if (total > 16 * 1024 * 1024) throw Error("Linked schemas exceed settings inspection limit");
      return { name, config, digest: instructionDigest([bytes.toString("base64"), files.map(f => [f.path, f.bytes.toString("base64")]).sort()]) };
    });
  });
}
