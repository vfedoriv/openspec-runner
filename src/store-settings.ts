import { settingsPresetSources, presetProject, presetLinks, readPresetYaml } from "./openspec-presets.js";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { resolve, relative, dirname } from "node:path";
import { parseDocument, visit } from "yaml";
import { CoordinationStore, decodeManifest, type FeatureManifest } from "./coordination-state.js";
import { storeId, unredirectedStorePath } from "./planning-source.js";
import { initExecution, loadPlan, configFrom, tasksFrom } from "./plan.js";
import { storeProjectRoot, storeSetupCommand } from "./store-setup.js";
import { safeContextPath } from "./openspec-context.js";
import { attempt, git, gitRaw, repository } from "./system.js";
import { validateLifecycleCandidate, openSpecSettingsPatch, readOpenSpecSettingsCapabilities, validateOpenSpecSettings } from "./openspec-settings.js";
import { editExecutionSettings } from "./execution-settings.js";
import { editCoordinationSettings } from "./coordination-settings.js";
import { metadataSettingsPatch, runnerSettingsPatch } from "./settings-document.js";
import { observeStoreSettings } from "./store-settings-guards.js";
import { withStoreSettingsMutation } from "./store-settings-mutation.js";
import { replaceBytes, publishExclusive } from "./platform-files.js";
import type { SettingsDocument, SettingsKind, SettingsPatch, SettingsPreview, SettingsReference, SettingsSelection, SettingsTarget } from "./settings-types.js";

import { machineMapSource, parseMachineMap, resolveMachineMap } from "./repository-map.js";
import { observeStoreGit, observeStoreRegistration } from "./store-connections.js";

import { samePath } from "./platform-paths.js";
import { readModelPolicySettings, editModelPolicySettings } from "./model-policy-settings.js";
import { planningSource } from "./settings-files.js";
import { validatePlanningSupplementPath } from "./planning-supplement-path.js";

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const aliasKey = (value: string) => value.normalize("NFC").toLowerCase();

function selectionFrom(value: SettingsSelection): SettingsSelection {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype)
    throw new Error("Invalid settings selection");
  const fields = ["storeRoot", "componentId", "featureId", "change", "mapPath", "agent"];
  for (const key of Object.keys(value)) if (!fields.includes(key)) throw new Error(`Unknown settings selection field: ${key}`);
  if (typeof value.storeRoot !== "string" || !value.storeRoot.trim()) throw new Error("Settings require a Store checkout path");
  for (const key of ["componentId", "featureId", "change", "agent"] as const) if (value[key] !== undefined) storeId(value[key]);
  if (value.mapPath !== undefined && (typeof value.mapPath !== "string" || !value.mapPath.trim())) throw new Error("Invalid settings map path");
  return { ...value, storeRoot: storeProjectRoot(value.storeRoot), ...(value.mapPath ? { mapPath: resolve(value.mapPath) } : {}) };
}

/** Local committed declarations supplement filesystem discovery; they never grant edit authority. */
function manifests(root: string): FeatureManifest[] {
  // A new Git checkout has no HEAD yet.
  const head = attempt(() => git(root, "rev-parse", "--verify", "--quiet", "HEAD"));
  const branches = new Map(git(root, "for-each-ref", "--format=%(refname)%00%(objectname)", "refs/heads").split("\n").filter(Boolean).map(line => {
    const [ref, revision] = line.split("\0"); return [ref, revision] as const;
  }));
  const revisions = new Set([...branches.values(), ...(head ? [head] : [])]);
  const candidates = new Map<string, Set<string>>(), current = new Map<string, FeatureManifest>(), blobs = new Map<string, FeatureManifest>();
  // Branch tips locate declarations; ancestors and stale side-branch contents never supply project references.
  for (const revision of revisions) {
    for (const entry of gitRaw(root, "ls-tree", "-r", "-z", revision, "--", "runner/features").split("\0").filter(Boolean)) {
      const match = /^(\d+) (\w+) ([a-f0-9]+)\trunner\/features\/([^/]+)\/manifest\.yaml$/.exec(entry);
      if (!match) continue;
      storeId(match[4]);
      if (!["100644", "100755"].includes(match[1]) || match[2] !== "blob") throw new Error("Committed settings manifest must be a regular file");
      let manifest = blobs.get(match[3]);
      if (!manifest) { manifest = decodeManifest({ value: gitRaw(root, "cat-file", "blob", match[3]) }); blobs.set(match[3], manifest); }
      if (manifest.featureId !== match[4]) throw new Error("Manifest feature identity differs from its committed path");
      current.set(`${revision}:${manifest.featureId}`, manifest);
      const declared = candidates.get(manifest.featureId) ?? new Set<string>();
      declared.add(manifest.coordinationBranch); candidates.set(manifest.featureId, declared);
    }
  }
  const result: FeatureManifest[] = [];
  for (const [featureId, declared] of candidates) {
    if (declared.size !== 1) throw new Error(`Conflicting current coordination branch declarations for feature ${featureId}`);
    const branch = [...declared][0], revision = branches.get(`refs/heads/${branch}`);
    if (!revision) throw new Error(`Missing local coordination branch ${branch} for feature ${featureId}`);
    const manifest = current.get(`${revision}:${featureId}`);
    if (!manifest || manifest.coordinationBranch !== branch) throw new Error(`Missing or conflicting current manifest on coordination branch ${branch} for feature ${featureId}`);
    result.push(manifest);
  }
  return result;
}

