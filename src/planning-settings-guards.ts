import { createHash } from "node:crypto";
import { lstatSync, readdirSync, openSync, fstatSync, readSync, closeSync } from "node:fs";
import { resolve, relative } from "node:path";
import { repository, git, attempt } from "./system.js";
import { samePath } from "./platform-paths.js";
import { unredirectedStorePath } from "./planning-source.js";
import { discoverStoreSettings } from "./store-settings.js";
import { observeStoreSettings, pendingStoreSettingsOperations } from "./store-settings-guards.js";
import { withStoreSettingsMutation } from "./store-settings-mutation.js";
import { publishExclusive, replaceBytes } from "./platform-files.js";
import { parseDocument, visit } from "yaml";
import { configFrom } from "./plan.js";
import type { PlanningProjectSelection, SettingsKind, SettingsTarget, SettingsPatch, SettingsPreview } from "./settings-types.js";

export const planningDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function planningSource(path: string): Buffer | null {
  unredirectedStorePath(path);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024) throw new Error("Planning settings require an ordinary file at most 1 MiB");
  const fd = openSync(path, "r");
  try {
    const current = fstatSync(fd);
    if (!current.isFile() || current.nlink !== 1 || current.dev !== stat.dev || current.ino !== stat.ino || current.size > 1024 * 1024) throw new Error("Planning settings changed while reading");
    const buffer = Buffer.alloc(1024 * 1024 + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length > 1024 * 1024) throw new Error("Planning settings exceed 1 MiB");
    const bytes = buffer.subarray(0, length), after = lstatSync(path);
    unredirectedStorePath(path);
    if (!after.isFile() || after.nlink !== 1 || after.dev !== current.dev || after.ino !== current.ino) throw new Error("Planning settings changed while reading");
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return bytes;
  } finally { closeSync(fd); }
}

export function planningTarget(selection: PlanningProjectSelection, kind: SettingsKind, file: string): SettingsTarget<PlanningProjectSelection> {
  if (!selection || Object.getPrototypeOf(selection) !== Object.prototype ||
      Object.keys(selection).some(key => !(selection.kind === "local" ? ["kind", "root"] : ["kind", "storeRoot", "componentId"]).includes(key)) ||
      !["local", "store"].includes(selection.kind)) throw new Error("Invalid planning project selection");
  let root: string;
  if (selection.kind === "local") {
    if (typeof selection.root !== "string" || !selection.root.trim()) throw new Error("Local planning root required");
    root = resolve(selection.root);
    const repo = repository(root);
    if (!samePath(repo.root, root)) throw new Error("Local planning project must be a repository root");
    selection = { kind: "local", root };
  } else {
    const componentId = selection.componentId;
    const runner = discoverStoreSettings({ storeRoot: selection.storeRoot, componentId }).find(item => item.kind === "runner" && item.selection.componentId === componentId);
    if (!runner) throw new Error("Canonical Store project unavailable");
    root = resolve(runner.path, "..", "..");
    selection = { kind: "store", storeRoot: runner.selection.storeRoot, ...(selection.componentId ? { componentId: selection.componentId } : {}) };
  }
  return { id: `${kind}:${file}`, selection, kind, path: unredirectedStorePath(root, file), editable: true };
}

