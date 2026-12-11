import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { pinStorePlan, loadSourcePlan } from "../dist/planning-source.js";
import { stableDigest } from "../dist/coordination-state.js";
import { expectedContextPaths } from "../dist/component-state.js";
import { contextFingerprint } from "../dist/openspec-context.js";
import { repository } from "../dist/system.js";
import { storePlanningFixture, git } from "./helpers/store-planning-fixture.mjs";
import { modelPolicyCommand, recommendModelsCommand, planningSupplementCommand, planningContextCommand } from "../dist/model-policy-cli.js";
import { modelCatalog } from "../dist/model-catalog.js";
import { editExecutionSettings } from "../dist/execution-settings.js";
import { getHarness, registerHarness } from "../dist/harnesses/registry.js";
const entry = fileURLToPath(new URL("../bin/openspec-runner.js", import.meta.url));
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "policy-cli-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  execFileSync("git", ["init", "-b", "main"], { cwd: root, stdio: "ignore" });
  mkdirSync(join(root, "openspec/changes/demo"), { recursive: true });
  writeFileSync(join(root, "openspec/runner.yaml"), "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: a\n");
  writeFileSync(join(root, "openspec/changes/demo/tasks.md"), "- [ ] 1.1 Example\n");
  writeFileSync(join(root, "openspec/changes/demo/execution.yaml"), "version: 2\ntasks:\n  1.1:\n    model: a\n    parallel: false\n");
  execFileSync("git", ["add", "."], { cwd: root });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-m", "Plan"], { cwd: root, stdio: "ignore" });
  return { root, path: join(root, "openspec/model-policy.yaml"), cli: (...args) => spawnSync(process.execPath, [entry, ...args, "--json"], { cwd: root, encoding: "utf8", timeout: 15000 }) };
}
function savedApproval(root, roles) {
  const directory = join(repository(root).stateDir, "features"); mkdirSync(directory, { recursive: true });
  const approval = { modelPolicy: null, satisfiedTasks: [], tasks: {}, ...roles, token: "saved-token", fingerprint: "saved-fingerprint",
    base: "saved-base", at: "2026-12-06T00:00:00.000Z", maxFixRounds: 2, verifyIntegration: [] };
  const path = join(directory, "demo.json");
  writeFileSync(path, JSON.stringify({ version: 1, change: "demo", planningRoot: root, phase: "implementing", jobs: [], fixRounds: 0, approvalHistory: [], approval }));
  return path;
}
test("no-change dashboard observes real configured defaults and retains catalog across unchanged polls", async t => {
  const f = fixture(t), runner = join(f.root, "openspec/runner.yaml");
  const config = { version: 2, defaultAgent: "codex", setup: [["secretSentinel"]], agents: { codex: { defaultModel: "unique-default-initial", allowedTools: ["not-for-dashboard"] }, claude: { defaultModel: "claude-default" } } };
  writeFileSync(runner, JSON.stringify(config));
  const { DashboardPlanningPage } = await import("../dist/dashboard-planning.js");
  const { readPlanningAssignments } = await import("../dist/dashboard-planning-reader.js");
  const { runDashboardPlanning } = await import("../dist/dashboard-action-runner.js");
  const { planningTerminal } = await import("./helpers/planning-terminal.mjs");
  const snapshot = { collectedAt: "one", repository: { root: f.root }, features: [], tasks: [], sessions: [], assignments: [], sources: {}, attention: [], errors: [] };
  let observed = 0, catalogReads = 0;
  const runPlanning = async (...args) => {
    const request = args[3];
    if (request.resource === "assignments") { const result = await runDashboardPlanning(...args); observed++; return result; }
    if (request.resource === "policy") return modelPolicyCommand([], args[0]);
    if (request.resource === "catalog") { catalogReads++; const input = readPlanningAssignments({ kind: "local", root: f.root }); return { catalog: { harness: "codex", status: "unavailable", entries: [{ selector: input.defaults.codex, provenance: ["configured"] }] }, capabilities: {} }; }
    return {};
  };
  const props = { snapshot, runPlanning, signal: new AbortController().signal, onClose() {}, onSaved() {} };
  const ui = await planningTerminal(t, DashboardPlanningPage, props); await ui.wait(() => observed > 0); await ui.flush();
  const inputs = readPlanningAssignments({ kind: "local", root: f.root });
  assert.deepEqual(inputs.defaults, { codex: "unique-default-initial", claude: "claude-default", copilot: undefined }); assert.deepEqual(inputs.tasks, []); assert.deepEqual(inputs.roleScopes, []); assert.doesNotMatch(JSON.stringify(inputs), /secretSentinel|not-for-dashboard/);
  await ui.key("2"); await ui.choose(/Refresh discovered/); assert.match(ui.frame(), /unique-default-initial/);
  let before = observed; await ui.rerender({ ...props, snapshot: { ...snapshot, collectedAt: "two" } }); await ui.wait(() => observed > before); await ui.flush();
  assert.match(ui.frame(), /unique-default-initial/); assert.equal(catalogReads, 1);
  config.agents.codex.defaultModel = "unique-default-changed"; writeFileSync(runner, JSON.stringify(config));
  before = observed; await ui.rerender({ ...props, snapshot: { ...snapshot, collectedAt: "three" } }); await ui.wait(() => observed > before); await ui.flush();
  assert.doesNotMatch(ui.frame(), /unique-default-initial/); assert.equal(catalogReads, 1);
  await ui.choose(/Refresh discovered/); assert.match(ui.frame(), /unique-default-changed/); assert.equal(catalogReads, 2);
});
test("dashboard same effective model preserves explicit defaults through real execution preview and save", async t => {
  const f = fixture(t), path = join(f.root, "openspec/changes/demo/execution.yaml");
  writeFileSync(path, "version: 2\ntasks:\n  1.1:\n    effort: null\n    contextWindowTokens: null\n    parallel: false\n");
  const { DashboardPlanningPage } = await import("../dist/dashboard-planning.js");
  const { readPlanningAssignments } = await import("../dist/dashboard-planning-reader.js");
  const { planningTerminal } = await import("./helpers/planning-terminal.mjs");
  const snapshot = { collectedAt: "one", repository: { root: f.root }, features: [{ id: "local:demo", origin: "local", change: "demo" }], tasks: [], sessions: [], assignments: [], sources: {}, attention: [], errors: [] };
  let preview, saved = 0;
  const runPlanning = async (root, scope, harness, request) => {
    if (request.resource === "policy") return modelPolicyCommand([], root);
    if (request.resource === "assignments") return readPlanningAssignments(scope.selection, request.change);
    if (request.resource === "execution") { preview = editExecutionSettings(request.change, request.patch, request.token, root); return preview; }
    return {};
  };
  const props = { snapshot, runPlanning, signal: new AbortController().signal, onClose() {}, onSaved() { saved++; } };
  const ui = await planningTerminal(t, DashboardPlanningPage, props);
  await ui.key("5"); await ui.choose(/Change: none/); await ui.key("demo"); await ui.key("\r");
  await ui.choose(/1.1 · model:/); await ui.key("a"); await ui.key("\r"); await ui.choose(/Preview task assignment/);
  assert.equal(preview.changes[0].after.effort, null); assert.equal(preview.changes[0].after.contextWindowTokens, null);
  await ui.key("\r"); assert.equal(saved, 1); assert.match(readFileSync(path, "utf8"), /effort: null/); assert.match(readFileSync(path, "utf8"), /contextWindowTokens: null/);
  await ui.rerender({ ...props, snapshot: { ...snapshot, collectedAt: "two" } });
  await ui.choose(/1.1 · model:/); await ui.key("\x15"); await ui.key(":inherit"); await ui.key("\r"); await ui.choose(/Preview task assignment/);
  assert.equal(preview.changes[0].after.model, undefined); assert.equal(preview.changes[0].after.effort, null); assert.equal(preview.changes[0].after.contextWindowTokens, null);
  await ui.key("\r"); assert.equal(saved, 2); assert.doesNotMatch(readFileSync(path, "utf8"), /model:/); assert.match(readFileSync(path, "utf8"), /effort: null/); assert.match(readFileSync(path, "utf8"), /contextWindowTokens: null/);
});
test("saved catalog provenance stays within actual task and role harnesses", async t => {
  const f = fixture(t);
  savedApproval(f.root, { implementation: { model: "codex-saved" }, review: { harness: "claude", model: "claude-saved" }, repair: { harness: "claude", model: "overlap" } });
  writeFileSync(join(f.root, "openspec/changes/demo/execution.yaml"), "version: 2\ntasks:\n  1.1:\n    model: overlap\n    parallel: false\n");
  for (const harness of ["codex", "claude"]) {
    const adapter = getHarness(harness), models = adapter.models, capabilities = adapter.capabilities;
    adapter.models = async () => ({ status: "unavailable", models: [], reason: "Offline" });
    adapter.capabilities = async () => ({ supported: false, reasons: ["Offline"], features: { effort: true } });
    t.after(() => { adapter.models = models; adapter.capabilities = capabilities; });
  }
  const inspect = async harness => (await planningContextCommand("catalog", ["--agent", harness, "--change", "demo"], f.root)).catalog.entries.filter(row => row.provenance.includes("saved")).map(row => row.selector).sort();
  assert.deepEqual(await inspect("codex"), ["codex-saved", "overlap"]);
  assert.deepEqual(await inspect("claude"), ["claude-saved", "overlap"]);
  const approval = JSON.parse(readFileSync(join(repository(f.root).stateDir, "features/demo.json")));
  approval.approval.repair.model = "claude-repair"; writeFileSync(join(repository(f.root).stateDir, "features/demo.json"), JSON.stringify(approval));
  assert.deepEqual(await inspect("claude"), ["claude-repair", "claude-saved"]);
});
test("policy read/check/recommend are read-only and unknown flags/harnesses fail", async t => {
  const f = fixture(t);
  const read = await modelPolicyCommand([], f.root);
  assert.equal(read.scope, "current"); assert.equal(read.policy, null);
  assert.equal((await modelPolicyCommand(["--change", "demo", "--check"], f.root)).valid, true);
  const advice = await recommendModelsCommand(["demo"], f.root);
  assert.equal(advice.tasks[0].requested.model, "a"); assert.equal(advice.tasks[0].verification, "unverified");
  assert.equal(advice.roles.length, 3); assert.equal(advice.planning.controlsCurrentSession, false);
  assert.equal(existsSync(f.path), false); assert.equal(existsSync(join(f.root, ".openspec-runner")), false);
  await assert.rejects(modelPolicyCommand(["--unknown"], f.root), /Unknown option/);
  await assert.rejects(planningContextCommand("guidance", ["--agent", "unknown"], f.root), /Unknown harness/);
  assert.equal(f.cli("model-policy").status, 0); assert.equal(f.cli("recommend-models", "demo").status, 0);
});
test("policy preview/confirm and typed recommendations expose rule/profile diagnostics", async t => {
  const f = fixture(t), input = join(f.root, "patch.json");
  writeFileSync(input, JSON.stringify({ changes: [{ path: ["harnesses", "codex"], value: {
    profiles: [{ id: "routine", model: "a" }], taskTypes: [{ id: "hard" }],
    rules: [{ id: "typed", role: "implementation", taskType: "hard", allowedProfiles: ["routine"], recommendedProfile: "routine" }],
    defaults: { planning: "routine", review: "routine" },
  } }] }));
  const before = readFileSync(join(f.root, "openspec/changes/demo/execution.yaml"), "utf8");
  const preview = await modelPolicyCommand(["--file", input, "--dry-run"], f.root);
  assert.equal(preview.applied, false); assert.equal(existsSync(f.path), false);
  assert.equal((await modelPolicyCommand(["--file", input, "--confirm", preview.token], f.root)).applied, true);
  await assert.rejects(modelPolicyCommand(["--file", input, "--confirm", preview.token], f.root), /stale/);
  const advice = await recommendModelsCommand(["demo"], f.root);
  assert.ok(advice.tasks[0].diagnostics.some(d => d.code === "missing-task-type"));
  assert.equal(advice.planning.recommendation.profileId, "routine");
  assert.equal(advice.planning.recommendation.source, "default:planning");
  assert.equal(readFileSync(join(f.root, "openspec/changes/demo/execution.yaml"), "utf8"), before);
  const checked = f.cli("model-policy", "--change", "demo", "--check");
  assert.equal(checked.status, 1); assert.equal(JSON.parse(checked.stdout).valid, false);
});
test("malformed policy returns stable check diagnostics and blocks validate/direct edits", async t => {
  const f = fixture(t); writeFileSync(f.path, "version: [\n");
  const checked = f.cli("model-policy", "--change", "demo", "--check");
  assert.equal(checked.status, 1); assert.equal(JSON.parse(checked.stdout).diagnostics[0].code, "invalid-policy");
  assert.equal((await recommendModelsCommand(["demo"], f.root)).diagnostics[0].code, "invalid-policy");
  assert.equal(f.cli("validate", "demo").status, 1);
  const input = join(f.root, "patch.json"); writeFileSync(input, JSON.stringify({ changes: [{ path: ["tasks", "1.1", "model"], value: "b" }] }));
  assert.equal(f.cli("execution-settings", "demo", "--file", input, "--dry-run").status, 1);
});
test("guidance creation and pointer activation are separate reviewed saves", async t => {
  const f = fixture(t), input = join(f.root, "content.json"); writeFileSync(input, JSON.stringify({ content: "Project advice" }));
  const args = ["--agent", "codex", "--create", "--file", input];
  const preview = await planningSupplementCommand([...args, "--dry-run"], f.root);
  await planningSupplementCommand([...args, "--confirm", preview.token], f.root);
  assert.doesNotMatch(readFileSync(join(f.root, "openspec/runner.yaml"), "utf8"), /planningRules/);
  const pointerArgs = ["--agent", "codex", "--pointer", "openspec/planning-rules/codex.md"];
  const pointer = await planningSupplementCommand([...pointerArgs, "--dry-run"], f.root);
  await planningSupplementCommand([...pointerArgs, "--confirm", pointer.token], f.root);
  const guidance = await planningContextCommand("guidance", ["--agent", "codex"], f.root);
  assert.equal(guidance.guidance.documents[1].content, "Project advice"); assert.equal(guidance.policy, null);
  await assert.rejects(planningSupplementCommand([...pointerArgs, "--remove-pointer", "--dry-run"], f.root), /Use planning-supplement/);
});
test("catalog keeps all overlapping provenance and separate policy/provider labels", async () => {
  registerHarness({ ...getHarness("codex"), id: "overlap-cli", models: async () => ({ status: "available", examples: ["a"], exhaustive: false,
    models: [{ id: "a", displayName: "Provider label" }] }) });
  const catalog = await modelCatalog("overlap-cli", process.cwd(), "a", false, { models: [{ selector: "a", label: "Policy label", allowDefaultEffort: true }], savedSelectors: ["a"] });
  assert.deepEqual(new Set(catalog.entries[0].provenance), new Set(["example", "configured", "saved", "discovered"]));
  assert.equal(catalog.entries[0].label, "Policy label"); assert.equal(catalog.entries[0].providerLabel, "Provider label");
});
test("explicit pinned inspection retains assignment tuples/policy/baselines after live Store drift", async t => {
  const f = storePlanningFixture(t);
  git(f.code, "config", "openspec-runner.repository", "api");
  f.write("components/api/openspec/model-policy.yaml", "version: 1\nharnesses:\n  codex:\n    access: {deny: [future]}\n");
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Pinned policy");
  const source = pinStorePlan({ ...f.input(), revision: git(f.storeRoot, "rev-parse", "HEAD") });
  const plan = loadSourcePlan(source), base = git(f.code, "rev-parse", "HEAD");
  const files = [{ path: "openspec/changes/shared/tasks.md", content: "- [ ] 1.1 Deliver\n" }];
  const contract = { version: 1, repository: "contracts", revision: source.revision, change: "shared", files, fingerprint: contextFingerprint({ files }) };
  const role = { harness: "codex", model: "approved", effort: "high" };
  const assignment = { version: 2, kind: "assignment", id: "assigned", featureId: "product", operationId: "assigned", createdAt: new Date().toISOString(),
    approvalId: "approval", componentId: "api", owner: "owner", repository: "api", change: "demo", base, planningSource: source,
    planFingerprint: plan.fingerprint, modelPolicy: plan.modelPolicy, contract, dependencies: [],
    satisfiedTasks: [{ task: "1.1", assignmentId: "old", submissionId: "receipt", acceptanceId: "accept", commit: base }],
    settings: { implementation: role, review: { harness: "claude", model: "claude-pinned" }, repair: { harness: "claude", model: "approved" }, tasks: { "1.1": role }, maxFixRounds: 2, verifyIntegration: [] } };
  const owner = createHash("sha256").update(JSON.stringify(["product", "api", repository(f.code).common])).digest("hex");
  const runtime = join(f.storeRoot, ".openspec-runner", owner, "runtime");
  const resources = { terminal: "manual", worktrees: "git", worktreeRoot: join(f.storeRoot, ".openspec-runner", owner, "worktrees") };
  const binding = { version: 1, phase: "ready", repository: "api", change: "demo", assignmentId: "assigned", featureId: "product",
    historyRevision: source.revision, assignment, resources, contextPaths: expectedContextPaths({ stateDir: runtime, assignment }),
    token: stableDigest({ value: { assignment, historyRevision: source.revision, resources } }) };
  mkdirSync(join(runtime, "components"), { recursive: true }); writeFileSync(join(runtime, "components/demo.json"), JSON.stringify(binding));
  f.write("components/api/openspec/model-policy.yaml", "version: 1\nharnesses:\n  codex:\n    access: {deny: [approved]}\n");
  f.write("components/api/guidance.md", "Unapproved live advice");
  const scope = ["--store", f.storeRoot, "--feature", "product", "--component", "api", "--assignment", "assigned"];
  const read = await modelPolicyCommand([...scope, "--change", "demo"], f.code);
  assert.equal(read.scope, "pinned"); assert.deepEqual(read.policy.harnesses.codex.access.deny, ["future"]);
  const advice = await recommendModelsCommand(["demo", ...scope], f.code);
  assert.equal(advice.tasks[0].requested.model, "approved"); assert.equal(advice.tasks[0].satisfied, true);
  const guidance = await planningContextCommand("guidance", [...scope, "--change", "demo", "--agent", "codex"], f.code);
  assert.equal(guidance.guidance.documents[1].content, "\ufeffRules\r\n"); assert.equal(guidance.guidance.documents[1].scope, "pinned");
  for (const harness of ["codex", "claude"]) {
    const adapter = getHarness(harness), models = adapter.models, capabilities = adapter.capabilities;
    adapter.models = async () => ({ status: "unavailable", models: [], reason: "Offline" });
    adapter.capabilities = async () => ({ supported: false, reasons: ["Offline"], features: { effort: true } });
    t.after(() => { adapter.models = models; adapter.capabilities = capabilities; });
  }
  const saved = async harness => (await planningContextCommand("catalog", [...scope, "--change", "demo", "--agent", harness], f.code)).catalog.entries.filter(row => row.provenance.includes("saved")).map(row => row.selector).sort();
  assert.deepEqual(await saved("codex"), ["approved"]); assert.deepEqual(await saved("claude"), ["approved", "claude-pinned"]);
  assignment.settings.repair.model = "claude-repair"; binding.token = stableDigest({ value: { assignment, historyRevision: source.revision, resources } });
  writeFileSync(join(runtime, "components/demo.json"), JSON.stringify(binding));
  assert.deepEqual(await saved("claude"), ["claude-pinned", "claude-repair"]);
  await assert.rejects(modelPolicyCommand([...scope, "--file", "patch.json", "--dry-run"], f.code), /Pinned inspection|inspect-only/);
  await assert.rejects(modelPolicyCommand([...scope, "--change", "demo", "--assignment", "wrong"], f.code), /identity changed/);
});
test("Store shared/component policy reads remain independent and explicit", async t => {
  const f = fixture(t); mkdirSync(join(f.root, ".openspec-store")); writeFileSync(join(f.root, ".openspec-store/store.yaml"), "id: team\n");
  mkdirSync(join(f.root, "components/api/openspec"), { recursive: true });
  writeFileSync(join(f.root, "components/api/openspec/runner.yaml"), readFileSync(join(f.root, "openspec/runner.yaml")));
  writeFileSync(join(f.root, "components/api/openspec/model-policy.yaml"), "version: 1\nharnesses:\n  codex:\n    access: {deny: [component-only]}\n");
  assert.equal((await modelPolicyCommand(["--store", f.root], f.root)).policy, null);
  const component = await modelPolicyCommand(["--store", f.root, "--component", "api"], f.root);
  assert.deepEqual(component.policy.harnesses.codex.access.deny, ["component-only"]);
  assert.equal(component.selection.componentId, "api");
});
test("normalized catalog retains policy-only selectors and capability unknowns without granting proof", async t => {
  const f = fixture(t), adapter = getHarness("codex"), originalModels = adapter.models, originalCapabilities = adapter.capabilities;
  adapter.models = async () => ({ status: "unavailable", models: [], reason: "Offline" });
  adapter.capabilities = async () => ({ supported: false, reasons: ["Offline"], features: { effort: true } });
  t.after(() => { adapter.models = originalModels; adapter.capabilities = originalCapabilities; });
  writeFileSync(f.path, JSON.stringify({ version: 1, harnesses: { codex: { access: { deny: ["denied-only"] }, profiles: [{ id: "profile", model: "profile-only" }] } } }));
  const result = await planningContextCommand("catalog", ["--agent", "codex", "--change", "demo"], f.root);
  assert.equal(result.capabilities.contextWindow.status, "unknown");
  for (const selector of ["denied-only", "profile-only"]) {
    const row = result.catalog.entries.find(row => row.selector === selector);
    assert.ok(row.provenance.includes("configured")); assert.equal(row.provenance.includes("discovered"), false);
  }
});
test("complete profile patches explicitly clear effort/context and CLI dry-run preserves source", async t => {
  const f = fixture(t), execution = join(f.root, "openspec/changes/demo/execution.yaml");
  writeFileSync(execution, "version: 2\ntasks:\n  1.1:\n    model: a\n    effort: high\n    contextWindowTokens: 100\n    parallel: false\n");
  const before = readFileSync(execution, "utf8");
  const patch = { changes: [{ path: ["tasks", "1.1", "model"], value: "a" },
    { path: ["tasks", "1.1", "effort"], value: null }, { path: ["tasks", "1.1", "contextWindowTokens"], value: null }] };
  const preview = editExecutionSettings("demo", patch, undefined, f.root);
  assert.equal(preview.changes[0].effective.effort, undefined); assert.equal(preview.changes[0].effective.contextWindowTokens, undefined);
  assert.equal(preview.changes[0].contextWindowSource, "Harness default");
  const input = join(f.root, "patch.json"); writeFileSync(input, JSON.stringify(patch));
  assert.equal(f.cli("execution-settings", "demo", "--file", input, "--dry-run").status, 0);
  assert.equal(readFileSync(execution, "utf8"), before);
});
test("actual CLI evaluates saved Feature role tuples and approved implementation inheritance without changing approval", async t => {
  const f = fixture(t), implementation = { harness: "codex", model: "approved-implementation", effort: "high", contextWindowTokens: 300, options: { secretSentinel: "not-for-dashboard" } };
  const path = savedApproval(f.root, { implementation,
    review: { harness: "codex", model: "blocked-review", effort: "high", contextWindowTokens: 500 },
    repair: { harness: "codex", model: "repair-model", effort: "high", contextWindowTokens: 500 } });
  const before = readFileSync(path, "utf8");
  const { readPlanningAssignments } = await import("../dist/dashboard-planning-reader.js");
  const envelope = readPlanningAssignments({ kind: "local", root: f.root }, "demo");
  assert.doesNotMatch(JSON.stringify(envelope), /secretSentinel|not-for-dashboard/);
  assert.deepEqual(envelope.roleScopes[0].settings.implementation, { harness: "codex", model: "approved-implementation", effort: "high", contextWindowTokens: 300 });
  writeFileSync(join(f.root, "openspec/changes/demo/execution.yaml"), 'version: 2\ntasks:\n  "1.1": {}\n');
  writeFileSync(f.path, JSON.stringify({ version: 1, harnesses: { codex: {
    access: { deny: ["blocked-review"] }, profiles: [{ id: "repair", model: "repair-model", effort: "low", contextWindowTokens: 100 }],
    rules: [{ id: "repair-rule", role: "repair", allowedProfiles: ["repair"] }],
  } } }));
  const checked = f.cli("model-policy", "--change", "demo", "--check");
  assert.equal(checked.status, 1);
  const result = JSON.parse(checked.stdout), review = result.roles.find(row => row.role === "review"), repair = result.roles.find(row => row.role === "repair");
  assert.deepEqual(review.requested, { model: "blocked-review", effort: "high", contextWindowTokens: 500 });
  assert.ok(review.diagnostics.some(d => d.code === "model-denied"));
  assert.ok(repair.diagnostics.some(d => d.code === "profile-mismatch"));
  assert.deepEqual(result.tasks[0].requested, { model: "approved-implementation", effort: "high", contextWindowTokens: 300 });
  assert.equal(result.tasks[0].requestedSource, "feature-approval"); assert.equal(result.tasks[0].source.approvedAt, "2026-12-06T00:00:00.000Z");
  assert.deepEqual(result.tasks[0].fieldSources, { model: "feature-approval", effort: "feature-approval", contextWindowTokens: "feature-approval", contextTier: "harness-default" });
  assert.deepEqual(review.fieldSources, { model: "feature-approval", effort: "feature-approval", contextWindowTokens: "feature-approval", contextTier: "harness-default" });
  const recommendation = f.cli("recommend-models", "demo");
  assert.equal(recommendation.status, 0); assert.equal(JSON.parse(recommendation.stdout).valid, false);
  assert.equal(readFileSync(path, "utf8"), before);
});
test("actual CLI current Store evaluation uses every matching canonical manifest and ignores code-local roles", async t => {
  const f = storePlanningFixture(t);
  const decoy = { harness: "codex", model: "code-local-decoy", effort: "high", contextWindowTokens: 900 };
  savedApproval(f.code, { implementation: decoy, review: decoy, repair: decoy });
  for (const featureId of ["first", "second"]) {
    const role = { harness: "codex", model: `canonical-${featureId}`, effort: "low", contextWindowTokens: 100 };
    f.write(`runner/features/${featureId}/manifest.yaml`, JSON.stringify({ version: 2, featureId, storeId: "team", sharedChange: "shared", coordinationBranch: "main",
      components: { api: { repository: "api", change: "demo", deliveryBranch: "main", dependencies: [],
        planning: { repository: "contracts", openspecRoot: "components/api/openspec" },
        settings: { implementation: role, tasks: {}, review: role, repair: role, maxFixRounds: 2, verifyIntegration: [] } } },
      taskMapping: { "1.1": [{ type: "merged", componentId: "api" }] }, verification: [], completion: { requireAllMerged: true } }));
  }
  f.write("components/api/openspec/model-policy.yaml", JSON.stringify({ version: 1, harnesses: { codex: { access: { deny: ["canonical-first", "code-local-decoy"] } } } }));
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Canonical role references");
  const args = [entry, "model-policy", "--store", f.storeRoot, "--component", "api", "--change", "demo", "--check", "--json"];
  const checked = spawnSync(process.execPath, args, { cwd: f.code, encoding: "utf8", timeout: 15000 });
  assert.equal(checked.status, 1, checked.stderr); const result = JSON.parse(checked.stdout);
  assert.equal(result.roles.length, 6); assert.equal(result.tasks.length, 2);
  assert.deepEqual(new Set(result.roles.map(role => role.source.featureId)), new Set(["first", "second"]));
  for (const role of result.roles) {
    assert.equal(role.source.kind, "coordination-manifest"); assert.equal(role.requested.model, `canonical-${role.source.featureId}`);
    assert.equal(role.fieldSources.contextWindowTokens, "coordination-manifest");
    assert.equal(role.allowed, role.source.featureId === "second");
  }
  assert.equal(result.roles.some(role => role.requested.model === "code-local-decoy"), false);
  assert.ok(result.diagnostics.every(d => d.source.featureId === "first"));
  const { readPlanningAssignments } = await import("../dist/dashboard-planning-reader.js");
  const envelope = readPlanningAssignments({ kind: "store", storeRoot: f.storeRoot, componentId: "api" }, "demo");
  assert.equal(envelope.defaults.codex, "api");
  assert.deepEqual(envelope.roleScopes.map(scope => scope.source.featureId).sort(), ["first", "second"]);
  assert.equal(envelope.roleScopes[0].settings.implementation.model.startsWith("canonical-"), true);
  assert.deepEqual(Object.keys(envelope.roleScopes[0].settings.implementation).sort(), ["contextWindowTokens", "effort", "harness", "model"]);
});