/** Canonical branch-tip manifests, with the same authority resolution as settings discovery. */
export function readCanonicalStoreSettingsManifests(root: string): FeatureManifest[] {
  return manifests(storeProjectRoot(root));
}

function documentAt(target: SettingsTarget): SettingsDocument {
  const result: SettingsDocument = { target, explicit: undefined, effective: undefined, sourceDigest: "", errors: [] };
  try {
    if (target.kind === "machine-map") {
      const { bytes } = machineMapSource(target.path);
      result.sourceDigest = createHash("sha256").update(bytes ?? Buffer.alloc(0)).digest("hex");
      result.explicit = bytes ? parseMachineMap(bytes) : {};
      result.effective = Object.fromEntries(Object.entries(result.explicit as Record<string, string>).map(([id, path]) => {
        try { return [id, resolveMachineMap({ [id]: path }, target.path)[id]]; }
        catch (error) { return [id, `Unresolved: ${message(error)}`]; }
      }));
      return result;
    }
    unredirectedStorePath(target.selection.storeRoot, relative(target.selection.storeRoot, target.path));
    const stat = lstatSync(target.path, { throwIfNoEntry: false });
    if (!stat) throw new Error(`Settings file is missing: ${target.path}${target.reason ? `. ${target.reason}` : ""}`);
    if (!stat.isFile() || stat.nlink > 1 || stat.size > 1024 * 1024) throw new Error("Settings require a regular file no larger than 1 MiB");
    const bytes = planningSource(target.path)!;
    result.sourceDigest = createHash("sha256").update(bytes).digest("hex");
    const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    if (target.kind === "planning-rules") {
      result.explicit = content; result.effective = content;
      return result;
    }
    const document = parseDocument(content, { uniqueKeys: true });
    if (document.errors.length) throw new Error(document.errors.map(error => error.message).join("; "));
    visit(document, { Alias() { throw new Error("Settings YAML aliases are unsupported"); } });
    result.explicit = document.toJS();
    result.effective = target.kind === "runner" ? configFrom(result.explicit) : target.kind === "openspec" ? validateOpenSpecSettings(result.explicit, (() => {
      const project = presetProject(dirname(dirname(target.path))), link = presetLinks(project.config.presets)[0];
      const schema = link?.path ? readPresetYaml(resolve(dirname(project.path), link.path, "presets", `${link.use[0]}.yaml`)).schema : undefined;
      return schema ? { schemas: [schema, project.config.schema].filter(Boolean), reasons: [], verifiedPresetSchema: schema } : undefined;
    })()) : target.kind === "coordination" ? decodeManifest({ value: result.explicit }) : result.explicit;
  } catch (error) { result.errors.push(message(error)); }
  return result;
}

