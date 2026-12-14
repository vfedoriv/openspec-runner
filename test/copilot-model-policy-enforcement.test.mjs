import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
const globalConfig = join(homedir(), ".copilot", "config.json");
const globalDigest = () => existsSync(globalConfig) ? createHash("sha256").update(readFileSync(globalConfig)).digest("hex") : null;
const initialGlobalDigest = globalDigest();

import { copilotHarness as adapter } from "../dist/harnesses/copilot.js";
import { createPolicyPreflight, assertObservedModelPolicy } from "../dist/model-policy-enforcement.js";
import { createModelPolicySnapshot } from "../dist/model-policy.js";
import { superviseWorker } from "../dist/worker.js";
import { resolveFeatureApprovalSettings } from "../dist/feature.js";
import { featureFixture, git, executable } from "./helpers/feature-fixture.mjs";
const settings = (model = "ok", extra = {}) => ({ harness: "copilot", model, ...extra });
const snapshot = createModelPolicySnapshot({ version: 1, harnesses: { copilot: { access: { deny: ["blocked"] } } } });
const caps = { harness: "copilot", supported: true, reasons: [], features: { effort: true, exactResume: true }, contextTier: { status: "conditional", tiers: ["default", "long_context"] } };
function fake(t, capabilities = caps, models = []) {
  const old = [adapter.capabilities, adapter.models]; let probes = 0;
  adapter.capabilities = async () => { probes++; return capabilities; };
  adapter.models = async () => ({ status: "available", exhaustive: false, models });
  t.after(() => { [adapter.capabilities, adapter.models] = old; });
  return () => probes;
}
for (const tier of [undefined, "default", "long_context"]) test(`initial and exact resume preserve explicit tuple ${tier}`, () => {
  const tuple = settings("ok", { effort: "high", ...(tier ? { contextTier: tier } : {}) });
  for (const invocation of [adapter.initialInvocation(tuple, ".", ".", "prompt"), adapter.resumeInvocation(tuple, ".", ".", "session")]) {
    assert.equal(invocation.args.filter(x => x === "--reasoning-effort").length, 1);
    assert.equal(invocation.args[invocation.args.indexOf("--reasoning-effort") + 1], "high");
    assert.equal(invocation.args.filter(x => x === "--context").length, tier ? 1 : 0);
    if (tier) assert.equal(invocation.args[invocation.args.indexOf("--context") + 1], tier);
  }
  assert.equal(adapter.resumeInvocation(settings(), ".", ".", "session").args.includes("--reasoning-effort"), false);
});
test("cached provider snapshot validates every effort and tier tuple", async t => {
  const probes = fake(t, caps, [{ id: "ok", supportedReasoningEfforts: ["low"], supportedContextTiers: ["default"] }]);
  const preflight = createPolicyPreflight();
  const subject = choice => ({ settings: choice, modelPolicy: null, role: "implementation", subject: "task" });
  await preflight(subject(settings("ok", { effort: "low", contextTier: "default" })), ".");
  await assert.rejects(preflight(subject(settings("ok", { effort: "high" })), "."), /unsupported-effort/);
  await assert.rejects(preflight(subject(settings("ok", { contextTier: "long_context" })), "."), /unsupported-context/);
  assert.equal(probes(), 1);
});
test("known unsupported reasoning rejects explicit effort while absent metadata remains unknown", async t => {
  fake(t, caps, [{ id: "no", capabilities: { supports: { reasoningEffort: false } } }, { id: "unknown" }]);
  const subject = model => ({ settings: settings(model, { effort: "high" }), modelPolicy: null, role: "review", subject: "role" });
  await assert.rejects(createPolicyPreflight()(subject("no"), "."), /unsupported-effort/);
  await createPolicyPreflight()(subject("unknown"), ".");
});
for (const choice of [settings("blocked"), settings("auto"), settings("fusion"), settings("ok", { contextWindowTokens: 100 })]) test(`direct worker rejects ${JSON.stringify(choice)} before provider and allocation`, async t => {
  const { root } = featureFixture(t); const probes = fake(t); const log = join(root, "no-log");
  await assert.rejects(superviseWorker({ agent: "copilot", path: root, settings: choice, modelPolicy: snapshot, task: "1.1", worker: { log } }, root, "prompt", () => {}));
  assert.equal(probes(), 0); assert.equal(existsSync(log), false);
});
for (const dimension of ["effort", "contextTier"]) test(`missing deployment ${dimension} flag refuses direct worker before allocation`, async t => {
  const { root } = featureFixture(t); const log = join(root, "no-log");
  fake(t, { ...caps, features: { effort: false }, contextTier: { status: "unsupported", tiers: [] } });
  await assert.rejects(superviseWorker({ agent: "copilot", path: root, settings: settings("ok", { [dimension]: dimension === "effort" ? "high" : "default" }), modelPolicy: null, worker: { log } }, root, "prompt", () => {}), /effort|context/i);
  assert.equal(existsSync(log), false);
});
for (const role of ["implementation", "review", "repair"]) test(`approval enforces Copilot ${role} policy`, () => {
  const plan = { agent: "copilot", modelPolicy: snapshot, config: { agents: { copilot: { defaultModel: "ok" } } }, tasks: [], assignments: {} };
  const input = { implementation: settings(), review: settings(), repair: settings(), [role]: settings("blocked") };
  assert.throws(() => resolveFeatureApprovalSettings({ plan, input }), /model-denied/);
});

