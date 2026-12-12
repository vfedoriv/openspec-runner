import test from "node:test";
import assert from "node:assert/strict";
import { desktopPathCommand, validateDashboardPath } from "../dist/dashboard-paths.js";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync, existsSync, chmodSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { collectDashboard } from "../dist/dashboard-reader.js";
import { repository } from "../dist/system.js";
import { loadPlan } from "../dist/plan.js";
import { featureFixture, featureSettings, blocker, git } from "./helpers/feature-fixture.mjs";
const module = await import("../dist/dashboard-actions.js").catch(() => ({}));
const actionsFor = (...args) => { assert.equal(typeof module.actionsFor, "function", "action allowlist is implemented"); return module.actionsFor(...args); };
const previewCommand = (...args) => module.previewCommand(...args);
const runnerModule = await import("../dist/dashboard-action-runner.js").catch(() => ({}));

test("Windows dashboard cancellation confirms its child tree is stopped", { skip: process.platform !== "win32", timeout: 30000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "dashboard-tree-")), marker = join(root, "child.pid");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const controller = new AbortController();
  const source = `const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});c.once('spawn',()=>setTimeout(()=>require('node:fs').writeFileSync(${JSON.stringify(marker)},String(c.pid)),300));setInterval(()=>{},1000);`;
  const pending = runnerModule.dashboardChild(process.execPath, ["-e", source], root, controller.signal);
  const deadline = Date.now() + 10000;
  while (!existsSync(marker) && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
  assert.equal(existsSync(marker), true);
  const pid = Number(readFileSync(marker, "utf8"));
  t.after(() => { try { process.kill(pid); } catch {} });
  controller.abort();
  await assert.rejects(pending, /cancel/i);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("action runner rejects forged command execution", async () => {
  assert.equal(typeof runnerModule.runDashboardAction, "function", "safe action runner is implemented");
  const s = snapshot();
  await assert.rejects(runnerModule.runDashboardAction({ snapshot: s, action: { id: "local:change:inspect", kind: "command", available: true, argv: ["anything"] }, signal: new AbortController().signal }), /kind|command/i);
});

const snapshot = () => ({ version: 1, collectedAt: "now", repository: { root: "/tmp", common: "/tmp", stateDir: "/tmp", currentWorktree: "/tmp" }, features: [{ id: "local:change", change: "change", origin: "local", taskIds: ["local:change:task:1.1"], sessionIds: [], completed: 0, total: 1 }], tasks: [{ id: "local:change:task:1.1", featureId: "local:change", task: { id: "1.1", description: "work", completed: false, line: 0 }, ready: true, reasons: [], attempts: [] }], sessions: [], assignments: [], attention: [], errors: [], sources: {} });

test("managed approval composition is unavailable for an imported assignment", async () => {
  const s = snapshot();
  s.features[0].state = { phase: "implementing", jobs: [] };
  s.assignments.push({ featureId: s.features[0].id, binding: {} });
  const action = actionsFor(s, s.features[0].id).find(row => row.id.endsWith(":managed-plan-settings"));
  assert.equal(action.available, false);
  await assert.rejects(runnerModule.runDashboardAction({ snapshot: s, action, signal: new AbortController().signal }), /delegated assignment/);
});

test("launch previews require exact tasks and delegate default resolution to the CLI", () => {
  const s = snapshot(), a = actionsFor(s, s.features[0].id).find(a => a.id.endsWith(":launch-preview"));
  assert.throws(() => previewCommand(s, a, {}), /task/i);
  assert.deepEqual(previewCommand(s, a, { taskIds: ["1.1"] }), ["launch", "change", "--tasks", "1.1", "--dry-run", "--json"]);
  assert.throws(() => previewCommand(s, a, { taskIds: ["1.2"], model: "m", effort: "high" }), /task/i);
  assert.deepEqual(previewCommand(s, { ...a, argv: ["rm", "-rf", "/"] }, { taskIds: ["1.1"], model: "m", effort: "high" }), ["launch", "change", "--tasks", "1.1", "--default-model", "m", "--default-effort", "high", "--dry-run", "--json"]);
});

test("managed launch rejects invocation model, effort, harness, and base overrides", () => {
  const s = snapshot();
  s.features[0].state = { approval: { token: "approved" }, jobs: [] };
  const action = actionsFor(s, s.features[0].id).find(a => a.id.endsWith(":launch-preview"));
  for (const override of [{ model: "m" }, { effort: "high" }, { launchAgent: "claude" }, { launchBase: "HEAD" }])
    assert.throws(() => previewCommand(s, action, { taskIds: ["1.1"], ...override }), /approved settings without overrides/);
});

test("feature previews prefill only fresh, valid suggestions and use the submitted IDs", () => {
  const s = snapshot(), feature = s.features[0];
  s.tasks.push({ ...s.tasks[0], id: "second", task: { ...s.tasks[0].task, id: "1.2" } });
  const launch = ["launch", "change", "--tasks", "1.1,1.2", "--dry-run", "--json"];
  const action = () => actionsFor(s, feature.id).find(a => a.id.endsWith(":launch-preview"));
  feature.nextAction = { launch };
  assert.equal(action().label, "Preview suggested batch");
  assert.equal(action().initialTasks, "1.1,1.2");
  assert.equal(previewCommand(s, action(), { taskIds: ["1.2"], model: "m", effort: "high" })[3], "1.2");
  for (const overrides of [{ 1: "other" }, { 3: "1.1,1.1" }, { 3: "1.3" }, { 4: "--execute" }]) {
    feature.nextAction.launch = Object.assign([...launch], overrides);
    assert.equal(action().initialTasks, undefined);
  }
  feature.nextAction.launch = launch;
  s.tasks[1].ready = false;
  assert.equal(action().initialTasks, undefined);
  s.tasks[1].ready = true;
  s.sources[feature.id] = { stale: true, collectedAt: "then" };
  assert.equal(action().initialTasks, undefined);
  assert.equal(actionsFor(s, s.tasks[0].id).find(a => a.id.endsWith(":launch-preview")).initialTasks, "1.1");
});

test("coordination authority blockers prevent previews even with explicit settings", () => {
  const s = snapshot(); s.tasks[0].ready = false; s.tasks[0].reasons = ["Coordination authority: Assignment revoked"];
  const a = actionsFor(s, s.tasks[0].id).find(a => a.id.endsWith(":launch-preview"));
  assert.equal(a.available, false);
  assert.throws(() => previewCommand(s, { ...a, available: true }, { taskIds: ["1.1"], model: "m", effort: "high" }), /authority/i);
  s.features[0].state = { approval: { token: "approved" } };
  const review = actionsFor(s, s.features[0].id).find(a => a.id.endsWith(":review-preview"));
  assert.equal(review.available, false);
  assert.throws(() => previewCommand(s, { ...review, available: true }), /authority/i);
});

test("fully explicit unmanaged assignments avoid calling-session overrides", () => {
  const s = snapshot(); s.tasks[0].assignment = { model: "explicit", effort: "high", dependsOn: [], parallel: false };
  const a = actionsFor(s, s.tasks[0].id).find(a => a.id.endsWith(":launch-preview"));
  assert.deepEqual(previewCommand(s, a, { taskIds: ["1.1"] }), ["launch", "change", "--tasks", "1.1", "--dry-run", "--json"]);
});

test("mutation commands and unsafe final verification cannot execute as previews", () => {
  const s = snapshot(); s.features[0].state = { phase: "awaiting-final-approval" };
  const actions = actionsFor(s, s.features[0].id);
  assert.throws(() => previewCommand(s, { ...actions[0], kind: "command", argv: ["launch", "change"] }, {}), /preview/i);
  assert.equal(actions.find(a => a.id.endsWith(":final-preview")).available, false);
  assert.equal(actions.find(a => a.id.endsWith(":archive-preview")).available, false);
});

test("child cancellation stops promptly while streams remain separate and sanitized", async () => {
  const signal = new AbortController();
  const running = runnerModule.dashboardChild(process.execPath, ["-e", "setInterval(()=>{},1000)"], process.cwd(), signal.signal);
  setTimeout(() => signal.abort(), 40);
  await assert.rejects(running, /cancel/i);
  const result = await runnerModule.dashboardChild(process.execPath, ["-e", "process.stdout.write('\\x1b[31mout\\x1b[0m');process.stderr.write('err')"], process.cwd(), new AbortController().signal);
  assert.deepEqual(result, { stdout: "out", stderr: "err" });
  await assert.rejects(runnerModule.dashboardChild(process.execPath, ["-e", "process.stdout.write('x'.repeat(1048577))"], process.cwd(), new AbortController().signal), /1 MiB/);
  await assert.rejects(runnerModule.dashboardChild(process.execPath, ["-e", "process.stderr.write('failure');process.exit(9)"], process.cwd(), new AbortController().signal), /9.*failure/);
});

test("unresponsive action child times out without accepting partial output", async () => {
  assert.equal(runnerModule.dashboardChildTimeoutMs, 30000);
  await assert.rejects(runnerModule.dashboardChild(process.execPath, ["-e", "process.stdout.write('partial');setInterval(()=>{},1000)"], process.cwd(), new AbortController().signal, false, undefined, false, 500), /timed out after 500 milliseconds/);
});

test("finished ambiguous manual missing and feature-role sessions cannot auto resume", () => {
  const s = snapshot();
  const a = { id: "one", phase: "running", path: process.cwd(), session: "saved", terminal: {} };
  for (const role of ["implementation", "review", "repair"]) {
    for (const change of [{ report: { outcome: "completed" } }, { worker: { exitedAt: "now" } }, { terminal: { closed: true } }, { path: "/missing-dashboard-path" }, { phase: "manual" }, { session: undefined }, { terminal: {} }]) {
      const session = { id: "local:change:attempt:one", featureId: "local:change", role, phase: "running", process: "unknown", terminal: "unknown", attempt: { ...a, ...change } };
      s.sessions = [session];
      assert.equal(actionsFor(s, session.id).find(a => a.kind === "focus").available, false);
    }
  }
});

test("diff rejects persisted revision text that could become a Git option", () => {
  const s = snapshot();
  s.sessions = [{ id: "local:change:attempt:bad", featureId: "local:change", role: "implementation", attempt: { path: process.cwd(), base: "--output=unexpected", terminal: {}, phase: "running" }, phase: "running", process: "unknown", terminal: "unknown" }];
  assert.equal(actionsFor(s, s.sessions[0].id).find(a => a.kind === "diff").available, false);
});

test("focus preserves the exact historical attempt and never creates or resumes a terminal", async t => {
  const root = mkdtempSync(join(tmpdir(), "dashboard-actions-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-b", "main"], { cwd: root, stdio: "ignore" });
  mkdirSync(join(root, "openspec/changes/demo"), { recursive: true });
  writeFileSync(join(root, "openspec/runner.yaml"), "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\n");
  writeFileSync(join(root, "openspec/changes/demo/tasks.md"), "- [ ] 1.1 First\n");
  writeFileSync(join(root, "openspec/changes/demo/execution.yaml"), '{"version":2,"tasks":{"1.1":{}}}');
  const repo = repository(root); mkdirSync(repo.stateDir, { recursive: true });
  const old = { modelPolicy: null, id: "old", task: "1.1", description: "First", fingerprint: "f", settings: { model: "m", effort: "high" }, phase: "running", session: "old-session", terminal: {}, path: root, branch: "old", base: "base" };
  const state = { version: 2, batches: [{ id: "batch", harness: "codex", attempts: ["old", "new"] }], change: "demo", fingerprint: loadPlan(root, "demo").fingerprint, head: "head", integration: { path: root, branch: "main", base: "base" }, baseline: [], attempts: [old, { ...old, id: "new", session: "new-session" }] };
  const path = join(repo.stateDir, "demo.json"); writeFileSync(path, JSON.stringify(state));
  const selected = collectDashboard({ cwd: root }), action = actionsFor(selected, "local:demo:attempt:old").find(a => a.kind === "focus");
  const before = readFileSync(path, "utf8"), refs = execFileSync("git", ["for-each-ref"], { cwd: root, encoding: "utf8" });
  const run = () => runnerModule.runDashboardAction({ snapshot: selected, action, signal: new AbortController().signal });
  assert.match((await run()).text, /old-session/);
  assert.doesNotMatch((await run()).text, /new-session/);
  assert.equal(readFileSync(path, "utf8"), before);
  assert.equal(execFileSync("git", ["for-each-ref"], { cwd: root, encoding: "utf8" }), refs);
  assert.deepEqual(readdirSync(repo.stateDir), ["demo.json"]);
  state.attempts[0].session = "changed"; writeFileSync(path, JSON.stringify(state));
  assert.match((await run()).text, /changed|disappeared/);
  const pathAction = actionsFor(selected, "local:demo:attempt:old").find(a => a.id.endsWith(":path-open-worktree"));
  state.attempts[0].path = join(root, "replacement"); writeFileSync(path, JSON.stringify(state));
  const pathResult = await runnerModule.runDashboardAction({ snapshot: selected, action: pathAction, signal: new AbortController().signal });
  assert.match(pathResult.text, /Saved path changed/);
  assert.ok(pathResult.text.includes(root));
  state.attempts[0].path = root;
  const oldPath = process.env.PATH, oldHerdr = process.env.HERDR_ENV;
  t.after(() => { process.env.PATH = oldPath; if (oldHerdr === undefined) delete process.env.HERDR_ENV; else process.env.HERDR_ENV = oldHerdr; });
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/herdr"), "#!/usr/bin/env node\nrequire('node:fs').writeFileSync('backend-started',String(process.pid));setInterval(()=>{},1000);\n"); chmodSync(join(root, "bin/herdr"), 0o755);
  process.env.PATH = `${join(root, "bin")}${process.platform === "win32" ? ";" : ":"}${oldPath}`; process.env.HERDR_ENV = "1";
  state.attempts[0].terminal = { backend: "herdr", pane: "saved-pane" }; writeFileSync(path, JSON.stringify(state));
  const live = collectDashboard({ cwd: root }), focus = actionsFor(live, "local:demo:attempt:old").find(a => a.kind === "focus");
  const controller = new AbortController(), started = Date.now();
  const pending = runnerModule.runDashboardAction({ snapshot: live, action: focus, signal: controller.signal });
  assert.ok(Date.now() - started < 100, "slow backend must not block the caller");
  const deadline = Date.now() + 3000;
  while (!existsSync(join(root, "backend-started")) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(existsSync(join(root, "backend-started")), true);
  controller.abort();
  await assert.rejects(pending, /cancel/i);
  const pid = Number(readFileSync(join(root, "backend-started"), "utf8"));
  const alive = () => { try { return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return false; } };
  const stopDeadline = Date.now() + 1000;
  while (alive() && Date.now() < stopDeadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(alive(), false, "new focus backend descendant must terminate on cancellation");
});

function audit(root) {
  const files = {};
  const visit = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) files[path] = readFileSync(path).toString("base64");
    }
  };
  visit(root);
  return { files, refs: git(root, "for-each-ref"), worktrees: git(root, "worktree", "list", "--porcelain") };
}

