import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import { isMap, parseDocument, visit } from "yaml";
import { CoordinationStore, decodeManifest, replayStatus, type CoordinationRecord } from "./coordination-state.js";
import { discoverStoreSettings } from "./store-settings.js";
import { assertStorePlanningClean, observeStoreSettings } from "./store-settings-guards.js";
import { withStoreSettingsMutation } from "./store-settings-mutation.js";
import { loadSourcePlan, pinStorePlan, unredirectedStorePath } from "./planning-source.js";
import { pinContext, resolveContext } from "./openspec-context.js";
import { resolveFeatureApprovalSettings } from "./feature.js";
import { historicalTaskSettingsForEdit } from "./satisfied-tasks.js";
import type { StorePlanningSource } from "./planning-source.js";
import { loadPlan, assertCommitted, tasksFrom, type Plan } from "./plan.js";
import { assertRepositoryIdentity, git, gitRaw, shellCommand } from "./system.js";
import { replaceBytes } from "./platform-files.js";
import { readMachineMap } from "./repository-map.js";
import type { SettingsEdit, SettingsPatch, SettingsPreview, SettingsSelection } from "./settings-types.js";

const object = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const options = ["hookFormat", "startupTimeoutMs", "completionTimeoutMs", "allowedTools", "executable", "profile"];

/** A separate command check observes committed inputs; it never approves or saves a draft. */
export function coordinationApprovalCheckObservation(selection: SettingsSelection) {
  if (!selection.mapPath) throw new Error("Approval check requires an explicit --map FILE; reopen dashboard with --store PATH --map FILE, or run coordination approve FEATURE --store PATH --map FILE --dry-run --json separately");
  const target = discoverStoreSettings(selection).find(t => t.kind === "coordination" && t.selection.featureId === selection.featureId);
  if (!target?.editable) throw new Error(target?.reason ?? "Coordination manifest unavailable");
  const root = target.selection.storeRoot, map = readMachineMap(selection.mapPath), store = new CoordinationStore({ root, featureId: selection.featureId! });
  const manifest = store.readManifest(), head = git(root, "rev-parse", `refs/heads/${manifest.coordinationBranch}^{commit}`);
  for (const component of Object.values(manifest.components)) if (!map[component.repository]) throw new Error(`Approval check requires an explicit --map entry for ${component.repository}`);
  if (git(root, "branch", "--show-current") !== manifest.coordinationBranch || git(root, "rev-parse", "HEAD") !== head) throw new Error("Approval check requires the current coordination branch and authoritative HEAD");
  assertStorePlanningClean(root, ".");
  const roots = [root, ...Object.values(map)].filter((value, i, values) => values.indexOf(value) === i);
  for (const code of roots) if (code !== root) assertStorePlanningClean(code, "openspec");
  const observations = roots.map(code => ({ root: code, head: git(code, "rev-parse", "HEAD"), branch: git(code, "branch", "--show-current"), refs: git(code, "for-each-ref", "--format=%(refname):%(objectname)", "refs/heads"), status: git(code, "status", "--porcelain=v1", "--untracked-files=all"),
    files: gitRaw(code, "ls-files", "-z").split("\0").filter(Boolean).map(path => { const full = unredirectedStorePath(code, path), stat = lstatSync(full); if (!stat.isFile() || stat.nlink > 1) throw new Error("Approval check requires ordinary unredirected planning files"); return [path, createHash("sha256").update(readFileSync(full)).digest("hex")]; }) }));
  return { head, token: digest([target, readFileSync(selection.mapPath).toString("base64"), observations]) };
}