/** Authority is freshly observed for every preview and immediately before publication. */
export function observePlanningSettings(target: SettingsTarget<PlanningProjectSelection>) {
  const selection = target.selection;
  const root = selection.kind === "local" ? selection.root : selection.storeRoot;
  const repo = repository(root);
  const project = selection.kind === "store" && selection.componentId ? resolve(root, "components", selection.componentId) : root;
  const inputs = [resolve(project, "openspec/runner.yaml"), resolve(project, "openspec/model-policy.yaml"), resolve(root, ".openspec-store/store.yaml")].map(file => [file, planningSource(file)?.toString("base64") ?? null]);
  if (selection.kind === "store") {
    const runner = discoverStoreSettings({ storeRoot: root, componentId: selection.componentId }).find(item => item.kind === "runner" && item.selection.componentId === selection.componentId);
    if (!runner?.editable) throw new Error(runner?.reason ?? "Initialize canonical Store planning project separately");
    return { inputs, ...observeStoreSettings(runner) };
  }
  const revisions = new Set([...(attempt(() => git(root, "rev-parse", "--verify", "HEAD")) ? ["HEAD"] : []), ...git(root, "for-each-ref", "--format=%(objectname)", "refs/heads").split("\n").filter(Boolean)]);
  if (lstatSync(resolve(root, ".openspec-store", "store.yaml"), { throwIfNoEntry: false }) || [...revisions].some(revision => git(root, "ls-tree", "-r", "--name-only", revision, "--", "runner/features").split("\n").some(path => /^runner\/features\/[^/]+\/manifest\.yaml$/.test(path))))
    throw new Error("Canonical Store planning requires explicit Store selection");
  if (git(root, "for-each-ref", "--format=%(refname)", "refs/openspec-runner/store-owners").trim())
    throw new Error("Imported/delegated code clone is inspect-only; edit its canonical coordinator project");
  const authority: unknown[] = [];
  const runtimes = [repo.stateDir];
  const scopes = unredirectedStorePath(root, ".openspec-runner");
  if (lstatSync(scopes, { throwIfNoEntry: false })) for (const owner of readdirSync(scopes)) {
    const runtime = unredirectedStorePath(scopes, owner, "runtime");
    if (lstatSync(runtime, { throwIfNoEntry: false })) runtimes.push(runtime);
  }
  for (const runtime of runtimes) for (const area of ["features", "components"]) {
    const directory = unredirectedStorePath(runtime, area);
    if (!lstatSync(directory, { throwIfNoEntry: false })) continue;
    for (const file of readdirSync(directory).filter(file => file.endsWith(".json"))) {
      const bytes = planningSource(resolve(directory, file));
      const value = JSON.parse(bytes!.toString());
      if (value.delegated || area === "components" && value.phase !== "retired") throw new Error("Imported/delegated planning is inspect-only; edit the canonical coordinator project");
      authority.push([area, file, bytes!.toString("base64")]);
    }
  }
  const runnerBytes = planningSource(resolve(root, "openspec/runner.yaml"));
  if (!runnerBytes) throw new Error("Initialize the planning project separately before editing");
  const runnerDocument = parseDocument(runnerBytes.toString(), { uniqueKeys: true });
  if (runnerDocument.errors.length) throw runnerDocument.errors[0];
  visit(runnerDocument, { Alias() { throw new Error("Runner settings YAML aliases are unsupported"); } });
  configFrom(runnerDocument.toJS());
  return { inputs, authority, head: attempt(() => git(root, "rev-parse", "HEAD")) ?? null, branch: git(root, "branch", "--show-current"), pending: pendingStoreSettingsOperations(root), impacts: [], warnings: [] };
}

export function publishPlanningSettings(target: SettingsTarget<PlanningProjectSelection>, patch: SettingsPatch, transform: (bytes: Buffer | null) => { next: string; changes: SettingsPatch["changes"]; diff: string }, confirm?: string, exclusive = false, evidence: () => unknown = () => null): SettingsPreview<PlanningProjectSelection> {
  const run = () => {
    const current = planningTarget(target.selection, target.kind, relative(target.selection.kind === "local" ? target.selection.root : target.selection.componentId ? resolve(target.selection.storeRoot, "components", target.selection.componentId) : target.selection.storeRoot, target.path));
    const bytes = planningSource(current.path), observed = observePlanningSettings(current), extra = evidence();
    if (exclusive && bytes !== null) throw new Error(`Supplement already exists; inspect retained content at ${current.path}; it has not been activated`);
    const parsed = transform(bytes);
    if (Buffer.byteLength(parsed.next) > 1024 * 1024) throw new Error("Planning settings exceed 1 MiB");
    const token = planningDigest([current, bytes?.toString("base64") ?? null, observed, extra, patch, parsed.next]);
    if (confirm !== undefined) {
      if (confirm !== token) throw new Error("Settings preview is stale; review again");
      if (observed.pending.length || observed.impacts.some(impact => impact.blockers.length)) throw new Error("Settings save blocked by active assignments or pending operations");
      if (JSON.stringify(observePlanningSettings(current)) !== JSON.stringify(observed) || JSON.stringify(evidence()) !== JSON.stringify(extra) || planningSource(current.path)?.toString("base64") !== bytes?.toString("base64")) throw new Error("Settings preview is stale; source or authority changed");
      unredirectedStorePath(current.path);
      if (parsed.changes.length) { if (bytes === null) publishExclusive(current.path, Buffer.from(parsed.next)); else replaceBytes(current.path, Buffer.from(parsed.next)); }
    }
    return { target: current, token, diff: parsed.diff, changes: parsed.changes, impacts: observed.impacts, nextSteps: [...observed.warnings, "Review and commit the selected file; renew affected approvals", "Saving does not approve or launch work; existing attempts retain pinned settings"], applied: confirm !== undefined && parsed.changes.length > 0 };
  };
  const root = target.selection.kind === "local" ? target.selection.root : target.selection.storeRoot;
  return confirm === undefined ? run() : withStoreSettingsMutation(root, run);
}
