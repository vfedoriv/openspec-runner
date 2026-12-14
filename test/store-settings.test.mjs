import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { git } from "./helpers/store-planning-fixture.mjs";
import { collectDashboard } from "../dist/dashboard-reader.js";
import { initStore } from "../dist/store-setup.js";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const settings = await import("../dist/store-settings.js").catch(() => ({}));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "store-settings-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-b", "main");
  git(root, "config", "user.name", "Settings Test");
  git(root, "config", "user.email", "settings@example.test");
  git(root, "config", "openspec-runner.repository", "contracts");
  const write = (path, content) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), content); };
  for (const id of ["api", "web"]) mkdirSync(join(root, "components", id, "openspec"), { recursive: true });
  return { root, write };
}
function manifest(featureId = "product", project = "api") {
  const role = { harness: "codex", model: "session" };
  return { version: 2, featureId, storeId: "team", sharedChange: "shared", coordinationBranch: "main",
    components: { [project]: { repository: "api", change: "demo", deliveryBranch: "main", dependencies: [], planning: { repository: "contracts", openspecRoot: `components/${project}/openspec` },
      settings: { implementation: role, tasks: {}, review: role, repair: role, maxFixRounds: 2, setup: [], verifyIntegration: [] } } },
    taskMapping: { "1.1": [{ type: "merged", componentId: project }] }, verification: [], completion: { requireAllMerged: true } };
}

test("fresh Store discovers shared and unreferenced components without writes and becomes editable after separate setup", t => {
  const f = fixture(t), before = readdirSync(f.root);
  assert.equal(typeof settings.discoverStoreSettings, "function");
  const runners = settings.discoverStoreSettings({ storeRoot: f.root }).filter(target => target.kind === "runner");
  assert.equal(runners.length, 3);
  assert.deepEqual(runners.map(target => target.selection.componentId), [undefined, "api", "web"]);
  assert.ok(runners.every(target => !target.editable && /init --store .* --file/.test(target.reason)));
  assert.deepEqual(readdirSync(f.root), before);
  const missing = settings.readStoreSettings(runners[0]);
  assert.equal(missing.explicit, undefined); assert.ok(missing.errors.some(error => /missing/i.test(error)));
  initStore({ storeRoot: f.root, manifest: manifest() });
  const ready = settings.discoverStoreSettings({ storeRoot: f.root }).filter(target => target.kind === "runner");
  assert.equal(ready.find(target => target.selection.componentId === "api").editable, true);
  assert.equal(ready[0].editable, true);
  assert.equal(ready.find(target => target.selection.componentId === "web").editable, false);
  const document = settings.readStoreSettings(ready[0]);
  assert.equal(document.explicit.version, 2); assert.equal(document.effective.maxParallel, 4);
  assert.match(document.sourceDigest, /^[a-f0-9]{64}$/); assert.deepEqual(document.errors, []);
});

test("committed manifests cross-reference a canonical project once and retain unreferenced projects", t => {
  const f = fixture(t);
  for (const feature of ["first", "second"]) f.write(`runner/features/${feature}/manifest.yaml`, JSON.stringify(manifest(feature)));
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Feature references");
  // Uncommitted declarations cannot supply committed cross references.
  f.write("runner/features/third/manifest.yaml", JSON.stringify(manifest("third")));
  assert.equal(typeof settings.discoverStoreSettings, "function");
  const runners = settings.discoverStoreSettings({ storeRoot: f.root }).filter(target => target.kind === "runner");
  assert.equal(runners.length, 3);
  assert.deepEqual(runners.find(target => target.selection.componentId === "api").references.map(reference => reference.featureId), ["first", "second"]);
  assert.deepEqual(runners.find(target => target.selection.componentId === "web").references, []);
});

test("discovery resolves stale side-branch declarations to current coordination references", t => {
  const f = fixture(t);
  f.write("components/old/openspec/runner.yaml", "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\n");
  f.write("runner/features/product/manifest.yaml", JSON.stringify(manifest("product", "old")));
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Old project reference");
  git(f.root, "branch", "stale-planning");
  rmSync(join(f.root, "components/old"), { recursive: true });
  f.write("runner/features/product/manifest.yaml", JSON.stringify(manifest()));
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Replace project reference");
  const targets = settings.discoverStoreSettings({ storeRoot: f.root });
  const runners = targets.filter(target => target.kind === "runner");
  assert.equal(runners.some(target => target.selection.componentId === "old"), false);
  assert.deepEqual(runners.find(target => target.selection.componentId === "api").references, [{ featureId: "product", componentId: "api", change: "demo" }]);
});