/** Read only: no upstream OpenSpec, hooks, initialization, locks or lifecycle calls. */
export function discoverStoreSettings(input: SettingsSelection): SettingsTarget[] {
  const selection = selectionFrom(input), root = selection.storeRoot;
  const projects = new Map<string, { componentId?: string; references: SettingsReference[] }>([["", { references: [] }]]);
  const spellings = new Map<string, string>(), canonical = new Map<string, string>();
  const addProject = (id: string) => {
    storeId(id);
    const key = aliasKey(id), previous = spellings.get(key);
    if (previous && previous !== id) throw new Error(`Case alias in Store component projects: ${previous} and ${id}`);
    spellings.set(key, id);
    const path = unredirectedStorePath(root, "components", id, "openspec");
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error(`Component OpenSpec project must be a directory: ${path}`);
    if (stat) {
      const resolved = aliasKey(realpathSync(path)), other = canonical.get(resolved);
      if (other && other !== id) throw new Error(`Canonical alias in Store component projects: ${other} and ${id}`);
      canonical.set(resolved, id);
    }
    if (!projects.has(id)) projects.set(id, { componentId: id, references: [] });
  };
  const components = unredirectedStorePath(root, "components");
  if (lstatSync(components, { throwIfNoEntry: false })) {
    for (const entry of readdirSync(components, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink()) throw new Error(`Redirected Store component path contains a symlink: ${entry.name}`);
      if (entry.isDirectory()) {
        // Validate directory IDs even when an incomplete project has no openspec directory.
        storeId(entry.name);
        if (lstatSync(unredirectedStorePath(root, "components", entry.name, "openspec"), { throwIfNoEntry: false })) addProject(entry.name);
      }
    }
  }
  const declarations = manifests(root);
  for (const manifest of declarations) {
    const shared = projects.get("")!;
    shared.references.push({ featureId: manifest.featureId, change: manifest.sharedChange });
    if (manifest.version !== 2) continue;
    for (const [componentId, component] of Object.entries(manifest.components)) {
      const match = /^components\/([^/]+)\/openspec$/.exec(component.planning.openspecRoot);
      if (!match) throw new Error("Settings component planning path must be components/<id>/openspec");
      addProject(match[1]);
      projects.get(match[1])!.references.push({ featureId: manifest.featureId, componentId, change: component.change });
    }
  }
  if (selection.componentId) {
    const actual = spellings.get(aliasKey(selection.componentId));
    if (actual && actual !== selection.componentId) throw new Error(`Case alias in component selector: ${selection.componentId}; use ${actual}`);
    if (!projects.has(selection.componentId)) throw new Error(`Unknown Store component project: ${selection.componentId}`);
  }
  const targets: SettingsTarget[] = [];
  const add = (kind: SettingsKind, path: string, scope: SettingsSelection, references: SettingsReference[]) => {
    const target: SettingsTarget = { id: `${kind}:${relative(root, path).replaceAll("\\", "/")}${kind === "planning-rules" ? `:${scope.agent}` : ""}`, kind, selection: scope, path, editable: false, references };
    if (kind === "runner") {
      target.reason = `Initialize separately: ${storeSetupCommand(root)}`;
      const document = documentAt(target);
      if (!document.errors.length) { target.editable = true; delete target.reason; }
      else if (lstatSync(path, { throwIfNoEntry: false })) target.reason = document.errors.join("; ");
    } else if (kind === "openspec") {
      const yaml = lstatSync(resolve(dirname(path), "config.yaml"), { throwIfNoEntry: false });
      const yml = lstatSync(resolve(dirname(path), "config.yml"), { throwIfNoEntry: false });
      if (yml) target.reason = yaml ? "Ambiguous config.yaml and config.yml; normalize to config.yaml separately" : "config.yml is read-only; normalize to config.yaml separately to retain runner fingerprints";
      else if (!yaml) { target.editable = true; target.reason = "New config requires an explicit schema; OpenSpec capabilities checked on open"; }
      else { const document = documentAt(target); target.editable = !document.errors.length; target.reason = document.errors.join("; ") || undefined; }
    } else if (kind === "planning-rules") {
      const document = documentAt(target); target.editable = !document.errors.length; target.reason = document.errors.join("; ") || undefined;
    } else if (kind === "execution") { target.editable = true; }
    else if (kind === "coordination") {
      const document = documentAt(target);
      target.editable = !document.errors.length;
      target.reason = document.errors.length ? `Missing or invalid manifest; initialize separately: openspec-runner coordination init ${scope.featureId} --store "${root}" --map MAP.json --file MANIFEST.yaml --expected-head HEAD --operation OPERATION --json. Supply shared Store/change, explicit component repositories/planning/roles, mappings and verification. ${document.errors.join("; ")}` : undefined;
    } else if (kind === "metadata" || kind === "machine-map") {
      const document = documentAt(target);
      target.editable = !document.errors.length; target.reason = document.errors.join("; ") || undefined;
      if (kind === "metadata" && target.editable) {
        try { metadataSettingsPatch(planningSource(path)!, { changes: [{ path: ["remote"], remove: true }] }); }
        catch (error) { target.editable = false; target.reason = message(error); }
      }
      if (kind === "machine-map") {
        const local = relative(root, path).replaceAll("\\", "/");
        if (!/\.json$/i.test(path) || /^(?:runner|openspec|components|\.git|\.openspec-store|\.openspec-runner)(?:\/|$)/i.test(local)) {
          target.editable = false; target.reason = "Select an explicit machine-local .json map outside portable planning and runtime paths";
        }
      }
    }
    targets.push(target);
    return target;
  };
  for (const [id, project] of projects) {
    if (selection.componentId && id !== selection.componentId) continue;
    const references = [...new Map(project.references.map(reference => [JSON.stringify(reference), reference])).values()].sort((a, b) => a.featureId.localeCompare(b.featureId) || a.change.localeCompare(b.change));
    if (selection.featureId && !references.some(reference => reference.featureId === selection.featureId)) continue;
    const scope: SettingsSelection = { ...selection, componentId: project.componentId };
    const openspec = project.componentId ? ["components", project.componentId, "openspec"] : ["openspec"];
    const runner = add("runner", unredirectedStorePath(root, ...openspec, "runner.yaml"), scope, references);
    const policy = add("model-policy", unredirectedStorePath(root, ...openspec, "model-policy.yaml"), scope, references);
    policy.editable = runner.editable;
    policy.reason = runner.reason;
    const yaml = unredirectedStorePath(root, ...openspec, "config.yaml"), yml = unredirectedStorePath(root, ...openspec, "config.yml");
    add("openspec", !lstatSync(yaml, { throwIfNoEntry: false }) && lstatSync(yml, { throwIfNoEntry: false }) ? yml : yaml, scope, references);
    if (runner.editable) {
      const config = configFrom(documentAt(runner).explicit);
      for (const [agent, configAgent] of Object.entries(config.agents)) {
        if (!configAgent.planningRules || (selection.agent && selection.agent !== agent)) continue;
        safeContextPath(configAgent.planningRules);
        const projectRoot = project.componentId ? unredirectedStorePath(root, "components", project.componentId) : root;
        let supplement = resolve(projectRoot, configAgent.planningRules), pathError: string | undefined;
        try { validatePlanningSupplementPath(configAgent.planningRules, projectRoot); supplement = unredirectedStorePath(projectRoot, configAgent.planningRules); } catch (error) { pathError = message(error); }
        const item = add("planning-rules", supplement, { ...scope, agent }, references);
        if (pathError) { item.editable = false; item.reason = pathError; }
      }
    }
    const changesRoot = unredirectedStorePath(root, ...openspec, "changes");
    const names = new Map<string, string>();
    if (lstatSync(changesRoot, { throwIfNoEntry: false })) for (const entry of readdirSync(changesRoot, { withFileTypes: true })) {
      if (entry.name === "archive") continue;
      if (entry.isSymbolicLink()) throw new Error("Redirected Store change directory");
      if (!entry.isDirectory()) continue;
      storeId(entry.name); unredirectedStorePath(root, ...openspec, "changes", entry.name);
      const key = aliasKey(entry.name), previous = names.get(key);
      if (previous && previous !== entry.name) throw new Error(`Case alias in Store changes: ${previous} and ${entry.name}`);
      names.set(key, entry.name);
    }
    if (selection.change) {
      const actual = names.get(aliasKey(selection.change));
      if (actual && actual !== selection.change) throw new Error(`Case alias in change selector; use ${actual}`);
    }
    for (const change of selection.change ? [selection.change] : [...names.values()].sort())
      add("execution", unredirectedStorePath(root, ...openspec, "changes", change, "execution.yaml"), { ...scope, change }, references.filter(reference => reference.change === change));
  }
  add("metadata", unredirectedStorePath(root, ".openspec-store", "store.yaml"), selection, []);
  for (const featureId of selection.featureId ? [selection.featureId] : declarations.map(manifest => manifest.featureId)) {
    const manifest = declarations.find(manifest => manifest.featureId === featureId);
    const componentIds = Object.keys(manifest?.components ?? {});
    const references = manifest ? declarations.flatMap(feature => Object.entries(feature.components).filter(([id]) => feature.featureId === featureId || feature.version === 2 && manifest.version === 2 && componentIds.includes(id)).map(([componentId, component]) => ({ featureId: feature.featureId, componentId, change: component.change }))) : [];
    add("coordination", unredirectedStorePath(root, "runner", "features", featureId, "manifest.yaml"), { ...selection, componentId: undefined, change: undefined, featureId }, references);
  }
  if (selection.mapPath) add("machine-map", selection.mapPath, selection, []);
  return targets;
}

