import { executable } from "./helpers/feature-fixture.mjs";
import { Feature } from "../dist/feature.js";
import { installDiscoveryProviders } from "./helpers/provider-discovery.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { repository } from "../dist/system.js";
import { loadPlan } from "../dist/plan.js";
import { processStart } from "../dist/processes.js";
import { actionsFor, projectTarget } from "../dist/dashboard-actions.js";
import { runDashboardAction } from "../dist/dashboard-action-runner.js";
import { Runner } from "../dist/runner.js";
const reader = await import("../dist/dashboard-reader.js").catch(() => ({}));
export function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "dashboard-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-b", "main"], { cwd: root, stdio: "ignore" });
  mkdirSync(join(root, "openspec/changes/demo"), { recursive: true });
  writeFileSync(join(root, "openspec/runner.yaml"), "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\n");
  writeFileSync(join(root, "openspec/changes/demo/tasks.md"), "- [ ] 1.1 First\n- [ ] 1.2 Second\n");
  writeFileSync(join(root, "openspec/changes/demo/execution.yaml"), JSON.stringify({ version: 2, tasks: { "1.1": {}, "1.2": { dependsOn: ["1.1"] } } }));
  const repo = repository(root);
  mkdirSync(repo.stateDir, { recursive: true });
  return { root, repo };
}
test("dashboard discovers a task-only change and creates settings only after confirmation", async t => {
  const { root } = fixture(t);
  const destination = join(root, "openspec/changes/demo/execution.yaml");
  rmSync(destination);
  const snapshot = reader.collectDashboard({ cwd: root });
  assert.equal(snapshot.features[0].missingExecution, true);
  assert.ok(snapshot.tasks.every(task => !task.ready));
  assert.ok(actionsFor({ ...snapshot, features: [] }, projectTarget).some(action => action.id === "project:doctor"));
  const actions = actionsFor(snapshot, snapshot.features[0].id);
  const signal = new AbortController().signal;
  const preview = await runDashboardAction({ snapshot, signal, action: actions.find(action => action.id.endsWith(":starter-preview")) });
  assert.match(preview.text, /"created": false/);
  const action = { ...actions.find(action => action.id.endsWith(":starter-create")), argv: ["launch", "demo"] };
  const review = await runDashboardAction({ snapshot, signal, action });
  assert.match(review.text, /init-execution.*demo/);
  assert.throws(() => readFileSync(destination), /ENOENT/);
  const result = await runDashboardAction({ snapshot, signal, action, confirmation: review.confirmation });
  assert.match(result.text, /"created": true/);
  const content = readFileSync(destination, "utf8");
  await assert.rejects(runDashboardAction({ snapshot, signal, action, confirmation: review.confirmation }), /no longer eligible/);
  assert.equal(readFileSync(destination, "utf8"), content);
});

async function approval(root, t) {
  installDiscoveryProviders(t, root);
  executable(join(root, "discovery-bin/openspec"), "console.log(JSON.stringify(process.argv[2] === 'status' ? { artifacts: [] } : { state: 'ready' }));");
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("config", "user.name", "Test"); git("config", "user.email", "test@example.invalid"); git("add", "."); git("commit", "-m", "Planning");
  const f = new Feature(root); f.start("demo");
  const role = { harness: "codex", model: "fixture", effort: "low" }, settings = { implementation: role, review: role, repair: role, maxFixRounds: 2 };
  await f.approve("demo", settings, f.planPreview("demo", settings).token);
  return f.read("demo").approval;
}
function state(root, attempts = [], version = 2) {
  return { version, change: "demo", fingerprint: loadPlan(root, "demo").fingerprint, integration: { path: root, branch: "main", base: "base" }, head: "head", baseline: [], attempts, ...(version === 2 ? { batches: attempts.map(a => ({ id: `batch-${a.id}`, harness: "codex", attempts: [a.id] })) } : {}) };
}