test("launch retry review and repair CLI previews preserve repository and runtime bytes", async t => {
  const fixture = featureFixture(t, { unchecked: true });
  (await fixture.approve());
  const run = async suffix => {
    const s = collectDashboard({ cwd: fixture.root });
    const target = suffix === "retry" ? s.tasks[0].id : s.features[0].id;
    const a = actionsFor(s, target).find(a => a.id.endsWith(`:${suffix}-preview`));
    const before = audit(fixture.root);
    const result = await runnerModule.runDashboardAction({ snapshot: s, action: a, input: { taskIds: ["1.1"] }, signal: new AbortController().signal });
    assert.equal(result.command.includes("--dry-run"), true);
    assert.equal(result.command.includes("--json"), true);
    assert.deepEqual(audit(fixture.root), before);
    return JSON.parse(result.text);
  };
  assert.equal((await run("launch")).tasks[0].task, "1.1");
  const snapshot = collectDashboard({ cwd: fixture.root });
  const action = actionsFor(snapshot, snapshot.features[0].id).find(entry => entry.id.endsWith(":launch-run"));
  const request = { snapshot, action, input: { taskIds: ["1.1"] }, signal: new AbortController().signal };
  const before = audit(fixture.root);
  const { confirmation } = await runnerModule.runDashboardAction(request);
  assert.match(confirmation, /"task": "1.1"/);
  assert.deepEqual(audit(fixture.root), before);
  const launched = await runnerModule.runDashboardAction({ ...request, confirmation });
  const [a] = JSON.parse(launched.text);
  assert.equal(a.task, "1.1");
  assert.ok(a.command);
  await assert.rejects(runnerModule.runDashboardAction({ ...request, confirmation }), /no longer eligible|not ready|attempt/i);
  const state = fixture.r.read("demo"); state.attempts[0].phase = "failed"; fixture.r.save(state);
  assert.equal((await run("retry")).tasks[0].task, "1.1");
  state.baseline = ["1.1"]; state.attempts = []; state.batches = []; fixture.r.save(state);
  assert.equal((await run("review")).role, "review");
  fixture.control({ findings: [blocker] });
  await fixture.review();
  assert.equal((await run("fix")).role, "repair");
});
test("dashboard manages approval, review, repair, final approval and archive", async t => {
  const fixture = featureFixture(t);
  const file = join(fixture.dir, "feature settings.json");
  const settings = JSON.stringify(featureSettings);
  writeFileSync(file, settings);
  const request = (suffix, input, job) => {
    const snapshot = collectDashboard({ cwd: fixture.root });
    const target = job ? snapshot.sessions.find(row => row.attempt.id === job) : snapshot.features[0];
    const action = actionsFor(snapshot, target.id).find(a => a.id.endsWith(`:managed-${suffix}`));
    assert.ok(action?.available, action?.reason ?? suffix);
    return { snapshot, action, input, signal: new AbortController().signal };
  };
  const run = async (...args) => {
    const action = request(...args);
    const review = await runnerModule.runDashboardAction(action);
    assert.ok(review.confirmation);
    return runnerModule.runDashboardAction({ ...action, confirmation: review.confirmation });
  };
  await run("start");
  const approval = request("plan", { settingsFile: file });
  const { confirmation, text } = await runnerModule.runDashboardAction(approval);
  assert.match(text, /"maxFixRounds": 2/);
  writeFileSync(file, settings + "\n");
  await assert.rejects(runnerModule.runDashboardAction({ ...approval, confirmation }), /settings changed/);
  assert.equal(fixture.f.read("demo").approval, undefined);
  writeFileSync(file, settings);
  await runnerModule.runDashboardAction({ ...approval, confirmation });
  const roleSettings = {
    ...featureSettings, maxFixRounds: 3,
    implementation: { harness: "codex", model: "new-default", effort: "medium" },
    review: { harness: "claude", model: "sonnet" },
  };
  const fromForm = request("plan-settings", { roleSettings });
  const formPreview = await runnerModule.runDashboardAction(fromForm);
  assert.match(formPreview.text, /"maxFixRounds": 3/);
  assert.match(formPreview.text, /Implementation default model/);
  assert.match(formPreview.text, /Settings JSON for CLI reuse/);
  assert.deepEqual(JSON.parse(formPreview.settingsJson), roleSettings);
  assert.ok(formPreview.confirmation);
  const planningPath = join(fixture.root, "openspec/changes/demo/tasks.md");
  const planningBytes = readFileSync(planningPath);
  writeFileSync(planningPath, Buffer.concat([planningBytes, Buffer.from("\n# Changed plan\n")]));
  await assert.rejects(runnerModule.runDashboardAction({ ...fromForm, confirmation: formPreview.confirmation }), /state or settings changed/);
  await assert.rejects(runnerModule.runDashboardAction(fromForm), /Commit current planning artifact|Planning artifacts must be committed/);
  writeFileSync(planningPath, planningBytes);
  await assert.rejects(runnerModule.runDashboardAction({
    ...fromForm,
    input: { roleSettings: { ...featureSettings, maxFixRounds: 4 } },
    confirmation: formPreview.confirmation,
  }), /settings changed/);
  assert.equal(fixture.f.read("demo").approval.maxFixRounds, 2);
  await runnerModule.runDashboardAction({ ...fromForm, confirmation: formPreview.confirmation });
  assert.equal(fixture.f.read("demo").approval.maxFixRounds, 3);
  assert.equal(fixture.f.read("demo").approval.implementation.model, "new-default");
  assert.equal(fixture.f.read("demo").approval.tasks["1.1"].model, "test-model", "completed task retains its historical approved tuple");
  assert.equal(fixture.f.read("demo").approval.review.effort, undefined);
  assert.equal(fixture.f.read("demo").approval.repair.harness, "codex");
  fixture.control({ findings: [blocker] });
  await run("review");
  await fixture.f.worker("demo", fixture.f.read("demo").jobs.at(-1).id);
  await assert.rejects(runnerModule.runDashboardAction(request("final")), /Blocking review findings/);
  await run("repair");
  const repair = fixture.f.read("demo").jobs.at(-1);
  await fixture.f.worker("demo", repair.id);
  await run("repair-integrate", undefined, repair.id);
  fixture.control({ findings: [] });
  await run("review");
  await fixture.f.worker("demo", fixture.f.read("demo").jobs.at(-1).id);
  await run("final");
  assert.ok(fixture.f.read("demo").finalApproval);
  fixture.control({ archiveCrash: true });
  await assert.rejects(run("archive"), /Action failed/);
  assert.equal(fixture.f.read("demo").phase, "archiving");
  fixture.control({ archiveCrash: false });
  assert.match(request("archive").action.label, /Resume archive/);
  await run("archive");
  assert.equal(fixture.f.read("demo").phase, "completed");
  assert.equal(fixture.getControl().archiveCalls, 1);
});