/** Closed manifest draft vocabulary. Identity and completion policy are authored by coordination init. */
export function coordinationSettingsPatch(bytes: Buffer, input: SettingsPatch, records: CoordinationRecord[], sharedTasks?: { id: string; completed: boolean }[]) {
  if (bytes.length > 1024 * 1024) throw new Error("Settings exceed 1 MiB");
  const original = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const document = parseDocument(original, { uniqueKeys: true });
  if (document.errors.length) throw document.errors[0];
  visit(document, { Alias() { throw new Error("Settings YAML aliases are unsupported"); } });
  if (!isMap(document.contents)) throw new Error("Manifest requires a mapping");
  const before = decodeManifest({ value: document.toJS() });
  if (!object(input) || Object.keys(input).some(key => key !== "changes") || !Array.isArray(input.changes) || !input.changes.length || Buffer.byteLength(JSON.stringify(input)) > 1024 * 1024) throw new Error("Invalid coordination settings patch");
  const seen: string[][] = [], changes: SettingsEdit[] = [];
  for (const edit of input.changes) {
    if (!object(edit) || Object.keys(edit).some(key => !["path", "value", "remove"].includes(key)) || !Array.isArray(edit.path) || !edit.path.length || edit.path.some(key => typeof key !== "string" || !key || ["__proto__", "prototype", "constructor"].includes(key)) || Object.hasOwn(edit, "value") === Object.hasOwn(edit, "remove") || edit.remove !== undefined && edit.remove !== true || Object.hasOwn(edit, "value") && edit.value === undefined) throw new Error("Invalid coordination settings edit");
    const p = edit.path as string[], c = before.components[p[1]], role = p[3];
    const setting = p[0] === "components" && !!c && p[2] === "settings";
    const roleStart = setting ? (["implementation", "review", "repair"].includes(role) && p.length >= 5 ? 4 : role === "tasks" && p.length >= 6 ? 5 : 0) : 0;
    const leaf = roleStart ? p[roleStart] : undefined;
    const allowed = p.length === 1 && p[0] === "verification" || p.length === 2 && p[0] === "taskMapping" ||
      p[0] === "components" && !!c && p.length === 3 && ["dependencies", "deliveryBranch"].includes(p[2]) ||
      setting && p.length === 4 && ["maxFixRounds", "setup", "verifyIntegration"].includes(role) ||
      roleStart && (p.length === roleStart + 1 && ["harness", "model", "effort", "contextWindowTokens", "contextTier"].includes(leaf!) || p.length === roleStart + 2 && leaf === "options" && options.includes(p[roleStart + 1]));
    if (!allowed) throw new Error(`Unsupported coordination settings field: ${p.join(".")}`);
    if (seen.some(other => other.every((part, i) => p[i] === part) || p.every((part, i) => other[i] === part))) throw new Error("Duplicate or overlapping coordination settings edits");
    seen.push(p);
    if (p[2] === "deliveryBranch" && records.some(record => record.kind === "event" && ((record.type === "merged" && record.componentId === p[1]) || record.type.startsWith("archive-")))) throw new Error("Delivery branch is frozen by immutable history");
    if (leaf === "options") {
      const settingValue = document.getIn(p.slice(0, roleStart)) as any;
      const harness = settingValue?.toJSON?.()?.harness ?? (document.toJS() as any).components[p[1]].settings[role]?.harness;
      const key = p[roleStart + 1];
      if (!String(harness).startsWith("copilot") || harness === "copilot-vscode" && key === "allowedTools" || harness === "copilot" && ["executable", "profile"].includes(key)) throw new Error("Unsupported harness option; permission controls remain in their existing harness configuration");
      if (!edit.remove) {
        const v = edit.value;
        if (key.endsWith("TimeoutMs") && (!Number.isSafeInteger(v) || Number(v) < 1000 || Number(v) > (key === "startupTimeoutMs" ? 600000 : 86400000)) || key === "hookFormat" && !["copilot", "vscode"].includes(v as string) || ["executable", "profile"].includes(key) && (typeof v !== "string" || !v || /[\0\r\n]/.test(v)) || key === "allowedTools" && (!Array.isArray(v) || v.some(x => typeof x !== "string" || !x || /[\0\r\n]/.test(x)))) throw new Error("Invalid harness option");
      }
    }
    if ((leaf === "model" || leaf === "harness") && !equal(document.getIn(p), edit.remove ? undefined : edit.value)) {
      for (const dependent of ["effort", "contextWindowTokens", "contextTier"]) {
        const dependentPath = [...p.slice(0, -1), dependent];
        if (!input.changes.some(other => equal(other.path, dependentPath)) && document.hasIn(dependentPath)) {
          document.deleteIn(dependentPath);
          changes.push({ path: dependentPath, remove: true });
        }
      }
    }
    if (edit.remove) { if (!document.hasIn(p)) continue; document.deleteIn(p); }
    else { if (equal((document.getIn(p) as any)?.toJSON?.() ?? document.getIn(p), edit.value)) continue; document.setIn(p, edit.value); }
    changes.push(edit as SettingsEdit);
  }
  const manifest = decodeManifest({ value: document.toJS(), sharedTasks });
  let next = changes.length ? document.toString() : original;
  if (changes.length && original.includes("\r\n")) next = next.replace(/\r?\n/g, "\r\n");
  if (Buffer.byteLength(next) > 1024 * 1024) throw new Error("Settings exceed 1 MiB");
  const at = (value: any, path: string[]) => path.reduce((v, k) => v?.[k], value);
  return { manifest, next, nextBytes: Buffer.from(next), changes, diff: changes.flatMap(e => [`- ${e.path.join(".")}: ${JSON.stringify(at(before, e.path)) ?? "unset"}`, `+ ${e.path.join(".")}: ${JSON.stringify(at(manifest, e.path)) ?? "unset"}`]).join("\n") };
}

