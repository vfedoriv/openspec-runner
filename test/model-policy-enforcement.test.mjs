import { test } from "node:test";
import assert from "node:assert/strict";
import * as policy from "../dist/model-policy.js";
import { resolveFeatureApprovalSettings } from "../dist/feature.js";
import { codexHarness } from "../dist/harnesses/codex.js";
import { claudeHarness } from "../dist/harnesses/claude.js";
import { superviseWorker } from "../dist/worker.js";
import * as enforcement from "../dist/model-policy-enforcement.js";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { executable, featureFixture, git } from "./helpers/feature-fixture.mjs";
import { storePlanningFixture } from "./helpers/store-planning-fixture.mjs";
import { Coordination } from "../dist/coordination.js";
import { editExecutionSettings } from "../dist/execution-settings.js";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";

const snapshot = policy.createModelPolicySnapshot({ version: 1, harnesses: { codex: {
  access: { mode: "open", deny: ["blocked"] },
} } });
const settings = model => ({ harness: "codex", model, effort: "high" });
const plan = { agent: "codex", modelPolicy: snapshot, config: { agents: {} },
  tasks: [{ id: "1.1", completed: false }], assignments: { "1.1": { model: "blocked", effort: "high", dependsOn: [], parallel: false } } };

test("approval cannot bypass policy through a role input", () => {
  assert.throws(() => resolveFeatureApprovalSettings({ plan, input: {
    implementation: settings("ok"), review: settings("blocked"), repair: settings("ok"),
  } }), /model-denied/);
});

test("approval enforces unfinished task selectors but preserves completed historical tasks", () => {
  const input = { implementation: settings("ok"), review: settings("ok"), repair: settings("ok") };
  assert.throws(() => resolveFeatureApprovalSettings({ plan, input }), /model-denied/);
  assert.equal(resolveFeatureApprovalSettings({ plan: { ...plan, tasks: [{ id: "1.1", completed: true }] }, input }).tasks["1.1"].model, "blocked");
});

test("new typed restrictions exempt historical tasks but apply when a task is reopened", () => {
  const typed = policy.createModelPolicySnapshot({ version: 1, harnesses: { codex: {
    taskTypes: [{ id: "careful" }], profiles: [{ id: "careful", model: "ok", effort: "high" }],
    rules: [{ id: "typed", role: "implementation", taskType: "careful", allowedProfiles: ["careful"] }],
  } } });
  const input = { implementation: settings("ok"), review: settings("ok"), repair: settings("ok") };
  const revised = { ...plan, modelPolicy: typed, tasks: [{ id: "1.1", completed: true }] };
  assert.equal(resolveFeatureApprovalSettings({ plan: revised, input }).tasks["1.1"].model, "blocked");
  assert.throws(() => resolveFeatureApprovalSettings({ plan: { ...revised, tasks: [{ id: "1.1", completed: false }] }, input }), /missing-task-type/);
  const saved = settings("historic");
  assert.equal(resolveFeatureApprovalSettings({ plan: { ...revised, tasks: [{ id: "1.1", completed: false }] }, input,
    satisfied: () => true, historical: { "1.1": saved } }).tasks["1.1"].model, "historic");
});

test("supplied task context cannot bypass committed role resolution", () => {
  const input = { implementation: { ...settings("ok"), contextWindowTokens: 128000 }, review: settings("ok"), repair: settings("ok"),
    tasks: { "1.1": { ...settings("ok"), contextWindowTokens: 64000 } } };
  assert.throws(() => resolveFeatureApprovalSettings({ plan: { ...plan, assignments: { "1.1": { dependsOn: [], parallel: false } } }, input }), /settings differ/);
});

test("policy assertion exposes stable diagnostic codes and ignores warning diagnostics", () => {
  assert.equal(typeof policy.assertPolicyDecision, "function");
  const denied = policy.evaluateModelPolicy({ harness: "codex", role: "implementation", subject: "task", choice: settings("blocked"), policy: snapshot.policy });
  assert.throws(() => policy.assertPolicyDecision(denied), /model-denied.*blocked/);
  policy.assertPolicyDecision({ ...denied, allowed: true, readyForLaunch: true, diagnostics: [{ severity: "warning", code: "blocked-recommendation", message: "warning" }] });
});

