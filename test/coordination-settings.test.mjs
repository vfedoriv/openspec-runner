import { Coordination } from "../dist/coordination.js";
import { installDiscoveryProviders } from "./helpers/provider-discovery.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { coordinationSettingsPatch } from "../dist/coordination-settings.js";
const role = { harness: "codex", model: "gpt-5", effort: "high" };
function manifest() { return { version: 2, featureId: "feature", storeId: "team", sharedChange: "shared", coordinationBranch: "main", components: Object.fromEntries(["api", "web"].map(id => [id, { repository: id, change: "demo", deliveryBranch: "main", dependencies: [], planning: { repository: "contracts", openspecRoot: `components/${id}/openspec` }, settings: { implementation: role, review: role, repair: role, tasks: {}, maxFixRounds: 2, setup: [], verifyIntegration: [] } }])), taskMapping: { "1.1": [{ type: "merged", componentId: "api" }] }, verification: [], completion: { requireAllMerged: true } }; }
const patch = (path, value) => ({ changes: [{ path, value }] });
test("coordination patch edits typed settings preserving comments and CRLF", () => {
  const bytes = Buffer.from("# retained\r\n" + JSON.stringify(manifest()) + "\r\n");
  const result = coordinationSettingsPatch(bytes, patch(["components", "api", "settings", "maxFixRounds"], 4), []);
  assert.equal(result.manifest.components.api.settings.maxFixRounds, 4);
  assert.match(result.next, /# retained/); assert.equal(result.next.replaceAll("\r\n", "").includes("\n"), false);
});
test("coordination patch rejects structural/prototype fields, unknown options and weakening completion", () => {
  for (const path of [["featureId"], ["components", "api", "repository"], ["completion", "requireAllMerged"], ["__proto__", "x"], ["components", "api", "settings", "implementation", "options", "dangerouslyBypassApprovals"]]) assert.throws(() => coordinationSettingsPatch(Buffer.from(JSON.stringify(manifest())), patch(path, false), []), /Unsupported|Invalid/);
});
test("coordination candidate validates dependencies, verification ownership and shared task coverage", () => {
  const bytes = Buffer.from(JSON.stringify(manifest()));
  for (const [path, value] of [[["components", "api", "dependencies"], [{ componentId: "api", milestone: "merged" }]], [["verification"], [{ componentId: "missing", command: ["echo", "ok"] }]], [["taskMapping", "1.1"], []]]) assert.throws(() => coordinationSettingsPatch(bytes, patch(path, value), []));
  assert.throws(() => coordinationSettingsPatch(bytes, patch(["components", "api", "settings", "maxFixRounds"], 3), [], [{ id: "2.1", completed: false }]), /missing mapping/);
});
test("coordination delivery branch freezes when immutable history refers to it", () => {
  const bytes = Buffer.from(JSON.stringify(manifest()));
  assert.throws(() => coordinationSettingsPatch(bytes, patch(["components", "api", "deliveryBranch"], "next"), [{ kind: "event", type: "merged", componentId: "api", deliveryBranch: "main" }]), /history|read-only|frozen/i);
  assert.equal(coordinationSettingsPatch(bytes, patch(["components", "api", "deliveryBranch"], "next"), []).manifest.components.api.deliveryBranch, "next");
});

import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { storePlanningFixture, git } from "./helpers/store-planning-fixture.mjs";
import { editCoordinationSettings } from "../dist/coordination-settings.js";
import { discoverStoreSettings, readStoreSettings } from "../dist/store-settings.js";
function coordinated(t) {
  const f = storePlanningFixture(t);
  f.write("openspec/changes/shared/tasks.md", "- [ ] 1.1 Shared delivery\n");
  f.write("openspec/runner.yaml", "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\n");
  f.write("runner/features/product/manifest.yaml", JSON.stringify({ ...manifest(), featureId: "product" }));
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Feature manifest");
  const execute = childProcess.execFileSync;
  const calls = [];
  const mock = t.mock.method(childProcess, "execFileSync", (command, args, options) => {
    if (/(?:^|[\\/])openspec(?:\.(?:cmd|exe))?$/i.test(command) || /openspec.*\.(?:cjs|mjs|js)$/i.test(args[0] ?? "") && !/openspec-runner\.js$/i.test(args[0] ?? "")) {
      if (/\.(?:cjs|mjs|js)$/i.test(args[0] ?? "")) args = args.slice(1);
      calls.push(args);
      if (args[0] === "status") return JSON.stringify({ root: { source: "nearest", path: options.cwd }, planningHome: { root: options.cwd }, changeRoot: `openspec/changes/${args[2]}`, artifactPaths: {} });
      if (args[0] === "doctor") return '{"references":[]}';
      throw new Error(`Unexpected OpenSpec call ${args}`);
    }
    return execute(command, args, options);
  });
  syncBuiltinESMExports(); t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  return { ...f, calls, selection: { storeRoot: f.storeRoot, featureId: "product" } };
}
test("coordination service discovers feature scopes and saves only a draft with independent next steps", t => {
  const f = coordinated(t), target = discoverStoreSettings({ storeRoot: f.storeRoot }).find(t => t.kind === "coordination");
  assert.equal(target.selection.featureId, "product"); assert.equal(target.editable, true);
  const p = patch(["components", "api", "settings", "maxFixRounds"], 4), head = git(f.storeRoot, "rev-parse", "HEAD");
  const preview = editCoordinationSettings(f.selection, p);
  assert.equal(preview.applied, false); assert.equal(preview.impacts.length, 2);
  assert.ok(preview.nextSteps.some(s => /approve.*--dry-run/.test(s)));
  assert.ok(preview.nextSteps.some(s => /--approved-by/.test(s)));
  assert.equal(editCoordinationSettings(f.selection, p, preview.token).applied, true);
  assert.equal(git(f.storeRoot, "rev-parse", "HEAD"), head);
  assert.equal(JSON.parse(readFileSync(target.path)).components.api.settings.maxFixRounds, 4);
  assert.equal(readdirSync(join(f.storeRoot, "runner/features/product")).some(p => p === "approvals" || p === "assignments"), false);
  assert.ok(f.calls.length > 0); assert.ok(f.calls.every(args => ["status", "doctor"].includes(args[0])));
});
test("coordination service rejects stale HEAD/source, wrong branch, mismatch and exact task override drift", t => {
  const f = coordinated(t), p = patch(["components", "api", "settings", "maxFixRounds"], 3);
  const preview = editCoordinationSettings(f.selection, p);
  git(f.storeRoot, "commit", "--allow-empty", "-m", "Concurrent head");
  assert.throws(() => editCoordinationSettings(f.selection, p, preview.token), /stale/);
  assert.throws(() => editCoordinationSettings(f.selection, patch(["components", "api", "settings", "verifyIntegration"], [["echo", "changed"]])), /committed component plan/);
  assert.throws(() => editCoordinationSettings(f.selection, { changes: [{ path: ["components", "api", "settings", "tasks", "1.1", "harness"], value: "codex" }, { path: ["components", "api", "settings", "tasks", "1.1", "model"], value: "different" }, { path: ["components", "api", "settings", "tasks", "1.1", "effort"], value: "high" }] }), /committed plan resolution/);
  git(f.storeRoot, "checkout", "-b", "draft");
  assert.throws(() => editCoordinationSettings(f.selection, p), /coordination branch/);
});
test("missing coordination manifest is inspect-only with concrete init guidance", t => {
  const f = storePlanningFixture(t), selection = { storeRoot: f.storeRoot, featureId: "missing" };
  const target = discoverStoreSettings(selection).find(t => t.kind === "coordination");
  assert.equal(target.editable, false); assert.match(target.reason, /coordination init missing.*--file.*--expected-head.*--operation/);
  assert.throws(() => editCoordinationSettings(selection, patch(["verification"], [])), /initialize separately/);
});


test("coordination service refuses preexisting structural draft changes and immutable evidence tampering", t => {
  const f = coordinated(t), path = join(f.storeRoot, "runner/features/product/manifest.yaml"), original = readFileSync(path), draft = JSON.parse(original);
  draft.components.api.repository = "other";
  writeFileSync(path, JSON.stringify(draft));
  assert.throws(() => editCoordinationSettings(f.selection, patch(["components", "api", "settings", "maxFixRounds"], 3)), /structural|identity/i);
  assert.equal(JSON.parse(readFileSync(path)).components.api.repository, "other");
});


import { CoordinationStore, stableDigest } from "../dist/coordination-state.js";
import { pinStorePlan } from "../dist/planning-source.js";
import { pinContext } from "../dist/openspec-context.js";
async function addApproval(f, t) {
  installDiscoveryProviders(t, f.dir);
  git(f.code, "config", "openspec-runner.repository", "api");
  const web = join(f.dir, "web"); mkdirSync(web);
  git(web, "init", "-b", "main"); git(web, "config", "user.name", "Test"); git(web, "config", "user.email", "test@example.test");
  git(web, "config", "openspec-runner.repository", "web"); git(web, "commit", "--allow-empty", "-m", "Web base");
  const c = new Coordination({ root: f.storeRoot, featureId: "product", repositories: { contracts: f.storeRoot, api: f.code, web }, execute: f.input().execute });
  const contract = { repository: "contracts", context: { implementationRoot: f.code, planningRoot: f.storeRoot, changeRoot: join(f.storeRoot, "openspec/changes/shared"), change: "shared", source: "store", storeId: "team", artifactPaths: [], references: [] } };
  const preview = c.approvalPreview({ contract });
  await c.approve({ contract, id: "approval", operationId: "approve", expectedHead: git(f.storeRoot, "rev-parse", "HEAD"), token: preview.token, approvedBy: "user" });
  return { store: c.store, approval: c.snapshot().records.find(record => record.kind === "approval") };
}

test("coordination draft save replays existing approval and leaves immutable bytes unchanged", async t => {
  const f = coordinated(t), { store } = await addApproval(f, t), path = join(f.storeRoot, "runner/features/product/approvals/approval.json"), before = readFileSync(path);
  const p = patch(["components", "api", "settings", "maxFixRounds"], 5), preview = editCoordinationSettings(f.selection, p);
  assert.equal(editCoordinationSettings(f.selection, p, preview.token).applied, true);
  assert.deepEqual(readFileSync(path), before); assert.equal(store.readSnapshot().records.length, 1);
  assert.equal(store.readSnapshot().records[0].components.api.settings.maxFixRounds, 2);
  writeFileSync(path, Buffer.concat([before, Buffer.from("\n")]));
  assert.throws(() => editCoordinationSettings(f.selection, p), /Immutable coordination record/);
});
test("coordination settings block active authoritative assignments and uncertain operations", async t => {
  const f = coordinated(t), { store, approval } = await addApproval(f, t);
  store.writeRecord({ expectedHead: git(f.storeRoot, "rev-parse", "HEAD"), record: { version: 2, kind: "assignment", id: "assignment-api", operationId: "assign", featureId: "product", createdAt: "2026-11-28T12:01:00Z", approvalId: approval.id, componentId: "api", owner: "alice", ...approval.components.api, contract: approval.contract, dependencies: [] } });
  const p = patch(["components", "api", "settings", "maxFixRounds"], 4), before = readFileSync(join(f.storeRoot, "runner/features/product/manifest.yaml")), preview = editCoordinationSettings(f.selection, p);
  assert.ok(preview.impacts.some(i => i.blockers.some(b => /Active assignment/.test(b))));
  assert.throws(() => editCoordinationSettings(f.selection, p, preview.token), /blocked.*active assignments/);
  assert.deepEqual(readFileSync(join(f.storeRoot, "runner/features/product/manifest.yaml")), before);
});

test("coordination separate approval check blocks dirty draft and requires explicit map", async t => {
  const f = coordinated(t), module = await import("../dist/coordination-settings.js");
  assert.equal(typeof module.coordinationApprovalCheckObservation, "function");
  assert.throws(() => module.coordinationApprovalCheckObservation(f.selection), /map/i);
});

test("coordination CLI reads canonical feature scope and dry-runs a typed patch", t => {
  const f = coordinated(t), bin = join(f.dir, "bin"); mkdirSync(bin);
  const source = 'const args=process.argv.slice(2);if(args[0]==="status")console.log(JSON.stringify({root:{source:"nearest",path:process.cwd()},planningHome:{root:process.cwd()},changeRoot:"openspec/changes/"+args[2],artifactPaths:{}}));else if(args[0]==="doctor")console.log("{\\"references\\":[]}");else process.exit(2);';
  writeFileSync(join(bin, "openspec.cjs"), source.replace('"{\\"references\\":[]}"', 'JSON.stringify({references:[]})'));
  writeFileSync(join(bin, "openspec.cmd"), '@echo off\r\nnode "%~dp0openspec.cjs" %*\r\n');
  const env = { ...process.env }; for (const key of Object.keys(env)) if (key.toLowerCase() === "path") delete env[key]; env.PATH = `${bin}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? process.env.Path}`;
  const args = [join(process.cwd(), "bin/openspec-runner.js"), "store-settings", "--store", f.storeRoot, "--kind", "coordination", "--feature", "product", "--json"];
  const read = JSON.parse(childProcess.execFileSync(process.execPath, args, { cwd: f.storeRoot, encoding: "utf8", env })); assert.equal(read.target.selection.featureId, "product");
  if (process.platform === "win32") {
    const preview = JSON.parse(childProcess.execFileSync(process.execPath, [...args, "--file", "-", "--dry-run"], { cwd: f.storeRoot, encoding: "utf8", env, input: JSON.stringify(patch(["components", "api", "settings", "maxFixRounds"], 3)) }));
    assert.equal(preview.applied, false); assert.equal(preview.changes[0].value, 3);
  }
});


function checkMap(f) {
  git(f.code, "config", "openspec-runner.repository", "api");
  const web = join(f.dir, "web"); mkdirSync(web); git(web, "init", "-b", "main"); git(web, "config", "user.name", "Test"); git(web, "config", "user.email", "t@example.test"); git(web, "config", "openspec-runner.repository", "web"); git(web, "commit", "--allow-empty", "-m", "Base");
  const mapPath = join(f.dir, "map.json"); writeFileSync(mapPath, JSON.stringify({ contracts: f.storeRoot, api: f.code, web }));
  return { ...f.selection, mapPath };
}
test("separate approval observation binds committed heads/bytes and blocks draft manifests", async t => {
  const f = coordinated(t), selection = checkMap(f), { coordinationApprovalCheckObservation } = await import("../dist/coordination-settings.js");
  const first = coordinationApprovalCheckObservation(selection);
  const path = join(f.storeRoot, "runner/features/product/manifest.yaml"); writeFileSync(path, readFileSync(path) + "\n");
  assert.throws(() => coordinationApprovalCheckObservation(selection), /committed/);
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "New draft committed");
  assert.notEqual(coordinationApprovalCheckObservation(selection).token, first.token);
});
test("trusted separate approval check uses exact argv and discards results after input changes", async t => {
  const f = coordinated(t), selection = checkMap(f), { runDashboardAction } = await import("../dist/dashboard-action-runner.js"), { actionsFor } = await import("../dist/dashboard-actions.js");
  const target = discoverStoreSettings(selection).find(t => t.kind === "coordination"), snapshot = { repository: { root: f.storeRoot }, settings: { targets: [target], stale: false }, features: [], tasks: [], assignments: [], sessions: [], sources: {}, errors: [] };
  const action = actionsFor(snapshot, "project").find(a => a.id === "project:store-settings"), signal = new AbortController().signal, head = git(f.storeRoot, "rev-parse", "HEAD"), spawn = childProcess.spawn;
  let mutate = false, observed;
  const mock = t.mock.method(childProcess, "spawn", (command, args, options) => { observed = args; const path = join(f.storeRoot, "runner/features/product/manifest.yaml"); return spawn(process.execPath, ["-e", `${mutate ? `require('node:fs').appendFileSync(${JSON.stringify(path)},'\\n');` : ""}console.log(JSON.stringify({head:${JSON.stringify(head)},token:'separate-token'}));`], options); });
  syncBuiltinESMExports(); t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const input = { settings: { targetId: target.id, operation: "approval-check" } };
  const result = await runDashboardAction({ snapshot, action, input, signal });
  assert.equal(result.settingsCheck.head, head);
  assert.deepEqual(observed.slice(1), ["coordination", "approve", "product", "--store", f.storeRoot, "--map", selection.mapPath, "--dry-run", "--json"]);
  assert.equal(result.settingsPreview, undefined); mutate = true;
  await assert.rejects(runDashboardAction({ snapshot, action, input, signal }), /stale.*discarded/i);
});

