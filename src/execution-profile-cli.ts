import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { executionDraftDigest, executionRoles, proposeExecutionProfile, readExecutionProfiles } from "./execution-profiles.js";
import { resolveFeatureApprovalSettings, type FeatureSettings } from "./feature.js";
import { activeFeatureJobs, readFeature } from "./feature-state.js";
import { loadPlan } from "./plan.js";
import { Runner } from "./runner.js";
import { git, repository, assertRepositoryIdentity } from "./system.js";
import { observePlanningSettings, planningDigest, planningTarget, publishPlanningSettings } from "./planning-settings-guards.js";
import { discoverStoreSettings, readCanonicalStoreSettingsManifests } from "./store-settings.js";
import { observeStoreSettings } from "./store-settings-guards.js";
import { runnerSettingsPatch } from "./settings-document.js";
import { readMachineMap } from "./repository-map.js";
import type { PlanningProjectSelection, SettingsPatch } from "./settings-types.js";
import type { ComponentSettings } from "./coordination-state.js";

type Request = { change: string; id: string; store?: string; feature?: string; component?: string; map?: string; settings: Partial<FeatureSettings> };
const fields = ["harness", "model", "effort", "contextWindowTokens", "contextTier"] as const;
function project(request: Request, cwd: string) {
  const { store, component, feature, change, map } = request;
  if (!store) return { selection: { kind: "local" as const, root: repository(cwd).root } };
  const target = discoverStoreSettings({ storeRoot: store, featureId: feature }).find(t => t.kind === "coordination");
  if (!target?.editable || !component || !feature) throw Error("Choose a canonical Store feature and component");
  const storeRoot = target.selection.storeRoot;
  const manifests = readCanonicalStoreSettingsManifests(storeRoot);
  const manifest = manifests.find(m => m.featureId === feature);
  const definition = manifest?.components[component];
  if (!manifest || !definition || definition.change !== change) throw Error("Component does not match selected change");
  if (git(storeRoot, "branch", "--show-current") !== manifest.coordinationBranch ||
      git(storeRoot, "status", "--porcelain", "--", target.path)) throw Error("Commit the manifest on its coordination branch before selection");
  let selection: PlanningProjectSelection;
  let linked: ReturnType<typeof observeStoreSettings> | undefined;
  if (manifest.version === 1) {
    const root = map && readMachineMap(map)[definition.repository];
    if (!root) throw Error("Linked component requires --map FILE");
    assertRepositoryIdentity({ root, repository: definition.repository });
    selection = { kind: "local", root };
    const references = manifests.flatMap(peer => peer.version !== 1 ? [] :
      Object.entries(peer.components).filter(([, c]) => c.repository === definition.repository)
        .map(([componentId, c]) => ({ featureId: peer.featureId, componentId, change: c.change })));
    linked = observeStoreSettings({ ...target, references });
  } else {
    const match = /^components\/([^/]+)\/openspec$/.exec(manifest.components[component].planning.openspecRoot);
    if (!match) throw Error("Expected a canonical component project");
    selection = { kind: "store", storeRoot, componentId: match[1] };
  }
  return { selection, storeRoot, linked, current: definition.settings, manifestPath: target.path };
}

function manifestChanges(component: string, before: ComponentSettings, after: FeatureSettings, checks: string[][]) {
  const patch: SettingsPatch = { changes: [] };
  const base = ["components", component, "settings"];
  for (const role of executionRoles) for (const key of fields) {
    const value = after[role][key];
    if (before[role][key] !== value) patch.changes.push({ path: [...base, role, key], ...(value === undefined ? { remove: true } : { value }) });
  }
  if (before.maxFixRounds !== after.maxFixRounds) patch.changes.push({ path: [...base, "maxFixRounds"], value: after.maxFixRounds });
  if (JSON.stringify(before.verifyIntegration) !== JSON.stringify(checks)) patch.changes.push({ path: [...base, "verifyIntegration"], value: checks });
  return patch;
}

