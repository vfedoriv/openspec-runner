import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "./helpers/store-planning-fixture.mjs";
import { executable } from "./helpers/feature-fixture.mjs";
import { runDashboardAction } from "../dist/dashboard-action-runner.js";
import { Feature } from "../dist/feature.js";
import { collectDashboard } from "../dist/dashboard-reader.js";
import { actionsFor, previewCommand } from "../dist/dashboard-actions.js";
import { storeFeatureFixture } from "./helpers/store-feature-fixture.mjs";

if (process.platform === "win32" && !process.env.OPENSPEC_TEST_STANDARD_CHILD) {
  test("Store dashboard in a standard Windows session", () => {
    let output;
    try { output = execFileSync("pwsh.exe", ["-NoProfile", "-NonInteractive", "-File", fileURLToPath(new URL("./helpers/standard-windows-child.ps1", import.meta.url))], {
      input: JSON.stringify({ node: process.execPath, args: ["--test", fileURLToPath(import.meta.url)] }), encoding: "utf8", windowsHide: true, timeout: 120000,
    }); } catch (error) { throw new Error(error.stdout || error.stderr || error.message); }
    assert.match(output, /dashboard reads pinned Store/);
  });
} else {
  test("dashboard reads pinned Store tasks and emits scoped execution actions", async t => {
    const f = await storeFeatureFixture(t); await f.component.import({ ...f.selection, token: f.preview.token });
    const snapshot = collectDashboard({ cwd: f.code, change: "demo", execution: f.execution });
    assert.equal(snapshot.setup.configuration, "ready"); assert.equal(snapshot.tasks.length, 1);
    assert.equal(snapshot.features[0].executionScope.component, "api");
    assert.ok(snapshot.features[0].nextAction.launch.includes("--store"));
    const launch = actionsFor(snapshot, snapshot.tasks[0].id).find(action => action.id.endsWith(":launch-command"));
    assert.ok(launch?.argv.includes("--store"));
    const preview = actionsFor(snapshot, snapshot.tasks[0].id).find(action => action.id.endsWith(":launch-preview"));
    assert.ok(previewCommand(snapshot, preview, { taskIds: ["1.1"] }).includes("--store"));
    const action = actionsFor(snapshot, snapshot.tasks[0].id).find(action => action.id.endsWith(":launch-run"));
    const prepared = await runDashboardAction({ snapshot, action, input: { taskIds: ["1.1"] }, signal: new AbortController().signal });
    assert.ok(prepared.confirmation); assert.match(prepared.text, /--store/);
    const cli = fileURLToPath(new URL("../bin/openspec-runner.js", import.meta.url));
    const status = JSON.parse(execFileSync(process.execPath, [cli, "component", "status", "product", "--store", f.storeRoot, "--repository", "api", "--component", "api", "--change", "demo", "--json"], { cwd: f.code, encoding: "utf8" }));
    assert.equal(status.imported, true);
    const map = join(f.dir, "map.json"); writeFileSync(map, JSON.stringify({ contracts: f.storeRoot, api: f.code }));
    const mapped = collectDashboard({ cwd: f.code, store: f.storeRoot, map });
    assert.equal(mapped.tasks.length, 1); assert.equal(mapped.setup.configuration, "ready");
    const feature = new Feature(f.code, undefined, f.execution);
    const approvedTasks = readFileSync(join(f.storeRoot, "components/api/openspec/changes/demo/tasks.md"), "utf8");
    f.write("components/api/openspec/changes/demo/tasks.md", approvedTasks.replace("[ ]", "[x]"));
    f.write("components/other/notes.md", "Unrelated component progress\n");
    git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Record progress without revoking authority");
    assert.doesNotThrow(() => feature.runner.preview("demo", ["1.1"]));
    git(f.storeRoot, "revert", "--no-edit", "HEAD");
    f.write("openspec/changes/shared/tasks.md", "- [ ] 1.1 Changed shared requirement\n");
    git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Change approved shared contract");
    assert.throws(() => feature.runner.preview("demo", ["1.1"]), /contract.*drift|stale/i);
    git(f.storeRoot, "revert", "--no-edit", "HEAD");
    f.write("components/api/openspec/changes/demo/tasks.md", "- [ ] 1.1 Changed requirement\n");
    git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Change selected component plan");
    const drifted = collectDashboard({ cwd: f.code, change: "demo", execution: f.execution });
    assert.ok(drifted.tasks[0].reasons.some(reason => /Store planning drift/i.test(reason)));
    assert.throws(() => feature.runner.preview("demo", ["1.1"]), /planning.*drift|stale/i);
    executable(join(f.bin, "openspec"), "console.log('test-openspec');");
    let diagnostic;
    try { diagnostic = execFileSync(process.execPath, [cli, "doctor", "--store", f.storeRoot, "--feature", "product", "--component", "api", "--assignment", "assignment", "--change", "demo", "--json"], { cwd: f.code, encoding: "utf8" }); }
    catch (error) { diagnostic = error.stdout; }
    assert.equal(JSON.parse(diagnostic).checks.find(check => check.id === "assignment")?.status, "blocked");
  });
}

test("Store-only settings action reads previews and applies through CLI without initializing code", async t => {
  const { mkdtempSync, mkdirSync, rmSync, existsSync } = await import("node:fs"); const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "dashboard-settings-store-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = join(dir, "store"), code = join(dir, "code"); mkdirSync(store); mkdirSync(code);
  for (const root of [store, code]) { git(root, "init", "-b", "main"); git(root, "config", "user.name", "Test"); git(root, "config", "user.email", "test@example.test"); }
  mkdirSync(join(store, "openspec")); writeFileSync(join(store, "openspec/runner.yaml"), "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\nmaxParallel: 4\n"); git(store, "add", "."); git(store, "commit", "-m", "Defaults");
  writeFileSync(join(code, "README"), "Code"); git(code, "add", "."); git(code, "commit", "-m", "Code");
  const snapshot = collectDashboard({ cwd: code, store }); assert.equal(snapshot.tasks.length, 0);
  const action = actionsFor(snapshot, "project").find(item => item.id === "project:store-settings"); assert.equal(action.available, true);
  const target = snapshot.settings.targets.find(item => item.kind === "runner");
  const run = (operation, patch, confirmation) => runDashboardAction({ snapshot, action: { ...action, argv: ["init"] }, input: { settings: { targetId: target.id, operation, patch } }, confirmation, signal: new AbortController().signal });
  const read = await run("read"); assert.equal(read.settingsDocument.effective.maxParallel, 4);
  const patch = { changes: [{ path: ["setup"], value: [["node", "literal space", "$(echo unsafe); &"]] }] };
  const preview = await run("preview", patch); assert.deepEqual(preview.settingsPreview.changes, patch.changes); assert.equal(preview.command[0], "store-settings");
  const applied = await run("apply", patch, preview.settingsPreview.token); assert.equal(applied.settingsPreview.applied, true);
  assert.deepEqual((await run("read")).settingsDocument.explicit.setup, patch.changes[0].value);
  assert.equal(existsSync(join(code, "openspec")), false); assert.equal(existsSync(join(store, "runner/features")), false);
});