export function readStoreSettings(target: SettingsTarget): SettingsDocument {
  if (!target || typeof target.id !== "string" || typeof target.kind !== "string") throw new Error("Invalid settings target");
  const resolved = discoverStoreSettings(target.selection).find(candidate => candidate.id === target.id && candidate.kind === target.kind);
  if (!resolved) throw new Error("Settings target no longer exists in the selected Store scope");
  if (resolved.kind === "model-policy") {
    const document = readModelPolicySettings({ kind: "store", storeRoot: resolved.selection.storeRoot, componentId: resolved.selection.componentId });
    return { ...document, target: resolved };
  }
  if (resolved.kind === "coordination") {
    const result = documentAt(resolved);
    if (result.errors.length) return result;
    try {
      const root = resolved.selection.storeRoot, manifest = result.effective as FeatureManifest, store = new CoordinationStore({ root, featureId: manifest.featureId });
      const revision = git(root, "rev-parse", `refs/heads/${manifest.coordinationBranch}^{commit}`), snapshot = store.readSnapshot({ revision });
      store.status({ revision });
      const componentTaskIds = manifest.version === 2 ? Object.fromEntries(Object.entries(manifest.components).map(([id, c]) => [id, tasksFrom(gitRaw(root, "show", `${revision}:${c.planning.openspecRoot}/changes/${c.change}/tasks.md`)).map(task => task.id)])) : {};
      result.effective = { ...manifest, settingsEvidence: { componentTaskIds, frozenDeliveryBranches: Object.keys(manifest.components).filter(id => snapshot.records.some(record => record.kind === "event" && (record.type === "merged" && record.componentId === id || record.type.startsWith("archive-")))), structuralReason: "Identity, membership and completion policy are read-only; existing history and imported pins remain immutable" } };
    } catch (error) { result.errors.push(message(error)); }
    return result;
  }
  if (resolved.kind === "execution") {
    const result = documentAt(resolved), project = storeProjectRoot(resolved.selection.storeRoot, resolved.selection.componentId);
    try {
      if (lstatSync(resolved.path, { throwIfNoEntry: false }) && result.errors.length) return result;
      const source = lstatSync(resolved.path, { throwIfNoEntry: false }) ? planningSource(resolved.path)!.toString("utf8") : initExecution(project, resolved.selection.change!, { dryRun: true }).yaml;
      const plan = loadPlan(project, resolved.selection.change!, source);
      result.explicit = parseDocument(source).toJS(); result.effective = { ...result.explicit as object, agent: plan.agent, defaultAgent: plan.config.defaultAgent, tasks: plan.assignments }; result.errors = [];
    } catch (error) { result.errors.push(message(error)); }
    return result;
  }
  return documentAt(resolved);
}