export function previewExecutionProfile(request: Request, cwd: string) {
  // A linked runner patch is reviewed from the mapped repository, which
  // can be a different working directory from the original selection.
  request = { ...request, ...(request.store ? { store: resolve(cwd, request.store) } : {}),
    ...(request.map ? { map: resolve(cwd, request.map) } : {}) };
  const { change, id, settings } = request;
  if (!settings || Object.getPrototypeOf(settings) !== Object.prototype ||
      Object.keys(settings).some(k => ![...executionRoles, "maxFixRounds"].includes(k)) ||
      executionRoles.some(role => role in settings && (!settings[role] || Object.keys(settings[role]!).some(k => !fields.some(f => f === k)))))
    throw Error("Supply only explicit role tuples and maxFixRounds");
  const { selection, current, storeRoot, manifestPath, linked } = project(request, cwd);
  const target = planningTarget(selection, "runner", "openspec/runner.yaml");
  const root = resolve(target.path, "../.."), runner = new Runner(root);
  const plan = loadPlan(root, change), gitHead = git(root, "rev-parse", "HEAD");
  const catalog = readExecutionProfiles(root);
  const feature = current ? undefined : readFeature(runner.repo.stateDir, change);
  const defaults = current ?? feature?.approval;
  const proposal = proposeExecutionProfile({ catalog, id, plan, settings, managed: !!current || !!feature, defaults });
  const { diagnostics, projectPatch } = proposal;
  const observed = observePlanningSettings(target);
  const impacts = [...observed.impacts, ...linked?.impacts ?? []];
  const projectImpact = [...new Set([...impacts.map(i => i.featureId),
    ...readdirSync(resolve(root, "openspec/changes"), { withFileTypes: true }).filter(e => e.isDirectory() && e.name !== "archive").map(e => e.name)])].sort();
  if (observed.pending.length || linked?.pending.length || impacts.some(i => i.blockers.length) ||
      selection.kind === "local" && (activeFeatureJobs(runner.repo.stateDir).length || runner.runningAttempts().length || feature?.transaction))
    diagnostics.push("Active work or pending operations block settings edits");
  if (feature && proposal.maxFixRounds < feature.fixRounds) diagnostics.push("maxFixRounds is below historical rounds");
  if (projectPatch.changes.length) diagnostics.push("Review and commit project-wide runner.yaml changes first, then select again");
  if (git(root, "status", "--porcelain", "--", ...plan.files)) diagnostics.push("Commit planning inputs before approval");
  const concrete = { ...proposal.roles, maxFixRounds: proposal.maxFixRounds } as FeatureSettings;
  if (current?.setup && JSON.stringify(current.setup) !== JSON.stringify(plan.config.setup)) diagnostics.push("Manifest setup differs from committed setup or order");
  const checksConflict = current && JSON.stringify(current.verifyIntegration) !== JSON.stringify(plan.config.verifyIntegration);
  if (checksConflict) {
    let index = 0;
    for (const check of plan.config.verifyIntegration) {
      if (JSON.stringify(check) === JSON.stringify(current.verifyIntegration[index])) index++;
    }
    if (index < current.verifyIntegration.length) diagnostics.push("Preserve existing manifest checks and their order in runner.yaml first");
  }
  if (current && executionRoles.some(role => current[role].options && current[role].harness !== concrete[role]?.harness))
    diagnostics.push("Review incompatible manifest harness options separately before switching harness");
  if (!diagnostics.length) {
    try {
      const { tasks, ...roles } = resolveFeatureApprovalSettings({ plan, input: { ...concrete, tasks: current?.tasks } });
      proposal.roles = roles;
      for (const task of Object.keys(proposal.tasks)) proposal.tasks[task] = tasks[task];
    }
    catch (error) { diagnostics.push(String(error)); }
  }
  const canEditManifest = current && !diagnostics.length;
  if (checksConflict) diagnostics.push("Manifest verification checks or order differ from runner.yaml");
  const digest = executionDraftDigest(root, plan, gitHead, catalog.sourceDigest, defaults, concrete);
  const provenance = { id, sourceDigest: catalog.sourceDigest, digest };
  const token = planningDigest([request, selection, digest, projectImpact, observed, linked, diagnostics, storeRoot && git(storeRoot, "rev-parse", "HEAD")]);
  const executionProfile = { request, token };
  const manifestPatch = canEditManifest
    ? { ...manifestChanges(request.component!, current, concrete, plan.config.verifyIntegration), executionProfile } : undefined;
  return { ...proposal, selection, gitHead, projectImpact, impacts, token, provenance, canApply: !diagnostics.length,
    projectPath: target.path, projectPatch: { ...projectPatch, executionProfile }, manifestPath, manifestPatch,
    settings: !current && !diagnostics.length ? { ...concrete, executionProfile: provenance } : undefined };
}

export function profilePatch(input: SettingsPatch & { executionProfile?: { request: Request; token: string } }, path: string, cwd: string) {
  if (!input?.executionProfile) return { patch: input, evidence: () => null };
  const { executionProfile: { request, token }, ...patch } = input;
  const evidence = () => {
    const fresh = previewExecutionProfile(request, cwd);
    const expected = path === fresh.projectPath ? fresh.projectPatch : path === fresh.manifestPath ? fresh.manifestPatch : undefined;
    if (fresh.token !== token || !expected || JSON.stringify(expected.changes) !== JSON.stringify(patch.changes) ||
        fresh.diagnostics.some(d => d.startsWith("Active work"))) throw Error("Execution profile draft is stale or blocked; select again");
    return { token, impacts: fresh.impacts };
  };
  return { patch, evidence };
}

export function executionProfileCommand(args: string[], cwd: string, read: (file: string) => unknown) {
  const { positionals, values: v } = parseArgs({ args: args.slice(1), allowPositionals: true, options: {
    profile: { type: "string" }, file: { type: "string" }, store: { type: "string" }, component: { type: "string" },
    feature: { type: "string" }, map: { type: "string" }, "dry-run": { type: "boolean" }, json: { type: "boolean" }, confirm: { type: "string" },
  } });
  if (!v.json) throw Error("Use --json");
  if (args[0] === "runner-settings") {
    if (!v.file || !!v.confirm === !!v["dry-run"] || positionals.length || v.store || v.component || v.feature || v.map || v.profile)
      throw Error("Use runner-settings --file PATCH (--dry-run | --confirm TOKEN) --json");
    const target = planningTarget({ kind: "local", root: repository(cwd).root }, "runner", "openspec/runner.yaml");
    const { patch, evidence } = profilePatch(read(v.file) as SettingsPatch, target.path, cwd);
    const reviewed = evidence();
    if (!reviewed) throw Error("Supply the projectPatch from execution-profile preview");
    const result = publishPlanningSettings(target, patch, bytes => runnerSettingsPatch(bytes!, patch), v.confirm, false, evidence);
    return { ...result, impacts: reviewed.impacts };
  }
  if (positionals.length !== 2 || positionals[0] !== "preview" || !v.profile || !v["dry-run"] || v.confirm !== undefined ||
      (v.store ? !v.component || !v.feature : v.component || v.feature || v.map)) throw Error("Use execution-profile preview CHANGE --profile ID [--store PATH --feature ID --component ID] --dry-run --json");
  return previewExecutionProfile({ change: positionals[1], id: v.profile, store: v.store, feature: v.feature, component: v.component, map: v.map,
    settings: v.file ? read(v.file) as Partial<FeatureSettings> : {} }, cwd);
}
