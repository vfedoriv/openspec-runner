import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, chmodSync, readdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { deliveredStoreFixture } from "./helpers/store-coordination-fixture.mjs";
import { git } from "./helpers/store-planning-fixture.mjs";
import { codexHarness } from "../dist/harnesses/codex.js";
import { pinStorePlan, loadSourcePlan } from "../dist/planning-source.js";
import { satisfiedTaskSnapshot } from "../dist/satisfied-tasks.js";
import { Component } from "../dist/component.js";
import { Feature } from "../dist/feature.js";
import { restoreWindowsContext, windowsContextRequest } from "../dist/windows-context.js";

function fakeCapabilities(t) {
  const capabilities = codexHarness.capabilities, models = codexHarness.models;
  codexHarness.capabilities = async () => ({ harness: "codex", installed: true, supported: true, reasons: [], supportedEfforts: ["low"],
    features: { effort: true, supervisedExecution: true, sessionOwnership: true, workerReports: true } });
  codexHarness.models = async () => ({ status: "unavailable", exhaustive: false });
  t.after(() => { codexHarness.capabilities = capabilities; codexHarness.models = models; });
}

test("satisfied baseline rejects unaccepted revoked wrong-base and changed-scope evidence", async t => {
  fakeCapabilities(t);
  const f = await deliveredStoreFixture(t, ["api"], { finalize: false });
  const snapshot = f.c.snapshot(), source = pinStorePlan({ ...f.input(), revision: f.head() }), plan = loadSourcePlan(source);
  const contract = snapshot.records.find(record => record.kind === "approval").contract;
  const args = { snapshot, source, plan, contract, componentId: "api", root: f.code, base: git(f.code, "rev-parse", "HEAD") };
  const baseline = satisfiedTaskSnapshot(args);
  assert.equal(baseline.satisfiedTasks.length, 1);
  assert.equal(baseline.satisfiedTasks[0].mergeId, "merge-api");
  const original = snapshot.records.find(record => record.kind === "assignment");
  assert.deepEqual(satisfiedTaskSnapshot({ ...args, base: original.base }).satisfiedTasks, []);
  assert.deepEqual(satisfiedTaskSnapshot({ ...args, contract: { ...contract, files: [...contract.files, { path: "openspec/specs/new/spec.md", content: "New shared requirement" }] } }).satisfiedTasks, []);
  const claims = { ...snapshot, records: snapshot.records.filter(record => record.kind !== "event" || !["accepted", "merged"].includes(record.type)) };
  assert.deepEqual(satisfiedTaskSnapshot({ ...args, snapshot: claims }).satisfiedTasks, []);
  const accepted = snapshot.records.find(record => record.kind === "event" && record.type === "accepted");
  const revoke = { ...accepted, id: "early-revoke", operationId: "early-revoke", type: "revoked", reason: "Owner revoked", sequence: 1 };
  delete revoke.submissionId; delete revoke.commit; delete revoke.verification;
  const before = { ...snapshot, records: [...snapshot.records.filter(record => record.kind !== "event"), revoke, { ...accepted, sequence: 2 }] };
  assert.deepEqual(satisfiedTaskSnapshot({ ...args, snapshot: before }).satisfiedTasks, []);
  const after = { ...snapshot, records: [...snapshot.records, { ...revoke, sequence: 3 }] };
  assert.equal(satisfiedTaskSnapshot({ ...args, snapshot: after }).satisfiedTasks.length, 1, "completed delivery survives a later revocation");
  const revokedAcceptance = { ...snapshot, records: [...snapshot.records.filter(record => record.kind !== "event" || record.type !== "merged"), { ...revoke, sequence: 3 }] };
  assert.deepEqual(satisfiedTaskSnapshot({ ...args, snapshot: revokedAcceptance }).satisfiedTasks, []);
  const acceptedOnly = { ...snapshot, records: snapshot.records.filter(record => record.kind !== "event" || record.type !== "merged") };
  assert.equal(satisfiedTaskSnapshot({ ...args, snapshot: acceptedOnly }).satisfiedTasks.length, 1);
  const invalidated = { ...snapshot, records: [...snapshot.records, { ...revoke, id: "invalidated", operationId: "invalidated", type: "invalidated", sequence: 3 }] };
  delete invalidated.records.at(-1).assignmentId;
  assert.deepEqual(satisfiedTaskSnapshot({ ...args, snapshot: invalidated }).satisfiedTasks, []);
  f.write("components/api/openspec/changes/demo/execution.yaml", JSON.stringify({ version: 2, tasks: { "1.1": { model: "future", effort: "high", contextWindowTokens: 128000, taskType: "careful" } } }));
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Change future settings only");
  const settingsOnly = pinStorePlan({ ...f.input(), revision: f.head() });
  assert.equal(satisfiedTaskSnapshot({ ...args, source: settingsOnly, plan: loadSourcePlan(settingsOnly) }).satisfiedTasks.length, 1);
  f.write("components/api/openspec/specs/contract/spec.md", "Changed acceptance meaning\n");
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Change task scope");
  const changed = pinStorePlan({ ...f.input(), revision: f.head() });
  assert.deepEqual(satisfiedTaskSnapshot({ ...args, source: changed, plan: loadSourcePlan(changed) }).satisfiedTasks, []);
});