test("desktop path helpers keep shell metacharacters literal and reject paths outside runner roots", t => {
  const root = mkdtempSync(join(tmpdir(), "dashboard path "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = join(root, "say & copy.log");
  writeFileSync(log, "saved log");
  assert.doesNotThrow(() => validateDashboardPath(log, root, "log"));
  assert.throws(() => validateDashboardPath(join(root, ".."), root, "worktree"), /outside/);
  assert.throws(() => validateDashboardPath(log, root, "worktree"), /wrong file type/);
  assert.throws(() => validateDashboardPath(join(root, "missing.log"), root, "log"), /unavailable/);
  assert.deepEqual(desktopPathCommand(log, "log", false, "win32", {}).args, [log]);
  assert.equal(desktopPathCommand(log, "log", true, "win32", {}).stdin.toString("utf16le"), log);
  assert.equal(desktopPathCommand(log, "log", true, "linux", { WAYLAND_DISPLAY: "wayland-0" }).stdin.toString(), log);
  assert.equal(desktopPathCommand(log, "log", false, "linux", {}), undefined);
  assert.equal(desktopPathCommand(log, "log", true, "win32", { SSH_CONNECTION: "remote" }), undefined);
  const real = join(root, "real");
  const redirected = join(root, "redirected");
  mkdirSync(real);
  symlinkSync(real, redirected, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => validateDashboardPath(redirected, root, "worktree"), /redirected/);
});

test("clipboard helper transport sends the literal saved path on stdin", async () => {
  const path = "folder with spaces & punctuation/worker.log";
  const helper = desktopPathCommand(path, "log", true, "linux", { WAYLAND_DISPLAY: "wayland-0" });
  const result = await runnerModule.dashboardChild(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"],
    process.cwd(), new AbortController().signal, false, helper.stdin);
  assert.equal(result.stdout, path);
});

test("action menus project known worktree availability without consulting filesystem", () => {
  const s = snapshot();
  s.sessions = [{ id: "session", featureId: "local:change", worktreeAvailable: true, role: "implementation", phase: "running", process: "unknown", terminal: "unknown", attempt: { id: "saved", path: "/definitely-not-a-current-worktree", base: "a".repeat(40), phase: "running", session: "saved", terminal: { backend: "orca", pane: "saved-pane" } } }];
  const projected = actionsFor(s, "session");
  assert.equal(projected.find(a => a.kind === "diff").available, true);
  assert.equal(projected.find(a => a.kind === "focus").available, true);
  s.sessions[0].worktreeAvailable = false;
  assert.match(actionsFor(s, "session").find(a => a.kind === "diff").reason, /missing/);
  delete s.sessions[0].worktreeAvailable;
  assert.match(actionsFor(s, "session").find(a => a.kind === "diff").reason, /unknown/);
});

test("mutation child ignores cancellation after its readiness marker", async t => {
  const root = mkdtempSync(join(tmpdir(), "dashboard-mutation-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ready = join(root,"ready"), release = join(root,"release");
  const controller = new AbortController();
  const source = `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(ready)},'ready');const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);console.log('mutation completed');}},10);`;
  const pending = runnerModule.dashboardChild(process.execPath,["-e",source],root,controller.signal,true);
  const deadline = Date.now()+3000;
  while(!existsSync(ready)&&Date.now()<deadline) await new Promise(r=>setTimeout(r,10));
  assert.equal(existsSync(ready),true);
  controller.abort();
  writeFileSync(release,"go");
  assert.match((await pending).stdout,/mutation completed/);
});

test("successful helper retains its intentional background owner", { skip: process.platform !== "linux" }, async t => {
  const { observeProcess, processIsGone } = await import("../dist/platform-process.js");
  const root = mkdtempSync(join(tmpdir(),"dashboard-owner-")), marker=join(root,"owner");
  let identity;
  t.after(()=>{
    if(identity && observeProcess(identity.pid)?.createdAt===identity.createdAt) {try{process.kill(identity.pid,"SIGKILL");}catch{}}
    rmSync(root,{recursive:true,force:true});
  });
  const owner = `require('node:fs').writeFileSync(${JSON.stringify(marker)},String(process.pid));setInterval(()=>{},1000);`;
  const source = `const {spawn}=require('node:child_process');const fs=require('node:fs');const child=spawn(process.execPath,['-e',${JSON.stringify(owner)}],{stdio:'ignore'});child.unref();const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(marker)})){clearInterval(timer);console.log('copied');}},10);`;
  const result = await runnerModule.dashboardChild(process.execPath,["-e",source],root,new AbortController().signal);
  identity = observeProcess(Number(readFileSync(marker,"utf8")));
  assert.match(result.stdout,/copied/);
  assert.ok(identity,"successful helper's clipboard-style background owner must remain alive");
  assert.equal(processIsGone(identity.pid),false);
});

test("Store settings action exists without tasks or map and rejects unobserved scopes", async () => {
  const s = snapshot(); s.tasks = []; s.features = [];
  s.storeContext = { store: "/store" };
  s.settings = { targets: [{ id: "runner", kind: "runner", path: "/store/openspec/runner.yaml", selection: { storeRoot: "/store" }, editable: true }], errors: [], stale: false };
  const action = actionsFor(s, "project").find(a => a.id === "project:store-settings");
  assert.equal(action?.available, true);
  await assert.rejects(runnerModule.runDashboardAction({ snapshot: s, action, signal: new AbortController().signal, input: { settings: { targetId: "forged", operation: "read" } } }), /scope|target/i);
  s.settings.stale = true;
  assert.equal(actionsFor(s, "project").find(a => a.id === action.id).available, false);
});

test("Store settings child boundary preserves argv/stdin literals without shell interpretation", async t => {
  const root = mkdtempSync(join(tmpdir(), "dashboard-settings-child-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  const executable = join(root, "fake-cli.mjs"), marker = join(root, "executed");
  writeFileSync(executable, `let input='';for await(const chunk of process.stdin)input+=chunk;console.log(JSON.stringify({argv:process.argv.slice(2),input}));`);
  const command = ["store-settings", "--store", "Store path & literal", "--kind", "runner", "--file", "-", "--confirm", "server-token", "--json"];
  const patch = { changes: [{ path: ["setup"], value: [["node", "a b", `$(touch ${marker}); & echo literal`]] }] };
  const result = JSON.parse((await runnerModule.dashboardChild(process.execPath, [executable, ...command], root, new AbortController().signal, false, Buffer.from(JSON.stringify(patch)), true)).stdout);
  assert.deepEqual(result.argv, command); assert.deepEqual(JSON.parse(result.input), patch); assert.equal(existsSync(marker), false);
});
test("Store settings trusted action routes both upstream kinds and configured agent", async t => {
  const childProcess = await import("node:child_process"), { syncBuiltinESMExports } = await import("node:module");
  const root = mkdtempSync(join(tmpdir(), "dashboard-upstream-routing-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  const fake = join(root, "fake.mjs");
  writeFileSync(fake, `let input='';for await(const chunk of process.stdin)input+=chunk;console.log(JSON.stringify({target:{kind:process.argv[process.argv.indexOf('--kind')+1]},token:'exact-token',changes:input?JSON.parse(input).changes:[],diff:'paired diff',impacts:[],nextSteps:[],applied:process.argv.includes('--confirm')}));`);
  const spawn = childProcess.default.spawn;
  childProcess.default.spawn = (command, args, options) => spawn(process.execPath, [fake, ...args.slice(1)], options); syncBuiltinESMExports();
  t.after(() => { childProcess.default.spawn = spawn; syncBuiltinESMExports(); });
  for (const kind of ["openspec", "planning-rules", "execution"]) {
    const s = snapshot(); s.repository.root = root; s.storeContext = { store: "checkout path" };
    s.settings = { targets: [{ id: kind, kind, path: "observed", editable: true, selection: { storeRoot: "checkout path", componentId: "api", ...(kind === "planning-rules" ? { agent: "codex" } : kind === "execution" ? { change: "demo" } : {}) } }], errors: [], stale: false };
    const action = actionsFor(s, "project").find(a => a.id === "project:store-settings");
    const patch = { changes: [{ path: [kind === "openspec" ? "context" : "content"], value: "line\nnext" }] };
    for (const operation of ["read", "preview", "apply"]) {
      const result = await runnerModule.runDashboardAction({ snapshot: s, action: { ...action, argv: ["forged"] }, signal: new AbortController().signal, input: { settings: { targetId: kind, operation, ...(operation === "read" ? {} : { patch }) } }, ...(operation === "apply" ? { confirmation: "exact-token" } : {}) });
      assert.deepEqual(result.command.slice(0, 7), ["store-settings", "--store", "checkout path", "--component", "api", "--kind", kind]);
      assert.equal(result.command.includes("--change"), kind === "execution");
      if (kind === "execution") assert.equal(result.command[result.command.indexOf("--change") + 1], "demo");
      assert.equal(result.command.includes("--agent"), kind === "planning-rules"); assert.equal(result.command.includes("forged"), false);
      if (operation === "read") assert.equal(result.settingsDocument.target.kind, kind); else assert.deepEqual(result.settingsPreview.changes, patch.changes);
    }
  }
});

 test("task execution editor sends typed remove and explicit default patches", async t => {
  const childProcess = await import("node:child_process"), { syncBuiltinESMExports } = await import("node:module");
  const root = mkdtempSync(join(tmpdir(), "dashboard-assignment-patch-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  const fake = join(root, "fake.mjs");
  writeFileSync(fake, `let input='';for await(const chunk of process.stdin)input+=chunk;console.log(JSON.stringify({token:'token',changes:[{}],diff:JSON.stringify(JSON.parse(input))}));`);
  const spawn = childProcess.default.spawn;
  childProcess.default.spawn = (command, args, options) => spawn(process.execPath, [fake, ...args.slice(1)], options); syncBuiltinESMExports();
  t.after(() => { childProcess.default.spawn = spawn; syncBuiltinESMExports(); });
  const s = snapshot(); s.repository.root = root;
  const action = actionsFor(s, s.tasks[0].id).find(action => action.id.endsWith(":edit-models"));
  const result = await runnerModule.runDashboardAction({ snapshot: s, action, signal: new AbortController().signal, input: { taskIds: ["1.1"], model: ":inherit", effort: ":default" } });
  assert.ok(result.text.includes(JSON.stringify({ changes: [{ path: ["tasks", "1.1", "model"], remove: true }, { path: ["tasks", "1.1", "effort"], value: null }] })));
 });