test("corrected invalid historical manifests do not block current settings discovery", t => {
  const f = fixture(t);
  f.write("runner/features/product/manifest.yaml", "version: unsupported\n");
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Invalid old declaration");
  f.write("runner/features/product/manifest.yaml", JSON.stringify(manifest()));
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Correct declaration");
  assert.doesNotThrow(() => settings.discoverStoreSettings({ storeRoot: f.root }));
});

test("conflicting current coordination branches fail closed", t => {
  const f = fixture(t);
  f.write("runner/features/product/manifest.yaml", JSON.stringify(manifest()));
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Main declaration");
  git(f.root, "checkout", "-b", "other-authority");
  f.write("runner/features/product/manifest.yaml", JSON.stringify({ ...manifest(), coordinationBranch: "other-authority" }));
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Conflicting declaration");
  git(f.root, "checkout", "main");
  assert.throws(() => settings.discoverStoreSettings({ storeRoot: f.root }), /conflict|ambiguous/i);
});

test("invalid runner configuration is diagnosed without rewriting source or trusting a serialized target", t => {
  const f = fixture(t); f.write("openspec/runner.yaml", "version: 2\nmaxParallel: 0\n");
  assert.equal(typeof settings.discoverStoreSettings, "function");
  const target = settings.discoverStoreSettings({ storeRoot: f.root }).find(target => target.kind === "runner" && !target.selection.componentId);
  assert.equal(target.editable, false);
  const document = settings.readStoreSettings({ ...target, path: join(f.root, "outside.yaml"), editable: true });
  assert.equal(document.target.path, join(f.root, "openspec/runner.yaml"));
  assert.ok(document.errors.length); assert.equal(document.effective, undefined);
  assert.equal(readFileSync(target.path, "utf8"), "version: 2\nmaxParallel: 0\n");
});

test("discovery enables upstream config and configured supplements while retaining later surfaces inspect-only", t => {
  const f = fixture(t);
  f.write("components/api/openspec/runner.yaml", JSON.stringify({ version: 2, defaultAgent: "codex", agents: { codex: { defaultModel: "session", planningRules: "guidance.md" } } }));
  f.write("components/api/guidance.md", "Planning guidance\n");
  assert.equal(typeof settings.discoverStoreSettings, "function");
  const targets = settings.discoverStoreSettings({ storeRoot: f.root, componentId: "api", change: "demo", agent: "codex", featureId: undefined });
  assert.equal(targets.find(target => target.kind === "runner").editable, true);
  assert.equal(targets.find(target => target.kind === "execution").editable, true);
  for (const kind of ["metadata"]) {
    const target = targets.find(target => target.kind === kind);
    assert.ok(target, `${kind} descriptor`); assert.equal(target.editable, false); assert.ok(target.reason);
  }
  assert.equal(targets.find(target => target.kind === "openspec").editable, true);
  const supplement = targets.find(target => target.kind === "planning-rules");
  assert.equal(supplement.editable, true);
  assert.equal(supplement.path, join(f.root, "components/api/guidance.md"));
  assert.equal(settings.readStoreSettings(supplement).explicit, "Planning guidance\n");
});

test("unsafe selectors and case aliases are rejected", t => {
  const f = fixture(t);
  assert.equal(typeof settings.discoverStoreSettings, "function");
  for (const componentId of ["../api", "__proto__", "CON", "API"]) assert.throws(() => settings.discoverStoreSettings({ storeRoot: f.root, componentId }), /unsafe|alias|case/i);
  assert.throws(() => settings.discoverStoreSettings({ storeRoot: f.root, unexpected: true }), /unknown/i);
  f.write("runner/features/first/manifest.yaml", JSON.stringify(manifest("first", "API")));
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Case alias");
  assert.throws(() => settings.discoverStoreSettings({ storeRoot: f.root }), /alias|case/i);
});

test("redirected component paths are rejected", t => {
  const f = fixture(t);
  try { symlinkSync(join(f.root, "components/api"), join(f.root, "components/link"), process.platform === "win32" ? "junction" : "dir"); }
  catch (error) { if (error.code === "EPERM") { t.skip("Directory symlinks unavailable"); return; } throw error; }
  assert.equal(typeof settings.discoverStoreSettings, "function");
  assert.throws(() => settings.discoverStoreSettings({ storeRoot: f.root }), /redirect|symlink/i);
});