/** Pointer evidence is intrinsic; the optional in-process closure can only add evidence. */
export function editStoreSettings(target: SettingsTarget, patch: SettingsPatch, confirm?: string, publicationEvidence: () => unknown = () => null): SettingsPreview {
  if (target.kind === "model-policy") {
    const resolved = discoverStoreSettings(target.selection).find(candidate => candidate.id === target.id && candidate.kind === "model-policy");
    if (!resolved?.editable) throw new Error(resolved?.reason ?? "Canonical Store policy unavailable");
    const result = editModelPolicySettings({ selection: { kind: "store", storeRoot: resolved.selection.storeRoot, componentId: resolved.selection.componentId }, patch, confirm });
    return { ...result, target: resolved };
  }
  if (target.kind === "metadata" || target.kind === "machine-map") return editConnectionSettings(target, patch, confirm);
  if (target.kind === "coordination") return editCoordinationSettings(target.selection, patch, confirm, publicationEvidence);
  if (target.kind === "execution") {
    const resolved = discoverStoreSettings(target.selection).find(candidate => candidate.id === target.id && candidate.kind === "execution");
    if (!resolved?.editable) throw new Error("Execution settings unavailable");
    const input = patch;
    const result = editExecutionSettings(resolved.selection.change!, input, confirm, resolved.selection.storeRoot, storeProjectRoot(resolved.selection.storeRoot, resolved.selection.componentId));
    const observed = observeStoreSettings(resolved);
    return { target: resolved, token: result.token, diff: result.diff, changes: result.changes.length ? patch.changes : [], impacts: observed.impacts, nextSteps: [...observed.warnings, ...result.nextSteps], applied: result.applied };
  }
  const edit = (): SettingsPreview => {
    const resolved = discoverStoreSettings(target.selection).find(candidate => candidate.id === target.id && candidate.kind === target.kind);
    if (!resolved || resolved.kind !== "runner" || !resolved.editable) throw new Error(resolved?.reason ?? "Runner settings target is unavailable");
    const bytes = planningSource(resolved.path)!, parsed = runnerSettingsPatch(bytes, patch);
    const pointerEvidence = () => patch.changes.filter(change => change.path.length === 3 && change.path[0] === "agents" && change.path[2] === "planningRules" && !change.remove).map(change => {
      const project = storeProjectRoot(resolved.selection.storeRoot, resolved.selection.componentId);
      const path = validatePlanningSupplementPath(change.value as string, project);
      const content = planningSource(unredirectedStorePath(project, path));
      if (content === null) throw new Error("Planning supplement is missing; create it separately before saving its pointer");
      return [change.path[1], path, content.toString("base64")];
    });
    const observed = observeStoreSettings(resolved, parsed.effective), evidence = publicationEvidence(), intrinsic = pointerEvidence();
    const token = createHash("sha256").update(JSON.stringify([resolved, bytes.toString("base64"), patch, parsed.next, observed, intrinsic, evidence])).digest("hex");
    if (confirm !== undefined) {
      if (confirm !== token) throw new Error("Settings preview is stale; review again");
      if (observed.pending.length || observed.impacts.some(impact => impact.blockers.length)) throw new Error("Settings save blocked by active assignments, uncertain workers or pending operations");
      // External editors do not share this guard. Recheck exact bytes at publication.
      unredirectedStorePath(resolved.selection.storeRoot, relative(resolved.selection.storeRoot, resolved.path));
      if (!planningSource(resolved.path)?.equals(bytes)) throw new Error("Settings preview is stale; source bytes changed");
      const freshTarget = discoverStoreSettings(target.selection).find(candidate => candidate.id === resolved.id && candidate.kind === resolved.kind);
      if (!freshTarget || JSON.stringify(freshTarget) !== JSON.stringify(resolved) || JSON.stringify(observeStoreSettings(freshTarget, parsed.effective)) !== JSON.stringify(observed) || JSON.stringify(pointerEvidence()) !== JSON.stringify(intrinsic) || JSON.stringify(publicationEvidence()) !== JSON.stringify(evidence))
        throw new Error("Settings preview is stale; Store authority changed before publication");
      if (parsed.changes.length) replaceBytes(resolved.path, parsed.nextBytes);
    }
    return { target: resolved, token, changes: parsed.changes,
      diff: parsed.diff,
      impacts: observed.impacts, nextSteps: [...observed.warnings, ...(parsed.changes.length ? ["Review and commit runner.yaml", "Renew approval for affected features; existing attempts retain pinned settings", "Manual editors do not share the runner lock; refresh previews after external edits"] : [])],
      applied: confirm !== undefined && parsed.changes.length > 0 };
  };
  return confirm === undefined ? edit() : withStoreSettingsMutation(target.selection.storeRoot, edit);
}

/** Upstream subprocess preparation is intentionally outside the short mutation guard.
 * No prepared capability payload is accepted from callers or serialized UI input. */