test("dashboard integration confirmation rejects a changed recorded head", async t => {
  const { root, repo } = fixture(t);
  execFileSync("git", ["add", "."], { cwd: root });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "plan"], { cwd: root });
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const recorded = state(root);
  recorded.head = head;
  recorded.integration.base = head;
  recorded.transaction = { before: head, tasks: ["1.1"], pending: [] };
  const statePath = join(repo.stateDir, "demo.json");
  writeFileSync(statePath, JSON.stringify(recorded));
  const snapshot = reader.collectDashboard({ cwd: root });
  const action = actionsFor(snapshot, "local:demo").find(entry => entry.id.endsWith(":integrate-abort"));
  assert.ok(action);
  const signal = new AbortController().signal;
  const { confirmation } = await runDashboardAction({ snapshot, signal, action });
  assert.match(confirmation, /Abort integration/);
  const identity = new Runner(root).actionIdentity("demo");
  recorded.head = "a".repeat(40);
  writeFileSync(statePath, JSON.stringify(recorded));
  await assert.rejects(runDashboardAction({ snapshot, signal, action, confirmation }), /Action changed/);
  assert.throws(() => new Runner(root, identity).integrate("demo", [], "abort"), /Runner state changed/);
  assert.equal(readFileSync(statePath, "utf8"), JSON.stringify(recorded));
  recorded.head = head;
  writeFileSync(statePath, JSON.stringify(recorded));
  const result = await runDashboardAction({ snapshot, signal, action, confirmation });
  assert.equal(JSON.parse(result.text).aborted, true);
  assert.equal(new Runner(root).read("demo").transaction, undefined);
});
function attempt(root, id, phase = "running") {
  return { modelPolicy: null, id, task: "1.1", description: "First", fingerprint: "fingerprint", settings: { model: "a", effort: "high" }, parallel: false, phase, terminal: {}, path: root, branch: id, base: "base", worker: { token: id, log: join(root, `${id}.log`), pid: process.pid, processStart: "reused-pid" } };
}
function collect(root) { assert.equal(typeof reader.collectDashboard, "function", "snapshot reader must exist"); return reader.collectDashboard({ cwd: root }); }
test("reader discovers prelaunch and retained features", t => {
  const { root, repo } = fixture(t);
  mkdirSync(join(repo.stateDir, "features"));
  writeFileSync(join(repo.stateDir, "features/archived.json"), JSON.stringify({ version: 1, change: "archived", planningRoot: root, phase: "completed", jobs: [], fixRounds: 0, approvalHistory: [], completedAt: "now" }));
  writeFileSync(join(repo.stateDir, "demo.json"), JSON.stringify(state(root, [attempt(root, "old", "failed"), attempt(root, "new")])));
  writeFileSync(join(repo.stateDir, "lock.json"), "{}");
  const s = collect(root);
  assert.deepEqual(s.features.map(f => f.id), ["local:archived", "local:demo"]);
  assert.equal(s.tasks.length, 2);
  assert.equal(s.sessions.length, 2);
  assert.equal(s.tasks[0].attempts.length, 2);
  assert.equal(s.features[1].total, 2);
  assert.equal(s.features[1].completed, 0);
});
test("reader isolates malformed sources and reads current state without writes", t => {
  const { root, repo } = fixture(t);
  writeFileSync(join(repo.stateDir, "broken.json"), "{");
  writeFileSync(join(repo.stateDir, "unsupported.json"), '{"version":99}');
  for (const version of [2]) {
    const path = join(repo.stateDir, "demo.json"), bytes = JSON.stringify(state(root, [], version));
    writeFileSync(path, bytes);
    const s = collect(root);
    assert.equal(s.features.find(f => f.change === "demo").total, 2);
    assert.deepEqual(s.errors.map(e => e.source).sort(), ["local:broken", "local:unsupported"]);
    assert.equal(readFileSync(path, "utf8"), bytes);
    assert.deepEqual(readdirSync(repo.stateDir).sort(), ["broken.json", "demo.json", "unsupported.json"]);
  }
});
test("reader explains dependencies drift transactions approvals findings and repair limits", async t => {
  const { root, repo } = fixture(t);
  const approved = await approval(root, t);
  const initial = collect(root);
  assert.equal(initial.tasks[0].ready, true);
  assert.match(initial.tasks[1].reasons.join(" "), /depend.*1\.1/i);
  const saved = state(root, [attempt(root, "done", "completed")]);
  saved.fingerprint = "changed";
  saved.transaction = { tasks: ["1.1"], current: "1.1", before: "a", phase: "merging", marker: "m" };
  writeFileSync(join(repo.stateDir, "demo.json"), JSON.stringify(saved));
  mkdirSync(join(repo.stateDir, "features"), { recursive: true });
  writeFileSync(join(repo.stateDir, "features/demo.json"), JSON.stringify({ version: 1, change: "demo", planningRoot: root, phase: "awaiting-final-approval", fixRounds: 1, jobs: [{ ...attempt(root, "review", "completed"), role: "review", round: 1, approvalToken: "a", findings: [{ id: "blocking", category: "spec", impact: "broken", location: "x", correction: "fix" }, { id: "advisory", category: "style", impact: "style", location: "x", correction: "polish" }] }], approvalHistory: [], approval: { ...approved, maxFixRounds: 1, fingerprint: "old" } }));
  const s = collect(root), messages = s.attention.map(a => a.message).join(" ");
  for (const pattern of [/drift|changed/i, /integration/i, /missing report/i, /final approval/i, /blocking/i, /advisory/i, /repair.*limit/i]) assert.match(messages, pattern);
  assert.equal(s.tasks.every(t => !t.ready), true);
});
test("reader separates recorded phase report process and terminal", t => {
  const { root, repo } = fixture(t), a = attempt(root, "one", "running");
  a.report = { attempt: "one", task: "1.1", session: "s", outcome: "completed", summary: "turn", verification: [] };
  writeFileSync(join(repo.stateDir, "demo.json"), JSON.stringify(state(root, [a])));
  let session = collect(root).sessions[0];
  assert.equal(session.phase, "running"); assert.equal(session.reportOutcome, "completed");
  assert.equal(session.process, "unknown"); assert.equal(session.terminal, "unavailable");
  a.worker.processStart = processStart(process.pid);
  writeFileSync(join(repo.stateDir, "demo.json"), JSON.stringify(state(root, [a])));
  session = collect(root).sessions[0];
  assert.equal(session.process, ["linux", "win32"].includes(process.platform) ? "running" : "unknown");
  a.worker.exitedAt = "now";
  writeFileSync(join(repo.stateDir, "demo.json"), JSON.stringify(state(root, [a])));
  assert.equal(collect(root).sessions[0].process, "exited");
});
test("reader counts retained completion inventory after planning artifacts are archived", t => {
  const { root, repo } = fixture(t), saved = state(root);
  saved.completion = { tasks: ["1.1", "1.2"], fingerprint: saved.fingerprint, head: "head" };
  saved.baseline = ["1.1", "1.2"];
  writeFileSync(join(repo.stateDir, "demo.json"), JSON.stringify(saved));
  rmSync(join(root, "openspec/changes/demo"), { recursive: true });
  const s = collect(root);
  assert.equal(s.features[0].completed, 2); assert.equal(s.features[0].total, 2);
});
test("reader resolves linked worktree and preserves runtime bytes and git refs", t => {
  const { root, repo } = fixture(t);
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "base"], { cwd: root, stdio: "ignore" });
  const linked = `${root}-linked`;
  t.after(() => rmSync(linked, { recursive: true, force: true }));
  execFileSync("git", ["worktree", "add", "-b", "linked", linked], { cwd: root, stdio: "ignore" });
  const bytes = JSON.stringify(state(root, [attempt(root, "old", "integrated")]));
  writeFileSync(join(repo.stateDir, "demo.json"), bytes);
  const refs = execFileSync("git", ["show-ref"], { cwd: root, encoding: "utf8" });
  const s = collect(linked);
  assert.equal(s.repository.root, linked); assert.equal(s.repository.currentWorktree, linked);
  assert.equal(s.repository.common, repo.common); assert.equal(s.repository.stateDir, repo.stateDir);
  assert.equal(s.features[0].id, "local:demo"); assert.equal(s.sessions[0].phase, "integrated");
  assert.equal(readFileSync(join(repo.stateDir, "demo.json"), "utf8"), bytes);
  assert.equal(execFileSync("git", ["show-ref"], { cwd: root, encoding: "utf8" }), refs);
  assert.deepEqual(readdirSync(repo.stateDir), ["demo.json"]);
});
test("reader blocks managed launch when pinned planning root drifts", async t => {
  const { root, repo } = fixture(t), pinned = join(root, "pinned");
  mkdirSync(join(pinned, "openspec/changes/demo"), { recursive: true });
  writeFileSync(join(pinned, "openspec/runner.yaml"), "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\n");
  writeFileSync(join(pinned, "openspec/changes/demo/tasks.md"), "- [ ] 1.1 Changed description\n- [ ] 1.2 Second\n");
  writeFileSync(join(pinned, "openspec/changes/demo/execution.yaml"), JSON.stringify({ version: 2, tasks: { "1.1": {}, "1.2": { dependsOn: ["1.1"] } } }));
  const settings = { model: "a", effort: "high" };
  const approved = await approval(root, t);
  writeFileSync(join(repo.stateDir, "features/demo.json"), JSON.stringify({ version: 1, change: "demo", planningRoot: pinned, phase: "implementing", jobs: [], fixRounds: 0, approvalHistory: [], approval: approved }));
  const s = collect(root);
  assert.equal(s.tasks[0].ready, false);
  assert.match(s.tasks[0].reasons.join(" "), /approval.*current plan/i);
});

