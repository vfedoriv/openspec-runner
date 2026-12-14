import { test } from "node:test";
import assert from "node:assert/strict";
import { getHarness } from "../dist/harnesses/registry.js";
import { validateResolvedSettings } from "../dist/harnesses/types.js";
import { settingsIdentity } from "../dist/feature-state.js";
const base = { model: "model", dependsOn: [], parallel: false };
test("Copilot tiers inherit only from the same model and distinguish default", () => {
  const a = getHarness("copilot"), inherited = { harness: "copilot", model: "model", effort: "high", contextTier: "long_context" };
  assert.equal(a.resolveSettings(base, inherited).contextTier, "long_context");
  assert.equal(a.resolveSettings({ ...base, contextTier: null }, inherited).contextTier, undefined);
  assert.equal(a.resolveSettings({ ...base, contextTier: "default" }, inherited).contextTier, "default");
  const changed = a.resolveSettings({ ...base, model: "other" }, inherited);
  assert.equal(changed.effort, undefined);
  assert.equal(changed.contextTier, undefined);
  assert.throws(() => a.resolveSettings({ ...base, model: "other" }, { ...inherited, contextWindowTokens: 123 }), /context/i);
});
test("resolved settings reject invalid context dimensions", () => {
  for (const settings of [{ harness: "copilot", contextTier: null }, { harness: "copilot", contextWindowTokens: 100 }, { harness: "codex", contextTier: "default" }, { harness: "copilot-vscode", contextTier: "default" }]) assert.throws(() => validateResolvedSettings({ model: "model", ...settings }));
});
test("tier-only edits alter identity", () => {
  const s = { harness: "copilot", model: "model" };
  assert.notEqual(settingsIdentity(s, null), settingsIdentity({ ...s, contextTier: "default" }, null));
});

import { assignmentsFrom, projectPlanFiles, configFrom } from "../dist/plan.js";
import { coordinationSettingsPatch } from "../dist/coordination-settings.js";
import { decodeManifest } from "../dist/coordination-state.js";
import { resolveFeatureApprovalSettings } from "../dist/feature.js";
import { createHash } from "node:crypto";