export async function readUpstreamStoreSettings(target: SettingsTarget): Promise<SettingsDocument> {
  const document = readStoreSettings(target);
  if (!["openspec", "planning-rules"].includes(document.target.kind)) throw new Error("Choose an upstream settings target");
  const capabilities = await readOpenSpecSettingsCapabilities(storeProjectRoot(target.selection.storeRoot, target.selection.componentId));
  if (document.target.kind === "openspec" && !lstatSync(document.target.path, { throwIfNoEntry: false }) && document.target.editable) {
    document.errors = []; document.explicit = {}; document.effective = {};
  }
  if (capabilities.reasons.length) {
    document.target = { ...document.target, editable: false, reason: capabilities.reasons.join("; ") };
    document.errors.push(...capabilities.reasons);
  }
  if (document.target.kind === "openspec" && document.explicit && Object.keys(document.explicit as object).length && !document.errors.length) {
    try { validateOpenSpecSettings(document.explicit, capabilities); } catch (error) { document.errors.push(message(error)); document.target = { ...document.target, editable: false, reason: message(error) }; }
  }
  return { ...document, capabilities };
}
export async function editUpstreamStoreSettings(target: SettingsTarget, patch: SettingsPatch, confirm?: string, repositories?: Record<string, string>): Promise<SettingsPreview> {
  const project = storeProjectRoot(target.selection.storeRoot, target.selection.componentId);
  const preparedTarget = discoverStoreSettings(target.selection).find(candidate => candidate.id === target.id && candidate.kind === target.kind);
  if (!preparedTarget || !preparedTarget.editable) throw new Error(preparedTarget?.reason ?? "Upstream settings unavailable");
  const preparationIdentity = () => [preparedTarget.path, ...["config.yaml", "config.yml", "runner.yaml"].map(file => resolve(project, "openspec", file))].map(path => {
    unredirectedStorePath(project, relative(project, path));
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return [path, null];
    if (!stat.isFile() || stat.nlink > 1 || stat.size > 1024 * 1024) throw new Error("Settings require an ordinary file at most 1 MiB");
    return [path, planningSource(path)?.toString("base64") ?? null];
  });
  const presets = () => preparedTarget.kind === "openspec" ? settingsPresetSources(project, repositories) : [];
  const sources = presets();
  const presetIdentity = (items: typeof sources) => items.map(({ name, digest }) => [name, digest]);
  const preparedIdentity = JSON.stringify([preparationIdentity(), presetIdentity(sources)]);
  const capabilities = await readOpenSpecSettingsCapabilities(project);
  if (capabilities.reasons.length) throw new Error(capabilities.reasons.join("; "));
  let validated: string | undefined;
  if (preparedTarget.kind === "openspec") {
    const candidate = openSpecSettingsPatch(planningSource(preparedTarget.path) ?? Buffer.alloc(0), patch, capabilities);
    validated = candidate.next;
    validateLifecycleCandidate(candidate.effective, sources.map(source => source.config));
  }
  const checkPrepared = () => JSON.stringify([preparationIdentity(), presetIdentity(presets())]) === preparedIdentity;
  const edit = (): SettingsPreview => {
    if (!checkPrepared()) throw new Error("Settings preview is stale; source changed during capability preparation");
    const resolved = discoverStoreSettings(target.selection).find(candidate => candidate.id === target.id && candidate.kind === target.kind);
    if (JSON.stringify(resolved) !== JSON.stringify(preparedTarget)) throw new Error("Settings preview is stale; selected target changed during preparation");
    if (!resolved || !["openspec", "planning-rules"].includes(resolved.kind) || !resolved.editable) throw new Error(resolved?.reason ?? "Upstream settings unavailable");
    if (resolved.kind === "planning-rules") validatePlanningSupplementPath(relative(project, resolved.path).replaceAll("\\", "/"), project);
    const source = planningSource;
    const identities = () => ["openspec/config.yaml", "openspec/config.yml", "openspec/runner.yaml", ".openspec-store/store.yaml"].map(path => {
      const home = path.startsWith(".openspec-store") ? resolved.selection.storeRoot : project;
      const bytes = source(unredirectedStorePath(home, path)); return [path, bytes?.toString("base64") ?? null];
    });
    const beforeIdentities = identities(), bytes = source(resolved.path);
    const metadata = beforeIdentities.find(item => item[0] === ".openspec-store/store.yaml")?.[1];
    const owner = metadata ? parseDocument(Buffer.from(metadata, "base64").toString()).toJS()?.id : undefined;
    if (resolved.kind === "openspec" && bytes !== null && bytes.length === 0) throw new Error("Existing empty OpenSpec YAML is invalid; restore an explicit schema separately");
    const parsed = resolved.kind === "openspec" ? openSpecSettingsPatch(bytes ?? Buffer.alloc(0), patch, capabilities, owner) : (() => {
      if (!bytes) throw new Error("Configured supplement is missing; create it separately");
      const original = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      if (!patch || Object.keys(patch).some(key => key !== "changes") || !Array.isArray(patch.changes) || patch.changes.length !== 1) throw new Error("Supplement requires one content edit");
      const change = patch.changes[0];
      if (Object.keys(change).some(key => !["path", "value"].includes(key)) || JSON.stringify(change.path) !== '["content"]' || typeof change.value !== "string" || Buffer.byteLength(change.value) > 1024 * 1024 || Buffer.byteLength(JSON.stringify(patch)) > 1024 * 1024) throw new Error("Supplement requires text content at most 1 MiB");
      return { next: change.value, nextBytes: Buffer.from(change.value), changes: original === change.value ? [] : [change], diff: original === change.value ? "" : `- content: ${JSON.stringify(original)}\n+ content: ${JSON.stringify(change.value)}` };
    })();
    if (validated !== undefined && validated !== parsed.next) throw Error("Settings preview is stale; candidate changed");
    const observed = observeStoreSettings(resolved);
    const token = createHash("sha256").update(JSON.stringify([resolved, bytes?.toString("base64") ?? null, beforeIdentities, preparedIdentity, capabilities, patch, parsed.next, observed])).digest("hex");
    if (confirm !== undefined) {
      if (confirm !== token) throw new Error("Settings preview is stale; review again");
      if (observed.pending.length || observed.impacts.some(impact => impact.blockers.length)) throw new Error("Settings save blocked by active assignments or pending operations");
      const fresh = discoverStoreSettings(target.selection).find(candidate => candidate.id === resolved.id && candidate.kind === resolved.kind);
      if (!fresh || !checkPrepared() || JSON.stringify(fresh) !== JSON.stringify(resolved) || JSON.stringify(identities()) !== JSON.stringify(beforeIdentities) || !((source(resolved.path) === null && bytes === null) || source(resolved.path)?.equals(bytes!)) || JSON.stringify(observeStoreSettings(fresh)) !== JSON.stringify(observed)) throw new Error("Settings preview is stale; source or authority changed");
      unredirectedStorePath(project, relative(project, resolved.path));
      if (resolved.kind === "planning-rules") validatePlanningSupplementPath(relative(project, resolved.path).replaceAll("\\", "/"), project);
      if (parsed.changes.length) { if (bytes === null) publishExclusive(resolved.path, parsed.nextBytes); else replaceBytes(resolved.path, parsed.nextBytes); }
    }
    return { target: resolved, token, changes: parsed.changes, diff: parsed.diff, impacts: observed.impacts, nextSteps: [...observed.warnings, ...(capabilities.referenceHealth ?? []), "Review and commit the selected planning file", "Renew affected feature approvals; attempts retain pinned settings", "Saving integration preferences does not generate skills or cloud agent files", "Reference health is locally observed only; no clone or fetch is performed"], applied: confirm !== undefined && parsed.changes.length > 0 };
  };
  return confirm === undefined ? edit() : withStoreSettingsMutation(target.selection.storeRoot, edit);
}