test("delivered baseline checks component dependency scope and authoritative upstream commits", async t => {
  fakeCapabilities(t);
  const f = await deliveredStoreFixture(t, ["api", "web"], { finalize: false, dependencies: { web: [{ componentId: "api", milestone: "merged" }] } });
  const source = pinStorePlan({ ...f.input("web"), revision: f.head() }), plan = loadSourcePlan(source);
  const snapshot = f.c.snapshot(), contract = snapshot.records.find(record => record.kind === "approval").contract;
  const args = { snapshot, contract, source, plan, componentId: "web", root: f.roots.web, base: git(f.roots.web, "rev-parse", "HEAD") };
  assert.equal(satisfiedTaskSnapshot(args).satisfiedTasks.length, 1);
  const changed = structuredClone(snapshot); changed.manifest.components.web.dependencies[0].milestone = "accepted";
  assert.deepEqual(satisfiedTaskSnapshot({ ...args, snapshot: changed }).satisfiedTasks, []);
  const removed = structuredClone(snapshot); removed.manifest.components.web.dependencies = [];
  assert.deepEqual(satisfiedTaskSnapshot({ ...args, snapshot: removed }).satisfiedTasks, []);
  const advanced = structuredClone(snapshot), previousMerge = snapshot.records.find(record => record.kind === "event" && record.id === "merge-api");
  advanced.records.push({ ...previousMerge, id: "advanced-upstream", operationId: "advanced-upstream", sequence: 5, deliveryCommit: snapshot.records.find(record => record.kind === "assignment" && record.componentId === "api").base });
  assert.deepEqual(satisfiedTaskSnapshot({ ...args, snapshot: advanced }).satisfiedTasks, []);
  const renewal = f.c.approvalPreview({ contract: f.contract });
  await f.c.approve({ contract: f.contract, id: "harmless-renewal", operationId: "harmless-renewal", expectedHead: f.head(), token: renewal.token, approvedBy: "user" });
  assert.equal(satisfiedTaskSnapshot({ ...args, snapshot: f.c.snapshot() }).satisfiedTasks.length, 1, "pinned unchanged upstream baseline permits harmless approval renewal");
  f.event({ id: "upstream-invalidated", operationId: "upstream-invalidated", type: "invalidated", componentId: "api", reason: "Upstream contract changed" });
  assert.deepEqual(satisfiedTaskSnapshot({ ...args, snapshot: f.c.snapshot() }).satisfiedTasks, []);
});