const role = { harness: "copilot", model: "model", effort: "high", contextTier: "long_context" };
function manifest() {
  return { version: 2, featureId: "feature", storeId: "team", sharedChange: "shared", coordinationBranch: "main", components: {
    api: { repository: "api", change: "demo", deliveryBranch: "main", dependencies: [], planning: { repository: "contracts", openspecRoot: "components/api/openspec" },
      settings: { implementation: role, review: role, repair: role, tasks: { "1.1": role }, maxFixRounds: 2, setup: [], verifyIntegration: [] } },
  }, taskMapping: { "1.1": [{ type: "merged", componentId: "api" }] }, verification: [], completion: { requireAllMerged: true } };
}
const bytes = () => Buffer.from(JSON.stringify(manifest()));
const path = ["components", "api", "settings", "implementation"];
test("task parsing preserves absent null and explicit tiers", () => {
  for (const contextTier of [undefined, null, "default", "long_context"]) {
    const result = assignmentsFrom({ version: 2, tasks: { "1.1": { ...base, ...(contextTier !== undefined ? { contextTier } : {}) } } }, [{ id: "1.1" }]);
    assert.equal(result["1.1"].contextTier, contextTier);
  }
});
test("other adapters reject explicit and inherited tiers before dropping fields", () => {
  for (const harness of ["codex", "claude"]) {
    const a = getHarness(harness);
    assert.throws(() => a.resolveSettings({ ...base, contextTier: "default" }), /tier/i);
    assert.throws(() => a.resolveSettings(base, { harness, model: "other", contextTier: "long_context" }), /tier/i);
  }
});
test("typed role patches round-trip tiers and clear dimensions on model or harness changes", () => {
  const set = coordinationSettingsPatch(bytes(), { changes: [{ path: [...path, "contextTier"], value: "default" }] }, []);
  assert.equal(set.manifest.components.api.settings.implementation.contextTier, "default");
  const removed = coordinationSettingsPatch(bytes(), { changes: [{ path: [...path, "contextTier"], remove: true }] }, []);
  assert.equal(removed.manifest.components.api.settings.implementation.contextTier, undefined);
  assert.throws(() => coordinationSettingsPatch(bytes(), { changes: [{ path: [...path, "contextTier"], value: null }] }, []));
  for (const [field, value] of [["model", "other"], ["harness", "claude"]]) {
    const changed = coordinationSettingsPatch(bytes(), { changes: [{ path: [...path, field], value }] }, []);
    assert.equal(changed.manifest.components.api.settings.implementation.contextTier, undefined);
    assert.equal(changed.manifest.components.api.settings.implementation.effort, undefined);
  }
  const preserved = coordinationSettingsPatch(bytes(), { changes: [{ path: [...path, "model"], value: "other" }, { path: [...path, "contextTier"], value: "default" }] }, []);
  assert.equal(preserved.manifest.components.api.settings.implementation.contextTier, "default");
});
test("portable manifest validates every role and task tier without accepting numeric Copilot context", () => {
  assert.equal(decodeManifest({ value: JSON.parse(JSON.stringify(manifest())) }).components.api.settings.tasks["1.1"].contextTier, "long_context");
  for (const target of ["implementation", "review", "repair", "task"]) {
    for (const mutation of [{ contextTier: null }, { contextTier: "invalid" }, { contextWindowTokens: 123 }, { harness: "codex" }]) {
      const value = structuredClone(manifest());
      Object.assign(target === "task" ? value.components.api.settings.tasks["1.1"] : value.components.api.settings[target], mutation);
      assert.throws(() => decodeManifest({ value }));
    }
  }
});
function plan(assignments = { "1.1": base }) {
  return { agent: "copilot", modelPolicy: null, tasks: [{ id: "1.1", completed: false }], assignments, config: { agents: { copilot: { defaultModel: "model" } } } };
}
test("feature approval materializes task defaults while complete omitted role tier stays omitted", () => {
  const complete = { harness: "copilot", model: "model" };
  const input = { implementation: role, review: complete, repair: complete };
  const approved = resolveFeatureApprovalSettings({ plan: plan(), input });
  assert.equal(approved.tasks["1.1"].contextTier, "long_context");
  assert.equal(approved.review.contextTier, undefined);
  const defaults = resolveFeatureApprovalSettings({ plan: plan({ "1.1": { ...base, effort: null, contextTier: null } }), input });
  assert.equal(defaults.tasks["1.1"].contextTier, undefined);
  assert.equal(defaults.tasks["1.1"].effort, undefined);
  assert.throws(() => resolveFeatureApprovalSettings({ plan: plan(), input: { ...input, review: { ...complete, contextTier: null } } }));
  assert.throws(() => resolveFeatureApprovalSettings({ plan: plan(), input: { ...input, tasks: { "1.1": { ...role, contextTier: "default" } } } }), /differ/);
});
test("Codex and Claude identity bytes retain their baseline schema", () => {
  for (const harness of ["codex", "claude"]) {
    const s = { harness, model: "model", effort: "high" };
    const canonical = { contextWindowTokens: null, effort: "high", harness, model: "model", modelPolicy: null, options: null };
    const expected = createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
    assert.equal(settingsIdentity(s, null), expected);
    assert.equal(settingsIdentity({ ...s, contextTier: undefined }, null), expected);
  }
});