/** Observational machine associations do not alter planning/assignment policy. */
function editConnectionSettings(target: SettingsTarget, patch: SettingsPatch, confirm?: string): SettingsPreview {
  const edit = (): SettingsPreview => {
    const resolved = discoverStoreSettings(target.selection).find(item => item.id === target.id && item.kind === target.kind);
    if (!resolved?.editable) throw new Error(resolved?.reason ?? "Connection settings unavailable");
    const map = resolved.kind === "machine-map";
    const source = () => map ? machineMapSource(resolved.path) : (() => {
      unredirectedStorePath(resolved.selection.storeRoot, relative(resolved.selection.storeRoot, resolved.path));
      const stat = lstatSync(resolved.path);
      if (!stat.isFile() || stat.nlink > 1 || stat.size > 1024 * 1024) throw new Error("Metadata requires an ordinary file at most 1 MiB");
      return { bytes: planningSource(resolved.path)!, identity: [realpathSync(resolved.path), stat.dev, stat.ino] };
    })();
    const before = source();
    let parsed: { next: string; nextBytes: Buffer; changes: SettingsPatch["changes"]; diff: string }, evidence: unknown;
    let recheckEvidence: (() => unknown) | undefined;
    if (map) {
      const value = before.bytes ? parseMachineMap(before.bytes) : {}, next = { ...value };
      if (!patch || Object.getPrototypeOf(patch) !== Object.prototype || Object.keys(patch).some(key => key !== "changes") || !Array.isArray(patch.changes) || !patch.changes.length || Buffer.byteLength(JSON.stringify(patch)) > 1024 * 1024) throw new Error("Map patch requires explicit identity/path rows");
      const seen = new Set<string>(), changes: SettingsPatch["changes"] = [];
      for (const change of patch.changes) {
        if (!change || Object.getPrototypeOf(change) !== Object.prototype || Object.keys(change).some(key => !["path", "value", "remove"].includes(key)) || !Array.isArray(change.path) || change.path.length !== 1 || typeof change.path[0] !== "string" || !change.path[0].trim() || ["__proto__", "prototype", "constructor"].includes(change.path[0]) || Object.hasOwn(change, "value") === Object.hasOwn(change, "remove") || Object.hasOwn(change, "remove") && change.remove !== true || Object.hasOwn(change, "value") && typeof change.value !== "string") throw new Error("Map edits require one safe repository identity and checkout path");
        const id = change.path[0]; if (seen.has(id)) throw new Error("Duplicate machine map edit"); seen.add(id);
        if (change.remove) { if (!Object.hasOwn(next, id)) continue; delete next[id]; }
        else { if (next[id] === change.value) continue; next[id] = change.value as string; }
        changes.push(change);
      }
      const candidate = parseMachineMap(Buffer.from(JSON.stringify(next)));
      const associations = resolveMachineMap(candidate, resolved.path);
      const current = Object.fromEntries(Object.entries(value).map(([id, path]) => { try { return [id, resolveMachineMap({ [id]: path }, resolved.path)[id]]; } catch (error) { return [id, `Unresolved: ${message(error)}`]; } }));
      recheckEvidence = () => ({ current, candidate: Object.entries(resolveMachineMap(candidate, resolved.path)).map(([id, root]) => [id, root, realpathSync(root), lstatSync(root).dev, lstatSync(root).ino, git(root, "config", "--local", "--list")]) });
      evidence = recheckEvidence();
      const newline = before.bytes?.includes(Buffer.from("\r\n")) ? "\r\n" : "\n";
      const nextText = changes.length ? (JSON.stringify(candidate, null, 2) + "\n").replace(/\n/g, newline) : before.bytes?.toString("utf8") ?? "{}\n";
      if (Buffer.byteLength(nextText) > 1024 * 1024) throw new Error("Machine map exceeds 1 MiB");
      parsed = { next: nextText, nextBytes: Buffer.from(nextText), changes, diff: `Existing collector associations: ${JSON.stringify(current)}\nCandidate collector associations: ${JSON.stringify(associations)}\n${changes.map(change => `${change.path[0]}: ${JSON.stringify(value[change.path[0]])} -> ${JSON.stringify(next[change.path[0]])}`).join("\n")}` };
    } else {
      const metadata = metadataSettingsPatch(before.bytes!, patch);
      storeId(metadata.effective.id);
      for (const manifest of manifests(resolved.selection.storeRoot)) if (manifest.storeId !== metadata.effective.id) throw new Error("Store metadata ID differs from selected manifest Store ID");
      evidence = observeStoreRegistration(resolved.selection.storeRoot, metadata.effective.id);
      parsed = metadata;
    }
    const storeIdentity = () => {
      const owner = repository(resolved.selection.storeRoot), path = unredirectedStorePath(owner.root, ".openspec-store", "store.yaml"), stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink > 1 || stat.size > 1024 * 1024)) throw new Error("Unsafe Store identity metadata");
      return [realpathSync(owner.root), realpathSync(owner.common), observeStoreGit(owner.root), stat ? planningSource(path)?.toString("base64") ?? null : null];
    };
    const identity = storeIdentity();
    const token = createHash("sha256").update(JSON.stringify([resolved, before.bytes?.toString("base64") ?? null, before.identity, identity, patch, parsed.next, evidence])).digest("hex");
    if (confirm !== undefined) {
      if (confirm !== token) throw new Error("Settings preview is stale; review connection settings again");
      if (JSON.stringify(storeIdentity()) !== JSON.stringify(identity)) throw new Error("Settings preview is stale; Store identity changed before publication");
      if (!map) {
        const id = metadataSettingsPatch(before.bytes!, patch).effective.id;
        if (JSON.stringify(observeStoreRegistration(resolved.selection.storeRoot, id)) !== JSON.stringify(evidence)) throw new Error("Settings preview is stale; registration changed");
      }
      if (recheckEvidence && JSON.stringify(recheckEvidence()) !== JSON.stringify(evidence)) throw new Error("Settings preview is stale; repository associations changed");
      const fresh = source();
      if (JSON.stringify(fresh.identity) !== JSON.stringify(before.identity) || fresh.bytes?.toString("base64") !== before.bytes?.toString("base64")) throw new Error("Settings preview is stale; source changed");
      if (parsed.changes.length) { if (before.bytes === null) publishExclusive(resolved.path, parsed.nextBytes); else replaceBytes(resolved.path, parsed.nextBytes); }
    }
    return { target: resolved, token, diff: parsed.diff, changes: parsed.changes, impacts: [], nextSteps: map ? ["Machine-local map only; portable manifests retain repository identities", "Saving refreshes observations only. Explicitly choose Use connection to restart collection."] : ["Canonical metadata only; registry backend remote/branch and Git remotes remain separate", "Review and commit metadata; no network operation was performed"], applied: confirm !== undefined && parsed.changes.length > 0 };
  };
  return confirm === undefined ? edit() : withStoreSettingsMutation(target.selection.storeRoot, edit);
}

/** Connection use is stricter than the editable missing/unresolved map starter. */
export function checkStoreSettingsConnection(target: SettingsTarget, cwd = process.cwd()): SettingsDocument {
  const document = readStoreSettings(target);
  if (document.target.kind !== "machine-map" || !document.target.editable || document.errors.length) throw new Error(document.errors.join("; ") || "Choose an editable machine map");
  const source = machineMapSource(document.target.path);
  if (!source.bytes) throw new Error("Use connection requires an existing saved machine map");
  const associations = resolveMachineMap(parseMachineMap(source.bytes), document.target.path), checkout = repository(cwd).root;
  if (!Object.values(associations).some(root => samePath(root, checkout))) throw new Error("Machine map has no repository association for the current checkout");
  const fresh = machineMapSource(document.target.path);
  if (!fresh.bytes?.equals(source.bytes) || JSON.stringify(fresh.identity) !== JSON.stringify(source.identity)) throw new Error("Machine map changed during connection validation; review again");
  return { ...document, effective: associations, connection: { store: document.target.selection.storeRoot, map: document.target.path } };
}