import { stableDigest } from "../dist/coordination-state.js";
import { contextFingerprint } from "../dist/openspec-context.js";
import { expectedContextPaths, readComponentBinding } from "../dist/component-state.js";
test("reader blocks valid reserved component import before feature state exists", t => {
  const { root, repo } = fixture(t), sha = "a".repeat(40);
  const files = [{ path: "AGENTS.md", content: "Pinned guidance\n" }];
  const settings = { model: "test-model", effort: "high", harness: "codex" };
  const assignment = {
    version: 1, kind: "assignment", id: "assignment", featureId: "feature", operationId: "assign", createdAt: "2026-10-07T00:00:00Z",
    approvalId: "approval", componentId: "api", owner: "alice", repository: "api", change: "demo", base: sha,
    modelPolicy: null, satisfiedTasks: [], planFingerprint: loadPlan(root, "demo").fingerprint,
    contract: { version: 1, repository: "contracts", revision: sha, change: "shared", fingerprint: contextFingerprint({ files }), files },
    settings: { implementation: settings, tasks: { "1.1": settings, "1.2": settings }, review: settings, repair: settings, maxFixRounds: 2, verifyIntegration: [], setup: [] },
    dependencies: [],
  };
  const resources = { terminal: "manual", worktrees: "git", worktreeRoot: join(root, "runtime") };
  const binding = { version: 1, phase: "reserved", repository: "api", change: "demo", assignmentId: "assignment", featureId: "feature", historyRevision: sha, assignment, resources, contextPaths: expectedContextPaths({ stateDir: repo.stateDir, assignment }), token: stableDigest({ value: { assignment, historyRevision: sha, resources } }) };
  mkdirSync(join(repo.stateDir, "components"));
  const path = join(repo.stateDir, "components/demo.json"), bytes = JSON.stringify(binding);
  writeFileSync(path, bytes);
  assert.equal(readComponentBinding({ stateDir: repo.stateDir, change: "demo" }).phase, "reserved");
  const s = collect(root);
  assert.deepEqual(s.errors, []);
  assert.equal(s.features[0].state, undefined);
  assert.equal(s.tasks[0].ready, false);
  assert.match(s.tasks[0].reasons.join(" "), /import|binding|reservation/i);
  assert.equal(readFileSync(path, "utf8"), bytes);
});

test("reader rejects prior runner state without rewriting it", t => { const {root,repo}=fixture(t);const path=join(repo.stateDir,"demo.json"),bytes=JSON.stringify(state(root,[],1));writeFileSync(path,bytes);const s=collect(root);assert.match(s.errors.find(e=>e.source==='local:demo').message,/regenerate.*approval/);assert.equal(readFileSync(path,'utf8'),bytes);});

test("dashboard shows a passive planning difference count and details command", async t => {
  const { root } = fixture(t);
  await approval(root, t);
  writeFileSync(join(root, "openspec/changes/demo/design.md"), "Updated");
  const snapshot = reader.collectDashboard({ cwd: root });
  assert.match(snapshot.attention.map(a => a.message).join(" "), /1 difference.*plan diff demo --json/);
});