import { editExecutionSettings } from "../dist/execution-settings.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { saveFeature, readFeature } from "../dist/feature-state.js";
test("task tier patches preserve default versus inherit, clear model dependencies and reject stale writes", t => {
  const root = mkdtempSync(join(tmpdir(), "copilot-tier-patch-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init");
  const directory = join(root, "openspec/changes/demo");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(root, "openspec/runner.yaml"), JSON.stringify({ version: 2, defaultAgent: "copilot", agents: { copilot: { defaultModel: "model" }, claude: { defaultModel: "other" } } }));
  writeFileSync(join(directory, "tasks.md"), "- [ ] 1.1 Example\n");
  const file = join(directory, "execution.yaml");
  const original = "version: 2\r\ntasks:\r\n  1.1:\r\n    # tier comment\r\n    model: model\r\n    effort: high\r\n    contextTier: long_context\r\n";
  writeFileSync(file, original);
  git("add", ".");
  git("-c", "user.name=Tester", "-c", "user.email=test@example.invalid", "commit", "-m", "Plan");
  const patch = value => ({ changes: [{ path: ["tasks", "1.1", "contextTier"], value }] });
  const defaults = editExecutionSettings("demo", patch(null), undefined, root);
  assert.equal(defaults.changes[0].after.contextTier, null);
  assert.equal(defaults.changes[0].effective.contextTier, undefined);
  editExecutionSettings("demo", patch(null), defaults.token, root);
  assert.match(readFileSync(file, "utf8"), /contextTier: null\r\n/);
  const removal = { changes: [{ path: ["tasks", "1.1", "contextTier"], remove: true }] };
  const inherit = editExecutionSettings("demo", removal, undefined, root);
  assert.equal(inherit.changes[0].after.contextTier, undefined);
  const explicit = editExecutionSettings("demo", patch("default"), undefined, root);
  assert.equal(explicit.changes[0].effective.contextTier, "default");
  writeFileSync(file, original);
  assert.throws(() => editExecutionSettings("demo", patch("default"), explicit.token, root), /stale/);
  assert.equal(readFileSync(file, "utf8"), original);
  const changed = editExecutionSettings("demo", { changes: [{ path: ["tasks", "1.1", "model"], value: "other" }] }, undefined, root);
  assert.equal(changed.changes[0].after.contextTier, undefined);
  assert.equal(changed.changes[0].after.effort, undefined);
  const switched = editExecutionSettings("demo", { changes: [{ path: ["agent"], value: "claude" }] }, undefined, root);
  assert.equal(switched.changes[0].after.contextTier, undefined);
  assert.equal(switched.changes[0].after.effort, undefined);
});
test("feature approval and role job snapshots retain tier after defaults change", t => {
  const root = mkdtempSync(join(tmpdir(), "copilot-tier-snapshot-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const p = plan();
  const approved = resolveFeatureApprovalSettings({ plan: p, input: { implementation: role, review: role, repair: role } });
  const approval = { ...approved, modelPolicy: null, satisfiedTasks: [] };
  const state = { version: 1, change: "demo", planningRoot: root, phase: "implementing", fixRounds: 0, approval, approvalHistory: [approval], jobs: [{ settings: approved.review, modelPolicy: null }] };
  saveFeature(root, state);
  p.config.agents.copilot.defaultModel = "new-default";
  const saved = readFeature(root, "demo");
  assert.equal(saved.approval.tasks["1.1"].contextTier, "long_context");
  assert.equal(saved.jobs[0].settings.contextTier, "long_context");
  assert.equal(saved.approval.implementation.model, "model");
  saved.jobs[0].settings.contextTier = null;
  saveFeature(root, saved);
  assert.throws(() => readFeature(root, "demo"), /context/i);
});

import { decodeRecord, replayStatus } from "../dist/coordination-state.js";
import { decodeState } from "../dist/runner.js";
import { Component } from "../dist/component.js";
const sha = "a".repeat(40), fingerprint = "b".repeat(64);
const contract = { version: 1, repository: "store", revision: sha, change: "shared", fingerprint: "d2fcd49c4c3bb931b1766f30b5e3afc7b34abadc1519e53b42b8f0864ea568a3", files: [{ path: "openspec/changes/shared/tasks.md", content: "- [ ] 1.1 Deliver API\n" }] };
const metadata = id => ({ version: 1, id, featureId: "feature", operationId: `op-${id}`, createdAt: "2026-10-04T12:00:00Z" });
function portableRecords() {
  const settings = structuredClone(manifest().components.api.settings);
  const snapshot = { repository: "api", change: "demo", base: sha, planFingerprint: fingerprint, modelPolicy: null, satisfiedTasks: [], settings };
  const approval = { ...metadata("approval"), kind: "approval", manifestFingerprint: fingerprint, contract, components: { api: snapshot }, verification: [], consent: { token: fingerprint, approvedBy: "user" } };
  const assignment = { ...metadata("assignment"), kind: "assignment", approvalId: "approval", componentId: "api", owner: "alice", ...structuredClone(snapshot), contract, dependencies: [] };
  return { approval, assignment };
}
test("portable assignment snapshot retains tiers and refuses tier-only mutation against approval", () => {
  const { approval, assignment } = portableRecords();
  assert.equal(decodeRecord({ value: JSON.stringify(assignment) }).settings.tasks["1.1"].contextTier, "long_context");
  const value = manifest();
  value.version = 1;
  delete value.components.api.planning;
  assert.equal(replayStatus({ snapshot: { manifest: value, records: [approval, assignment], head: sha } }).components.api.assignmentId, "assignment");
  assignment.settings.tasks["1.1"].contextTier = "default";
  assert.throws(() => replayStatus({ snapshot: { manifest: value, records: [approval, assignment], head: sha } }), /does not match approval/);
  assignment.settings.tasks["1.1"].contextTier = null;
  assert.throws(() => decodeRecord({ value: assignment }), /context/i);
});
test("task attempt snapshot preserves tier and rejects decoded malformed context", () => {
  const state = { version: 2, change: "demo", batches: [{ id: "batch", harness: "copilot", attempts: ["attempt"] }], attempts: [{ id: "attempt", task: "1.1", harness: "copilot", modelPolicy: null, settings: role }] };
  const saved = decodeState(JSON.parse(JSON.stringify(state)));
  assert.equal(saved.attempts[0].settings.contextTier, "long_context");
  delete saved.attempts[0].settings.harness;
  assert.equal(decodeState(saved).attempts[0].settings.contextTier, "long_context");
  saved.attempts[0].settings.contextWindowTokens = 123;
  assert.throws(() => decodeState(saved), /context/i);
});
test("component import forbids tier settings overlays before resolving an assignment", () => {
  const options = { storeRoot: "unused", featureId: "feature", assignmentId: "assignment", owner: "alice", settings: { implementation: { ...role, contextTier: "default" } } };
  assert.throws(() => Component.prototype.assignmentContext.call({}, options), /forbids.*overlays/);
});

import { parseModelPolicy, createModelPolicySnapshot } from "../dist/model-policy.js";
test("generic project inventory pins Copilot policy and historical attempts retain approved policy bytes", t => {
  const root = mkdtempSync(join(tmpdir(), "copilot-policy-pin-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "openspec"));
  const document = { version: 1, harnesses: { copilot: { profiles: [{ id: "careful", model: "model", effort: "high", contextTier: "long_context" }] } } };
  const original = JSON.stringify(document);
  writeFileSync(join(root, "openspec/model-policy.yaml"), original);
  const config = configFrom({ version: 2, defaultAgent: "copilot", agents: { copilot: { defaultModel: "model" } } });
  assert.ok(projectPlanFiles(root, config).includes("openspec/model-policy.yaml"));
  const policy = createModelPolicySnapshot(parseModelPolicy(original));
  const state = { version: 2, change: "demo", batches: [{ id: "batch", harness: "copilot", attempts: ["attempt"] }], attempts: [{ id: "attempt", task: "1.1", harness: "copilot", modelPolicy: policy, settings: role }] };
  const pinned = JSON.stringify(state);
  const identity = settingsIdentity(role, policy);
  document.harnesses.copilot.profiles[0].contextTier = "default";
  writeFileSync(join(root, "openspec/model-policy.yaml"), JSON.stringify(document));
  config.agents.copilot.defaultModel = "changed-default";
  const refreshed = createModelPolicySnapshot(parseModelPolicy(JSON.stringify(document)));
  assert.notEqual(refreshed.digest, policy.digest);
  const decoded = decodeState(JSON.parse(pinned));
  assert.equal(decoded.attempts[0].modelPolicy.digest, policy.digest);
  assert.equal(decoded.attempts[0].settings.contextTier, "long_context");
  assert.equal(settingsIdentity(decoded.attempts[0].settings, decoded.attempts[0].modelPolicy), identity);
});

test("decoded attempts cannot hide invalid Copilot dimensions by omitting settings harness", () => {
  for (const settings of [{ model: "model", contextWindowTokens: 123 }, { model: "auto" }, { model: "model", contextTier: null }, { model: "model", harness: "codex" }]) {
    const state = { version: 2, change: "demo", batches: [{ id: "batch", harness: "copilot", attempts: ["attempt"] }], attempts: [{ id: "attempt", task: "1.1", harness: "copilot", modelPolicy: null, settings }] };
    assert.throws(() => decodeState(state), /context|Copilot|harness/i);
  }
});