test("CLI rejects incompatible policy edit scope and guidance catalog flags before side effects", t => {
  const f = fixture(t), patch = join(f.root, "patch.json");
  writeFileSync(patch, JSON.stringify({ changes: [{ path: ["harnesses", "codex"], value: { profiles: [{ id: "routine", model: "a" }] } }] }));
  for (const args of [["model-policy", "--file", patch, "--dry-run", "--change", "demo"], ["planning-rules", "--agent", "codex", "--catalog"]]) {
    const result = f.cli(...args);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(JSON.parse(result.stderr).error, /Use /);
    assert.equal(existsSync(f.path), false);
  }
});


test("Copilot actual JSON check, recommendations, guidance and guarded policy dry-run share normalized tuples", async t => {
  const f = fixture(t);
  writeFileSync(join(f.root, "openspec/runner.yaml"), JSON.stringify({ version: 2, defaultAgent: "copilot", agents: { copilot: { defaultModel: "offline" } } }));
  writeFileSync(join(f.root, "openspec/changes/demo/execution.yaml"), JSON.stringify({ version: 2, tasks: { "1.1": { effort: "high", contextTier: "default", parallel: false } } }));
  const checked = f.cli("model-policy", "--change", "demo", "--check");
  assert.equal(checked.status, 0, checked.stderr);
  const result = JSON.parse(checked.stdout);
  assert.equal(result.harness, "copilot");
  assert.deepEqual(result.tasks[0].requested, { model: "offline", effort: "high", contextTier: "default" });
  assert.equal(result.tasks[0].fieldSources.contextTier, "task-setting");
  assert.equal(result.tasks[0].fieldSources.model, "project-default");
  const recommendations = f.cli("recommend-models", "demo");
  assert.equal(recommendations.status, 0, recommendations.stderr);
  assert.deepEqual(JSON.parse(recommendations.stdout).tasks, result.tasks);
  const guidance = f.cli("planning-rules", "--agent", "copilot");
  assert.equal(guidance.status, 0, guidance.stderr);
  assert.equal(JSON.parse(guidance.stdout).harness, "copilot");
  const patchPath = join(f.root, "patch.json");
  writeFileSync(patchPath, JSON.stringify({ changes: [{ path: ["harnesses", "copilot"], value: { access: { mode: "open", allow: [], deny: [] }, models: [{ selector: "offline", label: "Offline", declaredContextWindowTokens: 200000, allowDefaultEffort: true }], profiles: [], taskTypes: [], defaults: {}, rules: [] } }] }));
  const preview = f.cli("model-policy", "--file", patchPath, "--dry-run");
  assert.equal(preview.status, 0, preview.stderr);
  assert.ok(JSON.parse(preview.stdout).token);
  assert.equal(existsSync(f.path), false);
  await assert.rejects(planningContextCommand("guidance", ["--agent", "copilot-vscode"], f.root), /excludes/);
});