test("direct worker rejects its pinned denied selector before provider probing or log allocation", async t => {
  const dir = mkdtempSync(join(tmpdir(), "policy-worker-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "logs", "worker.log");
  const previous = codexHarness.capabilities;
  let probes = 0;
  codexHarness.capabilities = async () => { probes++; throw new Error("unexpected provider probe"); };
  t.after(() => { codexHarness.capabilities = previous; });
  await assert.rejects(superviseWorker({ agent: "codex", path: dir, settings: settings("blocked"),
    modelPolicy: snapshot, task: "1.1", worker: { log } }, dir, "prompt", () => {}), /model-denied/);
  assert.equal(probes, 0);
  assert.equal(existsSync(log), false);
  await assert.rejects(superviseWorker({ agent: "codex", path: dir, settings: settings("ok"), modelPolicy: null, role: "review", task: "1.1", worker: { log } }, dir, "prompt", () => {}), /role cannot override/);
  await assert.rejects(superviseWorker({ agent: "codex", path: dir, settings: settings("ok"), modelPolicy: undefined, worker: { log } }, dir, "prompt", () => {}), /regenerate/);
});

test("direct worker enforces runtime effort capability before log allocation", async t => {
  const dir = mkdtempSync(join(tmpdir(), "policy-worker-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "logs", "worker.log");
  const previous = codexHarness.capabilities;
  codexHarness.capabilities = async () => ({ harness: "codex", supported: true, supportedEfforts: ["low"], features: { effort: true } });
  t.after(() => { codexHarness.capabilities = previous; });
  await assert.rejects(superviseWorker({ agent: "codex", path: dir, settings: settings("ok"),
    modelPolicy: null, task: "1.1", worker: { log } }, dir, "prompt", () => {}), /effort/);
  assert.equal(existsSync(log), false);
});

test("direct unmanaged launch rejects denied policy before reserving state or worktrees", async t => {
  const { r, root } = featureFixture(t, { unchecked: true });
  writeFileSync(join(root, "openspec/model-policy.yaml"), JSON.stringify(snapshot.policy));
  git(root, "add", "."); git(root, "commit", "-m", "Restrict model");
  await assert.rejects(async () => r.launch("demo", ["1.1"], settings("blocked")), /model-denied/);
  assert.equal(r.read("demo"), undefined);
  assert.equal(git(root, "worktree", "list", "--porcelain").split("worktree ").length, 2);
});

test("execution edits and validate JSON reject denied concrete task settings", t => {
  const { root } = featureFixture(t, { unchecked: true });
  writeFileSync(join(root, "openspec/model-policy.yaml"), JSON.stringify(snapshot.policy));
  const patch = { changes: [{ path: ["tasks", "1.1", "model"], value: "blocked" }, { path: ["tasks", "1.1", "effort"], value: "high" }] };
  assert.throws(() => editExecutionSettings("demo", patch, undefined, root), /model-denied/);
  writeFileSync(join(root, "openspec/changes/demo/execution.yaml"), 'version: 2\ntasks:\n  "1.1": {model: blocked, effort: high}\n');
  assert.throws(() => execFileSync(process.execPath, [fileURLToPath(new URL("../bin/openspec-runner.js", import.meta.url)), "validate", "demo", "--json"],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), error => {
      assert.match(JSON.parse(error.stderr).error, /model-denied/); return true;
    });
});

test("direct task invocation cannot switch the committed implementation harness", t => {
  const { r } = featureFixture(t, { unchecked: true });
  assert.throws(() => r.preview("demo", ["1.1"], { harness: "claude", model: "sonnet" }, "HEAD", false, "claude"), /committed.*harness/);
});

test("direct unmanaged launch checks real effort capabilities before reserving state", async t => {
  const { r } = featureFixture(t, { unchecked: true });
  const previous = codexHarness.capabilities;
  codexHarness.capabilities = async () => ({ harness: "codex", supported: true, supportedEfforts: ["low"], features: { effort: true } });
  t.after(() => { codexHarness.capabilities = previous; });
  await assert.rejects(async () => r.launch("demo", ["1.1"], settings("ok")), /effort/);
  assert.equal(r.read("demo"), undefined);
});

test("retry rechecks capabilities and observed deny blocks later dispatch and integration while retaining resources", async t => {
  const { r, root } = featureFixture(t, { unchecked: true });
  writeFileSync(join(root, "openspec/model-policy.yaml"), JSON.stringify(snapshot.policy));
  git(root, "add", "."); git(root, "commit", "-m", "Pinned restriction");
  const previousCapabilities = codexHarness.capabilities, previousModels = codexHarness.models;
  let compatible = true;
  codexHarness.capabilities = async () => ({ harness: "codex", supported: true, supportedEfforts: [compatible ? "high" : "low"], features: { effort: true } });
  codexHarness.models = async () => ({ status: "unavailable", exhaustive: false });
  t.after(() => { codexHarness.capabilities = previousCapabilities; codexHarness.models = previousModels; });
  const [attempt] = await r.launch("demo", ["1.1"], settings("ok"));
  const state = r.read("demo"); state.attempts[0].phase = "failed"; r.save(state);
  compatible = false;
  await assert.rejects(r.launch("demo", ["1.1"], settings("ok"), "HEAD", true), /effort/);
  assert.equal(r.read("demo").attempts.length, 1);
  compatible = true;
  state.attempts[0].settings.observedModel = "blocked"; r.save(state);
  assert.throws(() => r.preview("demo", ["1.1"], settings("ok"), "HEAD", true), /observed.*model-denied/);
  assert.throws(() => r.integrate("demo", ["1.1"]), /observed.*model-denied/);
  assert.equal(existsSync(attempt.path), true);
  assert.equal(r.read("demo").attempts[0].settings.model, "ok");
  assert.equal(r.read("demo").attempts[0].settings.observedModel, "blocked");
});

test("managed approval checks unsupported role context before state or worktree allocation", async t => {
  const { f, r, root } = featureFixture(t, { unchecked: true });
  const input = { implementation: settings("ok"), review: { harness: "claude", model: "sonnet", contextWindowTokens: 128000 }, repair: settings("ok") };
  f.start("demo");
  const preview = f.planPreview("demo", input);
  await assert.rejects(f.approve("demo", input, preview.token), /numeric context|context override/i);
  assert.equal(f.read("demo").approval, undefined);
  assert.equal(r.read("demo"), undefined);
  assert.equal(git(root, "worktree", "list", "--porcelain").split("worktree ").length, 2);
});

test("managed review and repair reject incompatible effort before job allocation", async t => {
  const { f, approve, review, control } = featureFixture(t);
  await approve();
  const previous = codexHarness.capabilities;
  const denyEffort = async () => ({ harness: "codex", supported: true, supportedEfforts: ["low"], features: { effort: true } });
  codexHarness.capabilities = denyEffort;
  t.after(() => { codexHarness.capabilities = previous; });
  await assert.rejects(f.launch("demo", "review"), /effort/);
  assert.equal(f.read("demo").jobs.length, 0);
  codexHarness.capabilities = previous;
  control({ findings: [{ id: "F1", category: "correctness", location: "output.txt:1", impact: "Wrong output", correction: "Fix output" }] });
  await review();
  codexHarness.capabilities = denyEffort;
  await assert.rejects(f.launch("demo", "repair"), /effort/);
  assert.equal(f.read("demo").jobs.length, 1);
  assert.equal(f.read("demo").fixRounds, 0);
});

test("shared approval preflights capabilities and changed policy blocks new assignment", async t => {
  const f = storePlanningFixture(t);
  git(f.code, "config", "openspec-runner.repository", "api");
  f.write("openspec/changes/shared/tasks.md", "- [ ] 1.1 Deliver API\n");
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Shared scope");
  const contract = { repository: "contracts", context: { implementationRoot: f.code, planningRoot: f.storeRoot,
    changeRoot: join(f.storeRoot, "openspec/changes/shared"), change: "shared", source: "store", storeId: "team", artifactPaths: [], references: [] } };
  const c = new Coordination({ root: f.storeRoot, featureId: "product", repositories: { contracts: f.storeRoot, api: f.code }, execute: f.input().execute });
  const role = settings("ok");
  const manifest = { version: 2, featureId: "product", storeId: "team", sharedChange: "shared", coordinationBranch: "main",
    components: { api: { repository: "api", change: "demo", deliveryBranch: "main", dependencies: [],
      planning: { repository: "contracts", openspecRoot: "components/api/openspec" },
      settings: { implementation: role, tasks: {}, review: role, repair: role, maxFixRounds: 2, setup: [], verifyIntegration: [] } } },
    taskMapping: { "1.1": [{ type: "merged", componentId: "api" }] }, verification: [], completion: { requireAllMerged: true } };
  const head = () => git(f.storeRoot, "rev-parse", "HEAD");
  c.init({ contract, manifest: JSON.parse(JSON.stringify(manifest)), expectedHead: head(), operationId: "init" });
  const previousCapabilities = codexHarness.capabilities, previousModels = codexHarness.models;
  let probes = 0, allowed = false;
  codexHarness.capabilities = async () => { probes++; return { harness: "codex", supported: true, supportedEfforts: [allowed ? "high" : "low"], features: { effort: true } }; };
  codexHarness.models = async () => ({ status: "unavailable", exhaustive: false });
  t.after(() => { codexHarness.capabilities = previousCapabilities; codexHarness.models = previousModels; });
  const input = () => ({ contract, id: "approval", operationId: "approve", expectedHead: head(), token: c.approvalPreview({ contract }).token, approvedBy: "user" });
  await assert.rejects(c.approve(input()), /effort/);
  assert.equal(c.snapshot().records.filter(record => record.kind === "approval").length, 0);
  allowed = true; probes = 0;
  await c.approve(input());
  assert.equal(probes, 1, "one provider snapshot serves all roles and tasks");
  f.write("components/api/openspec/model-policy.yaml", JSON.stringify({ version: 1, harnesses: { codex: { access: { deny: ["ok"] } } } }));
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Restrict future assignments");
  assert.throws(() => c.assignmentPreview({ contract, componentId: "api", owner: "owner" }), /model-denied/);
});

test("a policy edit while provider preflight is awaited rejects before allocation", async t => {
  const { r, root } = featureFixture(t, { unchecked: true });
  const previousCapabilities = codexHarness.capabilities, previousModels = codexHarness.models;
  codexHarness.capabilities = async () => {
    writeFileSync(join(root, "openspec/model-policy.yaml"), "version: 1\nharnesses: {}\n");
    git(root, "add", "."); git(root, "commit", "-m", "Changed during discovery");
    return { harness: "codex", supported: true, features: { effort: true } };
  };
  codexHarness.models = async () => ({ status: "unavailable", exhaustive: false });
  t.after(() => { codexHarness.capabilities = previousCapabilities; codexHarness.models = previousModels; });
  await assert.rejects(r.launch("demo", ["1.1"], settings("ok")), /changed during provider preflight/);
  assert.equal(r.read("demo"), undefined);
});

test("observed identity is separate evidence and blocks only known access violations", () => {
  assert.equal(typeof enforcement.assertObservedModelPolicy, "function");
  const attempt = { agent: "codex", settings: { ...settings("alias"), observedModel: "expanded" }, modelPolicy: snapshot };
  enforcement.assertObservedModelPolicy(attempt);
  enforcement.assertObservedModelPolicy({ ...attempt, settings: settings("alias") });
  assert.throws(() => enforcement.assertObservedModelPolicy({ ...attempt, settings: { ...settings("alias"), observedModel: "blocked" } }), /observed.*model-denied/);
  assert.equal(attempt.settings.model, "alias");
});

for (const observed of ["expanded", "blocked", undefined]) test(`Claude stream preserves requested profile and observed ${observed ?? "unknown"} identity`, async t => {
  const { root, bin } = featureFixture(t);
  const previousCapabilities = claudeHarness.capabilities, previousModels = claudeHarness.models;
  claudeHarness.capabilities = async () => ({ harness: "claude", supported: true, features: { effort: true } });
  claudeHarness.models = async () => ({ status: "unavailable", exhaustive: false });
  t.after(() => { claudeHarness.capabilities = previousCapabilities; claudeHarness.models = previousModels; });
  const session = "00000000-0000-4000-8000-000000000000";
  executable(join(bin, "claude"), `(async () => {
    for await (const chunk of process.stdin) {}
    console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)},model:${JSON.stringify(observed)}}));
    console.log(JSON.stringify({type:'result',subtype:'success',session_id:${JSON.stringify(session)}}));
  })();`);
  const pinned = policy.createModelPolicySnapshot({ version: 1, harnesses: { claude: {
    access: { mode: "allowlist", allow: ["alias"], deny: ["blocked"] },
    profiles: [{ id: "profile", model: "alias", effort: "high" }],
    rules: [{ id: "review", role: "review", allowedProfiles: ["profile"] }],
  } } });
  writeFileSync(join(root, "openspec/model-policy.yaml"), JSON.stringify({ version: 1, harnesses: { claude: { access: { deny: ["alias"] } } } }));
  const attempt = { agent: "claude", role: "review", path: root, expectedSession: session,
    settings: { harness: "claude", model: "alias", effort: "high" }, modelPolicy: pinned,
    worker: { log: join(root, "worker.log") } };
  const result = superviseWorker(attempt, root, "prompt", () => {}, update => update(attempt));
  if (observed === "blocked") await assert.rejects(result, /observed.*model-denied/);
  else assert.equal(await result, 0);
  assert.equal(attempt.settings.model, "alias");
  assert.equal(attempt.settings.observedModel, observed);
  assert.equal(existsSync(attempt.worker.log), true);
  if (observed === "blocked") assert.throws(() => enforcement.assertObservedModelPolicy(attempt), /retain evidence and resources/);
});