/** Preparation may discover OpenSpec paths; all subprocess discovery precedes the mutation guard. */
export function editCoordinationSettings(selection: SettingsSelection, patch: SettingsPatch, confirm?: string, publicationEvidence: () => unknown = () => null): SettingsPreview {
  if (!selection.featureId) throw new Error("Coordination settings require --feature ID");
  const target = discoverStoreSettings(selection).find(t => t.kind === "coordination" && t.selection.featureId === selection.featureId);
  if (!target?.editable) throw new Error(target?.reason ?? "Missing manifest; use coordination init --file");
  const root = target.selection.storeRoot, store = new CoordinationStore({ root, featureId: selection.featureId });
  const initial = store.readManifest(), head = git(root, "rev-parse", `refs/heads/${initial.coordinationBranch}^{commit}`);
  if (git(root, "branch", "--show-current") !== initial.coordinationBranch || git(root, "rev-parse", "HEAD") !== head) throw new Error("Manifest editing requires the current coordination branch and fresh authoritative HEAD");
  const snapshot = store.readSnapshot({ revision: head }), approvalId = store.authoritativeApproval({ snapshot })?.id;
  const sourceStat = lstatSync(target.path);
  if (!sourceStat.isFile() || sourceStat.nlink > 1 || sourceStat.size > 1024 * 1024) throw new Error("Manifest requires an ordinary file at most 1 MiB");
  const bytes = readFileSync(target.path);
  const structural = (manifest: typeof snapshot.manifest) => ({ version: manifest.version, featureId: manifest.featureId, storeId: manifest.storeId, sharedChange: manifest.sharedChange, coordinationBranch: manifest.coordinationBranch, completion: manifest.completion,
    components: Object.fromEntries(Object.entries(manifest.components).map(([id, c]) => [id, { repository: c.repository, change: c.change, ...(manifest.version === 2 ? { planning: manifest.components[id].planning } : {}) }])) });
  const working = coordinationSettingsPatch(bytes, patch, snapshot.records).manifest;
  if (!equal(structural(working), structural(snapshot.manifest))) throw new Error("Structural manifest identity is read-only; use the existing coordination setup/migration workflow");
  for (const [id, component] of Object.entries(snapshot.manifest.components)) {
    if (working.components[id].deliveryBranch !== component.deliveryBranch && snapshot.records.some(record => record.kind === "event" && (record.type === "merged" && record.componentId === id || record.type.startsWith("archive-")))) throw new Error("Delivery branch is frozen by immutable history; restore the recorded branch before editing the draft");
  }
  // A settings save cannot bless a manually modified history file in the checkout.
  const evidence = `runner/features/${selection.featureId}`;
  for (const path of gitRaw(root, "ls-tree", "-r", "--name-only", head, "--", evidence).trim().split("\n").filter(path => path && path !== `${evidence}/manifest.yaml`)) {
    const actual = readFileSync(unredirectedStorePath(root, path));
    if (actual.toString("utf8").replace(/\r\n/g, "\n") !== gitRaw(root, "show", `${head}:${path}`).replace(/\r\n/g, "\n")) throw new Error("Immutable coordination record working bytes differ from authoritative history");
  }
  // Bind working bytes of all tracked planning and immutable evidence as well as branch tips.
  const identity = () => ({ head: git(root, "rev-parse", "HEAD"), branch: git(root, "branch", "--show-current"), refs: git(root, "for-each-ref", "--format=%(refname):%(objectname)", "refs/heads"), files: gitRaw(root, "ls-files", "-z").split("\0").filter(Boolean).map(path => {
    const full = unredirectedStorePath(root, path), stat = lstatSync(full);
    if (!stat.isFile() || stat.nlink > 1) throw new Error("Settings require ordinary unredirected files");
    return [path, readFileSync(full).toString("base64")];
  }), status: git(root, "status", "--porcelain=v1", "--untracked-files=all") });
  const mapBytes = selection.mapPath ? readFileSync(selection.mapPath).toString("base64") : undefined;
  const before = identity();
  const context = resolveContext({ cwd: root, change: snapshot.manifest.sharedChange, expectedProjectRoot: root });
  const contract = pinContext({ context, repository: git(root, "config", "--get", "openspec-runner.repository"), revision: head });
  const sharedTaskFiles = contract.files.filter(file => file.path === relative(root, `${context.changeRoot}/tasks.md`).replaceAll("\\", "/") || context.artifactPaths.some(path => relative(root, path).replaceAll("\\", "/") === file.path && file.path.endsWith("/tasks.md")));
  const tasks = sharedTaskFiles.flatMap(file => tasksFrom(file.content));
  if (!sharedTaskFiles.length || new Set(tasks.map(t => t.id)).size !== tasks.length) throw new Error("Missing or ambiguous committed shared tasks");
  const plans: Record<string, Plan> = {}, sources: Record<string, StorePlanningSource> = {}, pins: unknown[] = [], mappedIdentities: Array<{ root: string; head: string; status: string; files: Array<[string, string]> }> = [];
  if (snapshot.manifest.version === 1 && !selection.mapPath) throw new Error("Version 1 manifest requires explicit --map for committed component validation");
  const map = snapshot.manifest.version === 1 ? readMachineMap(selection.mapPath!) : undefined;
  for (const [id, definition] of Object.entries(snapshot.manifest.components)) {
    if (snapshot.manifest.version === 2) {
      const source = pinStorePlan({ ...snapshot.manifest.components[id].planning, storeRoot: root, change: definition.change, revision: head });
      pins.push(source); sources[id] = source; plans[id] = loadSourcePlan(source);
    } else {
      const code = map?.[definition.repository];
      if (!code) throw new Error(`Version 1 manifest requires explicit --map for ${definition.repository}`);
      assertRepositoryIdentity({ root: code, repository: definition.repository });
      const plan = loadPlan(code, definition.change); assertCommitted(code, plan); plans[id] = plan;
      mappedIdentities.push({ root: code, head: git(code, "rev-parse", "HEAD"), status: git(code, "status", "--porcelain=v1"), files: plan.files.map(path => [path, readFileSync(unredirectedStorePath(code, path)).toString("base64")]) });
    }
  }
  const prepared = coordinationSettingsPatch(bytes, patch, snapshot.records, tasks);
  for (const [id, definition] of Object.entries(prepared.manifest.components)) {
    const plan = plans[id], historical = historicalTaskSettingsForEdit({ snapshot, componentId: id, plan, source: sources[id], contract });
    if (patch.changes.some(edit => edit.path[0] === "components" && edit.path[1] === id && edit.path[3] === "tasks" && historical[edit.path[4]]))
      throw new Error("Completed historical task settings are inspect-only; reopen the task through a planning change");
    resolveFeatureApprovalSettings({ plan, input: definition.settings, historical, satisfied: task => !!historical[task] });
    if (!equal(definition.settings.verifyIntegration, plan.config.verifyIntegration) || definition.settings.setup !== undefined && !equal(definition.settings.setup, plan.config.setup)) throw new Error(`Manifest checks/setup differ from committed component plan ${id}; first edit and commit runner.yaml, then align and commit manifest, then renew approval`);
  }
  replayStatus({ snapshot: { ...snapshot, manifest: prepared.manifest }, approvalId });
  const recheck = () => {
    if (!equal(identity(), before) || selection.mapPath && readFileSync(selection.mapPath).toString("base64") !== mapBytes || mappedIdentities.some(item => git(item.root, "rev-parse", "HEAD") !== item.head || git(item.root, "status", "--porcelain=v1") !== item.status || item.files.some(([path, bytes]) => readFileSync(unredirectedStorePath(item.root, path)).toString("base64") !== bytes))) throw new Error("Settings preview is stale; source or planning authority changed during preparation");
  };
  recheck();
  const edit = (): SettingsPreview => {
    recheck();
    const fresh = discoverStoreSettings(selection).find(t => t.id === target.id);
    if (!fresh || !equal(fresh, target)) throw new Error("Settings preview is stale; selected target changed");
    const observed = observeStoreSettings(target);
    const extra = publicationEvidence();
    const token = digest([target, bytes.toString("base64"), prepared.next, patch, before, snapshot, contract, pins, mapBytes, mappedIdentities, observed, ...(extra === null ? [] : [extra])]);
    if (confirm !== undefined) {
      if (confirm !== token) throw new Error("Settings preview is stale; review again");
      if (observed.pending.length || observed.impacts.some(i => i.blockers.length)) throw new Error("Settings save blocked by active assignments or pending operations; revoke/retire or recover them first");
      recheck();
      if (!equal(extra, publicationEvidence())) throw Error("Stale settings evidence");
      if (!readFileSync(unredirectedStorePath(root, relative(root, target.path))).equals(bytes)) throw new Error("Settings preview is stale; source bytes changed");
      if (prepared.changes.length) replaceBytes(target.path, prepared.nextBytes);
    }
    const command = ["openspec-runner", "coordination"], suffix = [selection.featureId!, "--store", root, "--map", selection.mapPath ?? "<MAP.json>"];
    return { target, token, changes: prepared.changes, diff: prepared.diff, impacts: observed.impacts, applied: confirm !== undefined && prepared.changes.length > 0, nextSteps: [
      shellCommand(["git", "-C", root, "add", "--", relative(root, target.path)]), shellCommand(["git", "-C", root, "commit", "-m", "Update coordination settings"]),
      "Approval preview is a separate operation that runs OpenSpec validation/readiness commands; review its effects before running it",
      shellCommand([...command, "approve", ...suffix, "--dry-run", "--json"]),
      shellCommand([...command, "approve", ...suffix, "--id", "<NEW_APPROVAL_ID>", "--operation", "<NEW_OPERATION_ID>", "--expected-head", "<PREVIEW_HEAD>", "--confirm", "<APPROVAL_TOKEN>", "--approved-by", "<APPROVER>", "--json"]),
      ...Object.keys(prepared.manifest.components).map(id => shellCommand([...command, "assign", ...suffix, "--component", id, "--owner", "<OWNER>", "--dry-run", "--json"])),
      ...Object.keys(prepared.manifest.components).map(id => shellCommand([...command, "assign", ...suffix, "--component", id, "--owner", "<OWNER>", "--id", "<NEW_ASSIGNMENT_ID>", "--operation", "<NEW_OPERATION_ID>", "--expected-head", "<ASSIGNMENT_PREVIEW_HEAD>", "--confirm", "<ASSIGNMENT_TOKEN>", "--json"])),
      "Confirm each fresh assignment separately using its preview token, head, new --id and --operation; inspect/import the new assignment before execution. Existing imported pins remain immutable.",
    ] };
  };
  return confirm === undefined ? edit() : withStoreSettingsMutation(root, edit);
}