for (const harness of ["codex", "claude", "copilot"]) test(`${harness} profile patch previews and saves through real execution settings`, async t => {
  const f = fixture(t);
  writeFileSync(join(f.root, "openspec/runner.yaml"), JSON.stringify({ version: 2, defaultAgent: harness, agents: { [harness]: { defaultModel: "offline" } } }));
  writeFileSync(join(f.root, "openspec/changes/demo/execution.yaml"), JSON.stringify({ version: 2, tasks: { "1.1": { model: "offline", parallel: false } } }));
  const { planningProfilePatch } = await import("../dist/dashboard-planning-forms.js");
  const patch = planningProfilePatch(["1.1"], { id: "plain", model: "offline" }, harness);
  const preview = editExecutionSettings("demo", patch, undefined, f.root);
  assert.ok(preview.token);
  const saved = editExecutionSettings("demo", patch, preview.token, f.root);
  assert.equal(saved.applied, true);
  const result = await recommendModelsCommand(["demo"], f.root);
  assert.deepEqual(result.tasks[0].requested, { model: "offline" });
  assert.equal(result.tasks[0].fieldSources.contextTier, "harness-default");
});


test("Copilot catalog JSON keeps declared capacity distinct from runtime tier and account eligibility", async t => {
  const f = fixture(t), adapter = getHarness("copilot"), originalModels = adapter.models, originalCapabilities = adapter.capabilities;
  adapter.models = async () => ({ status: "available", exhaustive: false, models: [{ id: "offline", supportedReasoningEfforts: ["high"], supportedContextTiers: ["long_context"], capabilities: { supports: { reasoningEffort: true } } }] });
  adapter.capabilities = async () => ({ supported: true, reasons: [], features: { effort: true }, contextTier: { status: "conditional", tiers: ["default", "long_context"], reason: "Model dependent" } });
  t.after(() => { adapter.models = originalModels; adapter.capabilities = originalCapabilities; });
  writeFileSync(f.path, JSON.stringify({ version: 1, harnesses: { copilot: { models: [{ selector: "offline", label: "Offline", declaredContextWindowTokens: 200000 }] } } }));
  const result = await planningContextCommand("catalog", ["--agent", "copilot"], f.root);
  const row = result.catalog.entries.find(entry => entry.selector === "offline");
  assert.equal(row.declaredContextWindowTokens, 200000);
  assert.deepEqual(row.contextTiers, ["long_context"]);
  assert.match(result.capabilities.coverage, /Free.*Fusion/);
  assert.match(result.capabilities.coverage, /does not certify account eligibility/);
  assert.equal(result.capabilities.contextTier.status, "conditional");
});