test("Store-only snapshots discover settings without upstream tooling, setup hooks or coordination monitoring", t => {
  const f = fixture(t);
  f.write("openspec/runner.yaml", JSON.stringify({ version: 1, setup: [["missing-settings-test-command"]] }));
  const before = git(f.root, "status", "--porcelain");
  const execute = childProcess.execFileSync;
  const mock = t.mock.method(childProcess, "execFileSync", (command, args, options) => {
    assert.match(command, /(?:^|[\\/])git(?:\.exe)?$/i, "snapshot must not invoke OpenSpec, harnesses, or setup hooks");
    return execute(command, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const snapshot = collectDashboard({ cwd: f.root, store: f.root });
  assert.equal(snapshot.settings?.targets.filter(target => target.kind === "runner").length, 3);
  assert.equal(snapshot.settings.stale, false);
  assert.equal(snapshot.settings.targets.find(target => target.kind === "runner" && !target.selection.componentId).editable, true);
  assert.ok(snapshot.sources.settings.collectedAt);
  assert.equal(snapshot.sources.coordination, undefined); assert.equal(snapshot.storeContext, undefined);
  assert.equal(snapshot.errors.some(error => error.source === "coordination"), false);
  assert.equal(git(f.root, "status", "--porcelain"), before);
});

test("runner settings preview/apply preserves source and removes defaults without migration", t => {
  const f = fixture(t);
  const original = "# defaults\r\nversion: 1\r\ndefaultModel: session # retain\r\nmaxParallel: 4\r\ncleanup: automatic\r\n";
  f.write("openspec/runner.yaml", original);
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Defaults");
  const target = settings.discoverStoreSettings({ storeRoot: f.root }).find(x => x.kind === "runner");
  const patch = { changes: [{ path: ["maxParallel"], value: 2 }, { path: ["cleanup"], value: "manual" }] };
  const preview = settings.editStoreSettings(target, patch);
  assert.equal(preview.applied, false); assert.equal(readFileSync(target.path, "utf8"), original);
  assert.equal(settings.editStoreSettings(target, patch, preview.token).applied, true);
  assert.equal(readFileSync(target.path, "utf8"), original.replace("maxParallel: 4", "maxParallel: 2").replace("cleanup: automatic", "cleanup: manual"));
  const removal = { changes: [{ path: ["maxParallel"], remove: true }] };
  const removed = settings.editStoreSettings(target, removal);
  settings.editStoreSettings(target, removal, removed.token);
  assert.equal(settings.readStoreSettings(target).effective.maxParallel, 4);
  assert.equal(settings.readStoreSettings(target).explicit.defaultModel, "session");
  const noop = settings.editStoreSettings(target, removal);
  assert.equal(settings.editStoreSettings(target, removal, noop.token).applied, false);
});

test("runner settings strictly reject invalid patches and stale exact previews", t => {
  const f = fixture(t); f.write("openspec/runner.yaml", "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\nmaxParallel: 4\n");
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Defaults");
  const target = settings.discoverStoreSettings({ storeRoot: f.root }).find(x => x.kind === "runner");
  for (const change of [
    { path: ["maxParallel"], value: 0 }, { path: ["maxParallel"], value: 1.1 },
    { path: ["cleanup"], value: "never" }, { path: ["version"], value: 2 },
    { path: ["unknown"], value: true }, { path: ["__proto__", "polluted"], value: true },
    { path: ["maxParallel"], value: 2, remove: true },
  ]) assert.throws(() => settings.editStoreSettings(target, { changes: [change] }));
  const patch = { changes: [{ path: ["maxParallel"], value: 2 }] };
  const preview = settings.editStoreSettings(target, patch);
  f.write("openspec/runner.yaml", "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\nmaxParallel: 4 # external editor\n");
  assert.throws(() => settings.editStoreSettings(target, patch, preview.token), /stale/i);
  assert.match(readFileSync(target.path, "utf8"), /external editor/);
});

test("runner settings validates adapter options without probing sessions", t => {
  const f = fixture(t);
  f.write("openspec/runner.yaml", "version: 2\ndefaultAgent: copilot\nagents:\n  copilot:\n    defaultModel: gpt-5\n");
  const target = settings.discoverStoreSettings({ storeRoot: f.root }).find(x => x.kind === "runner");
  for (const change of [
    { path: ["agents", "copilot", "defaultModel"], value: "session" },
    { path: ["agents", "copilot", "permissionMode"], value: "dontAsk" },
    { path: ["agents", "copilot", "options", "startupTimeoutMs"], value: 999 },
    { path: ["agents", "copilot", "options", "effort"], value: "high" },
    { path: ["agents", "copilot", "planningRules"], value: "../outside.md" },
  ]) assert.throws(() => settings.editStoreSettings(target, { changes: [change] }));
});

test("runner settings preview explains exact old and new values and restore-default", t => {
  const f = fixture(t); f.write("openspec/runner.yaml", "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\nmaxParallel: 2\n");
  const target = settings.discoverStoreSettings({ storeRoot: f.root }).find(x => x.kind === "runner");
  const result = settings.editStoreSettings(target, { changes: [{ path: ["maxParallel"], remove: true }] });
  assert.match(result.diff, /- maxParallel: 2/);
  assert.match(result.diff, /\+ maxParallel:.*(?:default|inherit).*4/i);
});

test("runner settings preserves existing ineffective Codex policy fields and blocks editing them", t => {
  const f = fixture(t); f.write("openspec/runner.yaml", "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\n    permissionMode: dontAsk # ineffective legacy\n    allowedTools: [Read]\nmaxParallel: 4\n");
  const target = settings.discoverStoreSettings({ storeRoot: f.root }).find(x => x.kind === "runner");
  assert.doesNotThrow(() => settings.editStoreSettings(target, { changes: [{ path: ["maxParallel"], value: 2 }] }));
  assert.throws(() => settings.editStoreSettings(target, { changes: [{ path: ["agents", "codex", "permissionMode"], value: "default" }] }), /read-only|unsupported/i);
});

test("runner settings bind HEAD and block pre-event intents and revoked-but-running scoped workers", t => {
  const f = fixture(t); f.write("openspec/runner.yaml", "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\nmaxParallel: 4\n");
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Defaults");
  const target = settings.discoverStoreSettings({ storeRoot: f.root }).find(x => x.kind === "runner"), patch = { changes: [{ path: ["maxParallel"], value: 2 }] };
  const before = readFileSync(target.path), preview = settings.editStoreSettings(target, patch);
  git(f.root, "commit", "--allow-empty", "-m", "Changed HEAD");
  assert.throws(() => settings.editStoreSettings(target, patch, preview.token), /stale/);
  const current = settings.editStoreSettings(target, patch);
  f.write(".git/openspec-runner/coordination/features/product/archive/intent.json", JSON.stringify({ input: { id: "intent", operationId: "intent" }, expectedHead: git(f.root, "rev-parse", "HEAD") }));
  assert.throws(() => settings.editStoreSettings(target, patch, current.token), /stale|blocked/);
  rmSync(join(f.root, ".git/openspec-runner/coordination"), { recursive: true });
  f.write(".openspec-runner/owner/runtime/demo.json", JSON.stringify({ attempts: [{ phase: "completed", worker: { terminationUncertain: true } }] }));
  const workerPreview = settings.editStoreSettings(target, patch);
  assert.throws(() => settings.editStoreSettings(target, patch, workerPreview.token), /blocked/);
  assert.deepEqual(readFileSync(target.path), before);
});

test("runner patch parser rejects alias duplicate and oversized sources and validates VS Code timeout limits", async () => {
  const { runnerSettingsPatch } = await import("../dist/settings-document.js");
  const patch = { changes: [{ path: ["maxParallel"], value: 2 }] };
  for (const source of ["version: 1\nmaxParallel: 4\nmaxParallel: 3\n", "version: 1\nsetup: &commands []\nverifyIntegration: *commands\n", "version: 1\n#" + "x".repeat(1024 * 1024)])
    assert.throws(() => runnerSettingsPatch(Buffer.from(source), patch));
  const source = Buffer.from("version: 2\ndefaultAgent: copilot-vscode\nagents:\n  copilot-vscode:\n    defaultModel: gpt-5\n");
  for (const change of [
    { path: ["agents", "copilot-vscode", "allowedTools"], value: ["Read"] },
    { path: ["agents", "copilot-vscode", "options", "completionTimeoutMs"], value: 86400001 },
    { path: ["agents", "copilot-vscode", "options", "startupTimeoutMs"], value: 1000.1 },
  ]) assert.throws(() => runnerSettingsPatch(source, { changes: [change] }));
  assert.doesNotThrow(() => runnerSettingsPatch(source, { changes: [{ path: ["agents", "copilot-vscode", "options", "startupTimeoutMs"], value: 1000 }] }));
});

test("runner preview reports every shared reference and permits ordered checks/setup drafts with warnings", t => {
  const f = fixture(t); f.write("openspec/runner.yaml", "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\nmaxParallel: 4\n"); f.write("components/api/openspec/runner.yaml", "version: 1\nmaxParallel: 4\n");
  for (const feature of ["first", "second"]) f.write(`runner/features/${feature}/manifest.yaml`, JSON.stringify(manifest(feature)));
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Shared references");
  const shared = settings.discoverStoreSettings({ storeRoot: f.root }).find(x => x.kind === "runner" && !x.selection.componentId);
  const patch = { changes: [{ path: ["maxParallel"], value: 2 }] };
  assert.deepEqual(settings.editStoreSettings(shared, patch).impacts.map(x => x.featureId), ["first", "second"]);
  const component = settings.discoverStoreSettings({ storeRoot: f.root, componentId: "api" }).find(x => x.kind === "runner");
  const checks = { changes: [{ path: ["setup"], value: [["node", "-e", "console.log('configured but never executed')"]] }] };
  const preview = settings.editStoreSettings(component, checks);
  assert.ok(preview.nextSteps.some(reason => /setup.*disagrees/.test(reason)));
  assert.ok(preview.impacts.every(x => x.blockers.length === 0));
  assert.equal(settings.editStoreSettings(component, checks, preview.token).applied, true);
  f.write("runner/features/first/assignments/invalid.json", "{}"); git(f.root, "add", "."); git(f.root, "commit", "-m", "Malformed authority");
  assert.throws(() => settings.editStoreSettings(shared, patch));
  assert.match(readFileSync(shared.path, "utf8"), /maxParallel: 4/);
});

test("expected malformed runtime evidence blocks while arbitrary context and worktree JSON are ignored", t => {
  const f = fixture(t); f.write("openspec/runner.yaml", "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\nmaxParallel: 4\n");
  const target = settings.discoverStoreSettings({ storeRoot: f.root }).find(x => x.kind === "runner"), patch = { changes: [{ path: ["maxParallel"], value: 2 }] };
  f.write(".openspec-runner/owner/contexts/user.json", "not JSON"); f.write(".openspec-runner/owner/worktrees/user.json", "not JSON");
  f.write(".git/openspec-runner/archive-checkouts/operation/user.json", "not JSON");
  assert.doesNotThrow(() => settings.editStoreSettings(target, patch));
  f.write(".openspec-runner/owner/runtime/demo.json", "{}");
  assert.throws(() => settings.editStoreSettings(target, patch), /malformed expected/i);
});


test("runner settings rejects same-commit branch switches and ignores repository identity metadata", t => {
  const f = fixture(t); f.write("openspec/runner.yaml", "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\nmaxParallel: 4\n");
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Defaults"); git(f.root, "branch", "same-commit");
  const target = settings.discoverStoreSettings({ storeRoot: f.root }).find(x => x.kind === "runner"), patch = { changes: [{ path: ["maxParallel"], value: 2 }] };
  const preview = settings.editStoreSettings(target, patch); git(f.root, "checkout", "same-commit");
  assert.throws(() => settings.editStoreSettings(target, patch, preview.token), /stale/);
  f.write(".git/openspec-runner/repository.json", JSON.stringify({ version: 1, repository: "contracts" }));
  assert.doesNotThrow(() => settings.editStoreSettings(target, patch));
  f.write(".git/openspec-runner/real-change.json", "{}");
  assert.throws(() => settings.editStoreSettings(target, patch), /malformed expected/i);
});

test("repository identity metadata is not decoded as runner change state", t => {
  const f = fixture(t); f.write("openspec/runner.yaml", "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\nmaxParallel: 4\n");
  f.write(".git/openspec-runner/repository.json", JSON.stringify({ version: 1, repository: "contracts" }));
  const target = settings.discoverStoreSettings({ storeRoot: f.root }).find(x => x.kind === "runner"), patch = { changes: [{ path: ["maxParallel"], value: 2 }] };
  assert.doesNotThrow(() => settings.editStoreSettings(target, patch));
  f.write(".git/openspec-runner/real-change.json", "{}");
  assert.throws(() => settings.editStoreSettings(target, patch), /malformed expected/i);
});


test("execution settings discover ordinary changes and route canonical shared/component drafts", t => {
  const f = fixture(t);
  for (const prefix of ["", "components/api/"]) {
    f.write(`${prefix}openspec/runner.yaml`, "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\n");
    f.write(`${prefix}openspec/changes/demo/tasks.md`, "- [ ] 1.1 First\n- [ ] 1.2 Second\n");
    f.write(`${prefix}openspec/changes/archive/old/tasks.md`, "- [ ] 1.1 Archived\n");
  }
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Plans");
  const targets = settings.discoverStoreSettings({ storeRoot: f.root }).filter(target => target.kind === "execution");
  assert.deepEqual(targets.map(target => target.selection.change), ["demo", "demo"]);
  for (const target of targets) {
    const doc = settings.readStoreSettings(target);
    assert.deepEqual(doc.errors, []); assert.deepEqual(Object.keys(doc.explicit.tasks), ["1.1", "1.2"]);
    const patch = { changes: [{ path: ["tasks", "1.2", "dependsOn"], value: ["1.1"] }, { path: ["tasks", "1.2", "parallel"], value: false }] };
    const preview = settings.editStoreSettings(target, patch);
    assert.throws(() => readFileSync(target.path), { code: "ENOENT" });
    const cli = JSON.parse(childProcess.execFileSync(process.execPath, [join(process.cwd(), "bin/openspec-runner.js"), "store-settings", "--store", f.root, ...(target.selection.componentId ? ["--component", target.selection.componentId] : []), "--kind", "execution", "--change", "demo", "--file", "-", "--dry-run", "--json"], { cwd: f.root, input: JSON.stringify(patch), encoding: "utf8" }));
    assert.equal(cli.token, preview.token);
    assert.equal(settings.editStoreSettings(target, patch, preview.token).applied, true);
    assert.match(readFileSync(target.path, "utf8"), /dependsOn:/);
    assert.match(readFileSync(target.path, "utf8"), /parallel: false/);
  }
  assert.throws(() => settings.editStoreSettings(targets[0], { changes: [{ path: ["tasks.1.2.parallel"], value: true }] }), /path/);
});


test("canonical Store execution requires explicit selection even when called directly from its cwd", async t => {
  const f = fixture(t), { editExecutionSettings } = await import("../dist/execution-settings.js");
  f.write("openspec/runner.yaml", "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\n");
  f.write("openspec/changes/demo/tasks.md", "- [ ] 1.1 First\n");
  f.write("openspec/changes/demo/execution.yaml", 'version: 2\ntasks:\n  "1.1": {}\n');
  f.write(".openspec-store/store.yaml", "id: team\n");
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Store");
  const patch = { changes: [{ path: ["tasks", "1.1", "model"], value: "changed" }] };
  assert.throws(() => editExecutionSettings("demo", patch, undefined, f.root), /explicit.*--store/i);
  rmSync(join(f.root, ".openspec-store/store.yaml"));
  f.write("runner/features/product/manifest.yaml", JSON.stringify(manifest()));
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Manifest");
  assert.throws(() => editExecutionSettings("demo", patch, undefined, f.root), /explicit.*--store/i);
  f.write(".openspec-runner/owner/runtime/demo.json", JSON.stringify({ attempts: [{ phase: "running" }] }));
  const before = readFileSync(join(f.root, "openspec/changes/demo/execution.yaml"));
  assert.throws(() => editExecutionSettings("demo", patch, undefined, f.root), /explicit.*--store/i);
  assert.throws(() => editExecutionSettings("demo", patch, undefined, f.root, f.root), /coordinator|quiescent/i);
  assert.throws(() => childProcess.execFileSync(process.execPath, [join(process.cwd(), "bin/openspec-runner.js"), "execution-settings", "demo", "--file", "-", "--dry-run", "--json"], { cwd: f.root, input: JSON.stringify(patch), encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }), error => /explicit.*--store/i.test(error.stderr));
  assert.deepEqual(readFileSync(join(f.root, "openspec/changes/demo/execution.yaml")), before);
  rmSync(join(f.root, ".openspec-runner"), { recursive: true });
  if (process.platform === "win32") {
    const preview = editExecutionSettings("demo", patch, undefined, f.root.toUpperCase(), f.root.toUpperCase());
    assert.equal(preview.changes.length, 1);
  }
});