function copilotFixture(t) {
  const fixture = featureFixture(t, { unchecked: true });
  const { root } = fixture;
  writeFileSync(join(root, "openspec/runner.yaml"), JSON.stringify({ version: 2, defaultAgent: "copilot", agents: { copilot: { defaultModel: "ok" } }, terminal: "manual", worktrees: "git", cleanup: "manual" }));
  writeFileSync(join(root, "openspec/changes/demo/execution.yaml"), 'version: 2\nagent: copilot\ntasks:\n  "1.1": {}\n');
  writeFileSync(join(root, "openspec/model-policy.yaml"), JSON.stringify(snapshot.policy));
  git(root, "add", "."); git(root, "commit", "-m", "Copilot policy");
  return fixture;
}
test("launch rejects unavailable explicit context before state and worktree allocation", async t => {
  const { r, root } = copilotFixture(t);
  fake(t, { ...caps, contextTier: { status: "unsupported", tiers: [] } });
  await assert.rejects(r.launch("demo", ["1.1"], settings("ok", { contextTier: "default" })), /context/);
  assert.equal(r.read("demo"), undefined);
  assert.equal(git(root, "worktree", "list", "--porcelain").split("worktree ").length, 2);
});
test("saved resume uses pinned tuple after defaults change and refuses lost deployment flags", async t => {
  const { r, root, bin } = copilotFixture(t); fake(t);
  const [attempt] = await r.launch("demo", ["1.1"], settings("ok", { effort: "high", contextTier: "default" }));
  const state = r.read("demo"); state.attempts[0].session = "saved-session"; r.save(state);
  writeFileSync(join(root, "openspec/runner.yaml"), JSON.stringify({ version: 2, defaultAgent: "copilot", agents: { copilot: { defaultModel: "different" } }, terminal: "manual", worktrees: "git" }));
  executable(join(bin, "copilot"), `console.log(process.argv.includes("--version") ? "fake" : "--model --trust-folder --prompt --add-dir --allow-tool --resume --reasoning-effort --context (default, long_context)");`);
  const command = r.command("demo", r.read("demo").attempts[0]);
  assert.match(command.replaceAll("'", ""), /--model ok/); assert.match(command.replaceAll("'", ""), /--reasoning-effort high/); assert.match(command.replaceAll("'", ""), /--context default/);
  assert.equal(r.read("demo").attempts[0].settings.observedModel, undefined);
  executable(join(bin, "copilot"), `console.log(process.argv.includes("--version") ? "fake" : "--model --trust-folder --prompt --add-dir --allow-tool --resume");`);
  assert.throws(() => r.command("demo", r.read("demo").attempts[0]), /reasoning-effort/);
  assert.equal(existsSync(attempt.path), true);
});
test("known supplied observed violation blocks saved resume and integration with resources retained", async t => {
  const { r } = copilotFixture(t); fake(t);
  const [attempt] = await r.launch("demo", ["1.1"], settings());
  const state = r.read("demo");
  state.attempts[0].session = "saved-session";
  state.attempts[0].modelPolicyViolation = { code: "model-denied", observedModel: "blocked", harness: "copilot", policyDigest: snapshot.digest };
  r.save(state);
  assert.throws(() => r.command("demo", r.read("demo").attempts[0]), /retain evidence and resources/);
  assert.throws(() => r.integrate("demo", ["1.1"]), /observed.*model-denied/);
  assert.equal(r.read("demo").attempts[0].modelPolicyViolation.observedModel, "blocked");
  assert.equal(r.read("demo").attempts[0].settings.observedModel, undefined);
  assert.equal(existsSync(attempt.path), true);
  assertObservedModelPolicy({ settings: settings(), modelPolicy: snapshot });
});