test("native imported pin blocks launch authority after committed defaults until renewed approval assignment and import", async t => {
  const f = coordinated(t), { store, approval } = await addApproval(f, t);
  const { resolveExecutionContext, assertStoreBindingAuthority } = await import("../dist/execution-context.js");
  const { componentBindingPath, expectedContextPaths } = await import("../dist/component-state.js");
  const { withStoreOwnership } = await import("../dist/store-ownership.js");
  git(f.code, "config", "openspec-runner.repository", "api");
  const makeAssignment = (id, record) => ({ version: 2, kind: "assignment", id, operationId: `assign-${id}`, featureId: "product", createdAt: "2026-11-28T12:01:00Z", approvalId: record.id, componentId: "api", owner: "alice", ...record.components.api, contract: record.contract, dependencies: [] });
  const assign = assignment => store.writeRecord({ record: assignment, expectedHead: git(f.storeRoot, "rev-parse", "HEAD") });
  const original = makeAssignment("old-assignment", approval); assign(original);
  const importBinding = assignment => {
    const execution = resolveExecutionContext({ implementationRoot: f.code, change: "demo", store: { storeRoot: f.storeRoot, featureId: "product", componentId: "api", assignmentId: assignment.id, source: assignment.planningSource } });
    const resources = { terminal: "manual", worktrees: "git", worktreeRoot: execution.worktreeRoot }, historyRevision = git(f.storeRoot, "rev-parse", "HEAD");
    const binding = { version: 1, phase: "ready", repository: "api", change: "demo", assignmentId: assignment.id, featureId: "product", historyRevision, assignment, resources, contextPaths: expectedContextPaths({ stateDir: execution.runtimeDir, assignment }), token: stableDigest({ value: { assignment, historyRevision, resources } }) };
    const path = componentBindingPath({ stateDir: execution.runtimeDir, change: "demo" }); mkdirSync(join(execution.runtimeDir, "components"), { recursive: true });
    withStoreOwnership(execution, git(f.code, "rev-parse", "HEAD"), () => writeFileSync(path, JSON.stringify(binding)));
    return { execution, path };
  };
  const imported = importBinding(original), bytes = readFileSync(imported.path);
  f.write("components/api/openspec/execution-profiles.yaml", "version: 1\nprofiles: {careful: {maxFixRounds: 8}}\n");
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Catalog only");
  assert.deepEqual(readFileSync(imported.path), bytes);
  assert.equal(assertStoreBindingAuthority(imported.execution, "demo").assignmentId, original.id);
  f.write("components/api/openspec/runner.yaml", JSON.stringify({ version: 2, defaultAgent: "codex", agents: { codex: { defaultModel: "revised", planningRules: "guidance.md" } } }));
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Revised committed defaults");
  assert.throws(() => assertStoreBindingAuthority(imported.execution, "demo"), /drifted.*renew approval/);
  assert.deepEqual(readFileSync(imported.path), bytes);
  const source = pinStorePlan({ ...f.input("api"), revision: git(f.storeRoot, "rev-parse", "HEAD") });
  const renewed = structuredClone(approval); renewed.id = "renewed"; renewed.operationId = "approve-renewed"; renewed.components.api.planningSource = source; renewed.components.api.planFingerprint = source.fingerprint;
  const { version, id, featureId, operationId, createdAt, kind, consent, ...payload } = renewed;
  renewed.consent.token = stableDigest({ value: payload });
  store.writeRecord({ record: renewed, expectedHead: git(f.storeRoot, "rev-parse", "HEAD") });
  assert.throws(() => assertStoreBindingAuthority(imported.execution, "demo"), /approval is stale/);
  store.writeRecord({ expectedHead: git(f.storeRoot, "rev-parse", "HEAD"), record: { version: 2, kind: "event", id: "revoke-old", operationId: "revoke-old", featureId: "product", createdAt: "2026-11-28T12:02:00Z", sequence: 1, type: "revoked", componentId: "api", assignmentId: original.id, reason: "Renew committed settings" } });
  const next = makeAssignment("new-assignment", renewed); assign(next);
  assert.throws(() => assertStoreBindingAuthority(imported.execution, "demo"), /stale/);
  const replacement = importBinding(next);
  assert.equal(assertStoreBindingAuthority(replacement.execution, "demo").assignmentId, next.id);
  assert.equal(original.planningSource.files.find(file => file.path.endsWith("runner.yaml")).content.includes("revised"), false);
});


import { previewExecutionProfile, profilePatch } from "../dist/execution-profile-cli.js";
test("Store execution template commits concrete settings through the coordination editor", async t => {
  const f = coordinated(t);
  f.write("components/api/openspec/execution-profiles.yaml", "version: 1\nprofiles:\n  careful: {maxFixRounds: 4}\n");
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Catalog");
  const draft = previewExecutionProfile({ id: "careful", store: f.storeRoot, feature: "product", component: "api", change: "demo", settings: {} }, f.storeRoot);
  const { patch, evidence } = profilePatch(draft.manifestPatch, draft.manifestPath, f.storeRoot);
  const edit = token => editCoordinationSettings(f.selection, patch, token, evidence);
  const token = edit().token;
  assert.ok(edit(token).applied);
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Reviewed manifest");
  const { approval } = await addApproval(f, t);
  assert.equal(approval.components.api.settings.maxFixRounds, 4);
  f.write("components/api/openspec/execution-profiles.yaml", "invalid");
  const manifest = new CoordinationStore({ root: f.storeRoot, featureId: "product" }).readManifest();
  assert.equal(manifest.components.api.settings.maxFixRounds, 4);
  assert.equal(manifest.components.web.settings.maxFixRounds, 2);
});
