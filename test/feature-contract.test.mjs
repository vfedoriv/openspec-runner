import { test } from "node:test";
import { linuxPidfdOptions } from "./helpers/linux-pidfd-support.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blocking, featureActive, featurePath, readFeature, settingsIdentity, validateFeatureReport } from "../dist/feature-state.js";
import { resolveFeatureApprovalSettings } from "../dist/feature.js";

test("managed role resolution preserves explicit task settings and Claude default effort", () => {
  const plan = {
    agent: "codex", config: { agents: {} },
    tasks: [{ id: "1.1" }, { id: "1.2" }],
    assignments: {
      "1.1": { dependsOn: [], parallel: false },
      "1.2": { model: "pinned", effort: "high", dependsOn: [], parallel: false },
    },
  };
  const input = {
    implementation: { harness: "codex", model: "changed-default", effort: "medium" },
    review: { harness: "claude", model: "sonnet" },
    repair: { harness: "codex", model: "repair", effort: "high" },
  };
  const resolved = resolveFeatureApprovalSettings({ plan, input });
  assert.deepEqual(Object.values(resolved.tasks).map(task => [task.model, task.effort]), [
    ["changed-default", "medium"], ["pinned", "high"],
  ]);
  assert.equal(resolved.review.effort, undefined);
  assert.equal(resolved.repair.harness, "codex");
  assert.throws(() => resolveFeatureApprovalSettings({
    plan, input: { ...input, implementation: { harness: "codex", model: "changed-default" } },
  }), /explicit Codex effort/);
});

const report = () => ({ attempt: "job", session: "session", outcome: "completed", head: "a".repeat(40),
  fingerprint: "fingerprint", summary: "Reviewed", verification: ["Checked acceptance criteria"], findings: [] });
const finding = category => ({ id: "F1", category, location: "src/example.ts:12", impact: "Concrete effect", correction: "Suggested correction" });

test("review category policy blocks behavior/safety failures but permits advisory findings", () => {
  for (const category of ["correctness", "security", "spec", "verification"]) assert.equal(blocking(finding(category)), true);
  for (const category of ["style", "improvement"]) assert.equal(blocking(finding(category)), false);
});

test("review reports require evidence and complete unique actionable findings", () => {
  validateFeatureReport(report(), "review");
  for (const bad of [null, {}, { ...report(), verification: [] }, { ...report(), findings: undefined },
    { ...report(), findings: [finding("unknown")] }, { ...report(), findings: [finding("spec"), finding("spec")] },
    { ...report(), findings: [{ ...finding("security"), impact: " " }] }]) {
    assert.throws(() => validateFeatureReport(bad, "review"));
  }
  validateFeatureReport({ ...report(), findings: [finding("spec")] }, "review");
});

test("repair reports cannot claim completion without a full commit; blocked reports retain evidence", () => {
  assert.throws(() => validateFeatureReport(report(), "repair"), /commit SHA/);
  validateFeatureReport({ ...report(), commit: "b".repeat(40) }, "repair");
  validateFeatureReport({ ...report(), outcome: "blocked", summary: "Needs a spec change", findings: undefined }, "repair");
});

test("execution identity binds effort, context, policy and execution settings", () => {
  const a = { harness: "codex", model: "model-a", effort: "high" };
  assert.equal(settingsIdentity(a, null), settingsIdentity({ model: "model-a", harness: "codex", effort: "high", sources: ["different provenance"] }, null));
  for (const b of [{ ...a, model: "model-b" }, { ...a, harness: "claude" }, { ...a, effort: "low" },
    { ...a, contextWindowTokens: 128000 }, { ...a, options: { permissionMode: "default" } }]) assert.notEqual(settingsIdentity(a, null), settingsIdentity(b, null));
});

test("accepted reports do not free a feature job until its supervisor acknowledges exit", () => {
  assert.equal(featureActive({ phase: "completed", worker: { token: "x" } }), true);
  assert.equal(featureActive({ phase: "failed", worker: { exitedAt: "now" } }), false);
  assert.equal(featureActive({ phase: "preparing" }), true);
});