test("managed approval refuses Copilot role capability before approval or worktree allocation", async t => {
  const { f, r, root } = featureFixture(t, { unchecked: true });
  fake(t, { ...caps, features: { effort: false } });
  const codex = { harness: "codex", model: "test-model", effort: "high" };
  const input = { implementation: codex, review: settings("ok", { effort: "high" }), repair: codex };
  f.start("demo"); const preview = f.planPreview("demo", input);
  await assert.rejects(f.approve("demo", input, preview.token), /reasoning-effort/);
  assert.equal(f.read("demo").approval, undefined); assert.equal(r.read("demo"), undefined);
  assert.equal(git(root, "worktree", "list", "--porcelain").split("worktree ").length, 2);
});
test("managed review launch validates Copilot capability before job reservation", async t => {
  const { f, approve } = featureFixture(t); fake(t);
  const codex = { harness: "codex", model: "test-model", effort: "high" };
  await approve({ implementation: codex, review: settings("ok", { effort: "high" }), repair: codex });
  adapter.capabilities = async () => ({ ...caps, features: { effort: false } });
  await assert.rejects(f.launch("demo", "review"), /reasoning-effort/);
  assert.equal(f.read("demo").jobs.length, 0);
});
test("managed repair launch validates Copilot capability before job reservation or fix count", async t => {
  const { f, approve, review, control } = featureFixture(t); fake(t);
  const codex = { harness: "codex", model: "test-model", effort: "high" };
  await approve({ implementation: codex, review: codex, repair: settings("ok", { contextTier: "long_context" }) });
  control({ findings: [{ id: "F1", category: "correctness", location: "output.txt:1", impact: "Wrong output", correction: "Fix output" }] });
  await review();
  adapter.capabilities = async () => ({ ...caps, contextTier: { status: "unsupported", tiers: [] } });
  await assert.rejects(f.launch("demo", "repair"), /context/);
  assert.equal(f.read("demo").jobs.length, 1); assert.equal(f.read("demo").fixRounds, 0);
});
test("saved resume refuses missing exact resume before emitting a runnable command", async t => {
  const { r, bin } = copilotFixture(t); fake(t);
  await r.launch("demo", ["1.1"], settings());
  const state = r.read("demo"); state.attempts[0].session = "saved-session"; r.save(state);
  executable(join(bin, "copilot"), `console.log(process.argv.includes("--version") ? "fake" : "--model --trust-folder --prompt --add-dir --allow-tool");`);
  assert.throws(() => r.command("demo", r.read("demo").attempts[0]), /exact resume/);
});

test("public invocation adapters reject a conflicting saved inner harness", () => {
  const choice = { harness: "claude", model: "ok", contextTier: "default" };
  assert.throws(() => adapter.initialInvocation(choice, ".", ".", "prompt"), /harness|tier/i);
  assert.throws(() => adapter.resumeInvocation(choice, ".", ".", "session"), /harness|tier/i);
});

test("enforcement leaves global Copilot configuration unchanged", () => {
  assert.equal(globalDigest(), initialGlobalDigest);
});