test("renewed shared policy pins delivered unchecked tasks and prevents imported redispatch", { timeout: 180000 }, async t => {
  if (process.platform === "win32" && !process.env.OPENSPEC_TEST_STANDARD_CHILD) {
    const output = execFileSync("pwsh.exe", ["-NoProfile", "-NonInteractive", "-File", fileURLToPath(new URL("./helpers/standard-windows-child.ps1", import.meta.url))], {
      input: JSON.stringify({ node: process.execPath, args: ["--test", "--test-name-pattern=renewed shared policy", fileURLToPath(import.meta.url)] }),
      encoding: "utf8", windowsHide: true, timeout: 170000,
    });
    assert.match(output, /fail 0/); return;
  }
  fakeCapabilities(t);
  const cleanups = []; let binding, execution;
  const f = await deliveredStoreFixture({ after(fn) { cleanups.push(fn); } }, ["api"], { finalize: false });
  t.after(() => {
    if (binding && process.platform === "win32") restoreWindowsContext(windowsContextRequest(execution.runtimeDir, binding));
    if (binding && process.platform !== "win32") {
      const unlock = path => { const stat = lstatSync(path); chmodSync(path, stat.isDirectory() ? 0o755 : 0o644); if (stat.isDirectory()) for (const name of readdirSync(path)) unlock(join(path, name)); };
      for (const path of binding.contextPaths) if (existsSync(path)) unlock(path);
    }
    for (const cleanup of cleanups) cleanup();
  });
  f.c.revoke({ id: "revoke-delivered", operationId: "revoke-delivered", expectedHead: f.head(), assignmentId: "assignment-api", reason: "Renew completed assignment" });
  const taskPath = join(f.storeRoot, "components/api/openspec/changes/demo/tasks.md");
  // Completion-marker synchronization is not authoritative receipt evidence.
  writeFileSync(taskPath, readFileSync(taskPath, "utf8").replace(/\[[xX]\]/g, "[ ]"));
  f.write("components/api/openspec/model-policy.yaml", stringify({ version: 1, harnesses: { codex: {
    access: { deny: ["api"] }, taskTypes: [{ id: "careful" }], profiles: [{ id: "careful", model: "future", effort: "low" }],
    rules: [{ id: "typed", role: "implementation", taskType: "careful", allowedProfiles: ["careful"] }],
  } } }));
  const manifest = f.c.snapshot().manifest, role = { harness: "codex", model: "future", effort: "low" };
  manifest.components.api.settings = { ...manifest.components.api.settings, implementation: role, review: role, repair: role };
  writeFileSync(join(f.storeRoot, "runner/features/product/manifest.yaml"), stringify(manifest));
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Renew future policy and roles");
  const preview = f.c.approvalPreview({ contract: f.contract });
  assert.equal(preview.components.api.satisfiedTasks[0].task, "1.1");
  assert.equal(preview.components.api.settings.tasks["1.1"].model, "api");
  await f.c.approve({ contract: f.contract, id: "renewed", operationId: "renewed", expectedHead: f.head(), token: preview.token, approvedBy: "user" });
  const request = { contract: f.contract, componentId: "api", owner: "owner" };
  f.c.assign({ ...request, id: "replacement", operationId: "replacement", expectedHead: f.head(), token: f.c.assignmentPreview(request).token });
  const component = new Component({ root: f.code, repository: "api", execute: f.input().execute });
  const selection = { storeRoot: f.storeRoot, featureId: "product", assignmentId: "replacement", owner: "owner" };
  execution = component.assignmentContext(selection).execution;
  const inspected = await component.inspect({ ...selection, resources: { terminal: "manual", worktrees: "git", worktreeRoot: execution.worktreeRoot } });
  binding = await component.import({ ...selection, resources: inspected.resources, token: inspected.token });
  const feature = new Feature(f.code, undefined, execution);
  assert.deepEqual(feature.read("demo").approval.satisfiedTasks, binding.assignment.satisfiedTasks);
  assert.deepEqual(feature.runner.read("demo").baseline, ["1.1"]);
  assert.throws(() => feature.runner.preview("demo", ["1.1"]), /already satisfied/);
  assert.equal(readFileSync(join(f.storeRoot, "components/api/openspec/changes/demo/tasks.md"), "utf8").includes("[ ]"), true);
});