test("feature names cannot escape runtime storage and invalid state fails closed", t => {
  const dir = mkdtempSync(join(tmpdir(), "feature contract "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ["../outside", "a/b", "", "a\\b"]) assert.throws(() => featurePath(dir, name));
  mkdirSync(join(dir, "features"));
  assert.equal(readFeature(dir, "demo"), undefined);
  writeFileSync(featurePath(dir, "demo"), JSON.stringify({ version: 999, change: "demo", jobs: [] }));
  assert.throws(() => readFeature(dir, "demo"), /Invalid or unsupported/);
});

import { recoveryFixture } from "./helpers/copilot-recovery-fixture.mjs";
import { Feature } from "../dist/feature.js";
import { existsSync, readFileSync } from "node:fs";
test("public Linux feature cancellation retains failed job and permits explicit new review", { ...linuxPidfdOptions, timeout: 30000 }, async t => {
  const x = await recoveryFixture(t, true);
  assert.throws(x.preview, /active/i);
  x.prepare(); x.reconcile(); x.reconcile();
  const j = x.current();
  assert.equal(j.phase, "failed"); assert.equal(j.worker.exitCode, null); assert.equal(j.worker.launcher.exitCode, null);
  assert.equal(j.worker.completion, undefined); assert.equal(j.session, 'session-'+j.id);
  assert.ok(existsSync(j.path)); assert.ok(existsSync(j.worker.log));
  x.preview(); const next = await x.f.launch("demo", "review", true); assert.notEqual(next.id, j.id);
  const before = JSON.stringify(x.f.read("demo"));
  const old = new Feature(j.path);
  assert.throws(() => old.report("demo",j.id,j.report), /current|job|superseded/i);
  await assert.rejects(old.worker("demo",j.id), /current|job|started|ready|superseded/i);
  assert.throws(x.prepare, /current exact/i);
  assert.equal(JSON.stringify(x.f.read("demo")),before);
});

 test("task harness defaults do not inherit same-model role effort or context", async () => {
 const { getHarness } = await import("../dist/harnesses/registry.js");
 for (const harness of ["codex", "claude"]) {
  const settings = getHarness(harness).resolveSettings({ model: "same", effort: null, contextWindowTokens: null, dependsOn: [], parallel: false }, { harness, model: "same", effort: "high", contextWindowTokens: 128000 });
  assert.equal(settings.effort, undefined);
  assert.equal(settings.contextWindowTokens, undefined);
 }
});

 test("policy digest is part of settings identity and missing prior snapshots reject", async t => {
  const { createModelPolicySnapshot } = await import("../dist/model-policy.js");
  const { decodeState } = await import("../dist/runner.js");
  const settings = { harness: "claude", model: "same", effort: "high", contextWindowTokens: 128000 };
  const policy = createModelPolicySnapshot({ version: 1, harnesses: {} });
  assert.notEqual(settingsIdentity(settings, null), settingsIdentity(settings, policy));
  assert.equal(settingsIdentity(settings, policy), settingsIdentity({ ...settings, sources: ["new discovery"] }, structuredClone(policy)));
  assert.throws(() => decodeState({ version: 2, change: "demo", attempts: [{ id: "old", task: "1.1" }], batches: [] }), /regenerate/);
  const dir = mkdtempSync(join(tmpdir(), "old feature contract "));
  t.after(() => rmSync(dir, { recursive: true, force: true })); mkdirSync(join(dir, "features"));
  writeFileSync(featurePath(dir, "demo"), JSON.stringify({ version: 1, change: "demo", approvalHistory: [{}], jobs: [] }));
  assert.throws(() => readFeature(dir, "demo"), /regenerate/);
 });

 test("reservations copy approved policy and task type and do not reread live defaults", async t => {
  const { featureFixture, git } = await import("./helpers/feature-fixture.mjs");
  const { readFileSync } = await import("node:fs");
  const { root, r, f, approve } = featureFixture(t, { unchecked: true });
  const policyPath = join(root, "openspec/model-policy.yaml");
  writeFileSync(policyPath, "version: 1\nharnesses: {}\n");
  const path = join(root, "openspec/changes/demo/execution.yaml");
  writeFileSync(path, 'version: 2\ntasks:\n  "1.1": {taskType: routine}\n');
  git(root, "add", "."); git(root, "commit", "-m", "Policy and task type");
  const approval = await approve();
  const [attempt] = await r.launch("demo", ["1.1"]);
  assert.deepEqual(attempt.modelPolicy, approval.modelPolicy);
  assert.equal(attempt.taskType, "routine");
  writeFileSync(policyPath, "malformed: live-policy\n");
  assert.deepEqual(r.read("demo").attempts[0].modelPolicy, approval.modelPolicy);
  assert.deepEqual(f.read("demo").approval.modelPolicy, approval.modelPolicy);
  assert.equal(readFileSync(path, "utf8").includes("taskType"), true);
 });
 test("complete role settings reject null effort and context", () => {
  const plan = { agent: "claude", config: { agents: {} }, tasks: [], assignments: {} };
  const role = { harness: "claude", model: "same" };
  for (const override of [{ effort: null }, { contextWindowTokens: null }]) assert.throws(() => resolveFeatureApprovalSettings({ plan, input: { implementation: { ...role, ...override }, review: role, repair: role } }));
 });

 test("delegated import policy reaches approvedFeature and task launch preview", { timeout: 180000 }, async t => {
  if (process.platform === "win32" && !process.env.OPENSPEC_TEST_STANDARD_CHILD) {
    const { execFileSync } = await import("node:child_process");
    const { fileURLToPath } = await import("node:url");
    const output = execFileSync("pwsh.exe", ["-NoProfile", "-NonInteractive", "-File", fileURLToPath(new URL("./helpers/standard-windows-child.ps1", import.meta.url))], {
      input: JSON.stringify({ node: process.execPath, args: ["--test", "--test-name-pattern=delegated import policy", fileURLToPath(import.meta.url)] }),
      encoding: "utf8", windowsHide: true, timeout: 170000,
    });
    assert.match(output, /pass 3/);
    return;
  }
  const { storeFeatureFixture } = await import("./helpers/store-feature-fixture.mjs");
  const { Feature } = await import("../dist/feature.js");
  const { approvedFeature } = await import("../dist/feature-state.js");
  for (const present of [false, true]) await t.test(present ? "present policy" : "null policy", async t => {
    const fixture = await storeFeatureFixture(t, "codex", { modelPolicy: present });
    const { codexHarness } = await import("../dist/harnesses/codex.js");
    const { readComponentBinding } = await import("../dist/component-state.js");
    const capabilities = codexHarness.capabilities;
    codexHarness.capabilities = async () => ({ harness: "codex", supported: true, supportedEfforts: ["high"], features: { effort: true } });
    try {
      await assert.rejects(fixture.component.import({ ...fixture.selection, token: fixture.preview.token }), /effort/);
      assert.equal(readComponentBinding({ stateDir: fixture.execution.runtimeDir, change: "demo" }), undefined);
    } finally { codexHarness.capabilities = capabilities; }
    const binding = await fixture.component.import({ ...fixture.selection, token: fixture.preview.token });
    assert.equal(binding.phase, "ready");
    const feature = new Feature(fixture.code, undefined, fixture.execution);
    const approval = approvedFeature(feature.repo.stateDir, feature.runner.plan("demo"));
    assert.deepEqual(approval.approval.modelPolicy, binding.assignment.modelPolicy);
    assert.equal(approval.approval.modelPolicy === null, !present);
    const preview = feature.runner.preview("demo", ["1.1"]);
    assert.equal(preview.tasks[0].settings.model, "test-model");
  });
 });
