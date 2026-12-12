import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, readdirSync, mkdirSync, lstatSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { execFileSync, spawnSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { storeFeatureFixture } from "./helpers/store-feature-fixture.mjs";
import { git } from "./helpers/store-planning-fixture.mjs";
import { storePlanningFixture } from "./helpers/store-planning-fixture.mjs";
import { executable } from "./helpers/feature-fixture.mjs";
import { Component } from "../dist/component.js";
import { Feature } from "../dist/feature.js";
import { featurePath, readFeature } from "../dist/feature-state.js";
import { componentBindingPath, readComponentBinding } from "../dist/component-state.js";
import { discoverStoreSettings, editStoreSettings, editUpstreamStoreSettings, readStoreSettings, checkStoreSettingsConnection } from "../dist/store-settings.js";
import { editCoordinationSettings } from "../dist/coordination-settings.js";
import { resolveBoundExecutionContext } from "../dist/execution-context.js";
const cliPath = fileURLToPath(new URL("../bin/openspec-runner.js", import.meta.url));
const moduleUrl = name => new URL(`../dist/${name}.js`, import.meta.url).href;
const patch = (path, value) => ({ changes: [{ path, value }] });
function tree(root) {
  const result = {};
  if (!existsSync(root)) return result;
  const walk = path => { for (const item of readdirSync(path)) { const full = join(path, item); if (lstatSync(full).isDirectory()) walk(full); else result[relative(root, full)] = readFileSync(full).toString("base64"); } };
  walk(root); return result;
}
function fakeOpenSpec(f) {
  executable(join(f.bin, "openspec"), `const a=process.argv.slice(2),cwd=process.cwd(),fs=require('node:fs'),config=process.env.ACCEPTANCE_CONFIG;
if(a[0]==='--version')console.log('2.1.1');else if(a.includes('--help')){if(a[0]==='config'&&a[1]==='path')console.log('Usage: openspec config path [options]');else if(a[0]==='config'&&a[1]==='unset')console.log('Usage: openspec config unset [options] <key>');else console.log('--json --string')}else if(a[0]==='config'){if(!config)throw Error('private configuration required');if(a[1]==='path')console.log(config);else if(a[1]==='list')console.log(fs.readFileSync(config,'utf8'));else{const value=JSON.parse(fs.readFileSync(config));if(a[1]==='unset')delete value.defaultStore;else if(a[1]==='set')value.defaultStore=a[3];else throw Error('unexpected config operation');fs.writeFileSync(config,JSON.stringify(value));console.log('updated')}}else if(a[0]==='store'){if(!config)throw Error('private configuration required');console.log(JSON.stringify({stores:a[1]==='list'?[{id:'team',root:process.env.ACCEPTANCE_STORE}]:[],status:[]}))}else if(a[0]==='schemas')console.log(JSON.stringify({schemas:['spec-driven'],root:{path:cwd}}));else if(a[0]==='context')console.log(JSON.stringify({root:{path:cwd},status:[],members:[]}));else if(a[0]==='status')console.log(JSON.stringify({root:{source:'nearest',path:cwd},planningHome:{root:cwd},changeRoot:'openspec/changes/'+a[a.indexOf('--change')+1],artifactPaths:{}}));else if(a[0]==='doctor')console.log('{"references":[]}');else if(a[0]==='instructions')console.log('{"state":"ready"}');else if(a[0]==='validate')console.log('{"items":[]}');else throw Error('Unexpected fake OpenSpec '+a);`);
}
function cli(f, id = "assignment") {
  return spawnSync(process.execPath, [cliPath, "launch", "demo", "--tasks", "1.1", "--store", f.storeRoot, "--feature", "product", "--component", "api", ...(id ? ["--assignment", id] : []), "--dry-run", "--json"], { cwd: f.code, encoding: "utf8", windowsHide: true, timeout: 30000 });
}
function noWorkers(f, execution = f.execution) {
  const feature = new Feature(f.code, undefined, execution);
  assert.equal(feature.runner.read("demo")?.attempts.length ?? 0, 0);
  const binding = readComponentBinding({ stateDir: execution.runtimeDir, change: "demo" });
  const retired = binding?.phase === "retiring" || binding?.phase === "retired";
  const statePath = featurePath(execution.runtimeDir, "demo");
  const state = retired ? existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : undefined : readFeature(execution.runtimeDir, "demo");
  assert.equal(state?.jobs.length ?? 0, 0);
  assert.equal(existsSync(join(f.code, "openspec")), false);
  assert.equal(existsSync(join(f.code, ".openspec-runner")), false);
  for (const line of git(f.code, "worktree", "list", "--porcelain").split("\n")) if (line.startsWith("worktree ")) {
    const path = line.slice(9); assert.equal(existsSync(join(path, "openspec")), false); assert.equal(existsSync(join(path, ".openspec-runner")), false);
  }
}
function rejectedCli(f, id, pattern) {
  const head = f.head(), result = cli(f, id);
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stdout + result.stderr, pattern);
  assert.equal(f.head(), head); noWorkers(f);
}
if (process.platform === "win32" && !process.env.OPENSPEC_TEST_STANDARD_CHILD) {
  test("Store settings acceptance in a standard Windows child", t => {
    let output;
    try { output = execFileSync("pwsh.exe", ["-NoProfile", "-NonInteractive", "-File", fileURLToPath(new URL("./helpers/standard-windows-child.ps1", import.meta.url))], { input: JSON.stringify({ node: process.execPath, args: ["--test", fileURLToPath(import.meta.url)] }), encoding: "utf8", windowsHide: true, timeout: 660000 }); }
    catch (error) { throw new Error((error.stdout ?? "") + (error.stderr ?? "") + error.message); }
    assert.match(output, /real imported assignment requires public renewal retirement and replacement import/);
    assert.match(output, /actual import reservation rejects planning drift after real settings guard contention/);
    assert.match(output, /actual launch reservation rejects planning drift after real settings guard contention/);
    assert.match(output, /phased disposable Store settings preserve cancel bytes and isolate every save/);
    t.diagnostic(output);
  });
} else {
  test("phased disposable Store settings preserve cancel bytes and isolate every save", async t => {
    const f = storePlanningFixture(t), bin = join(f.dir, "bin"); mkdirSync(bin); f.bin = bin;
    const { delimiter } = await import("node:path"), previousPath = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${previousPath}`; t.after(() => { process.env.PATH = previousPath; }); fakeOpenSpec(f);
    for (const component of ["api", "web"]) rmSync(join(f.storeRoot, `components/${component}/openspec/runner.yaml`));
    const fresh = tree(join(f.storeRoot, "components"));
    let targets = discoverStoreSettings({ storeRoot: f.storeRoot }).filter(item => item.kind === "runner");
    assert.equal(targets.length, 3); assert.ok(targets.every(item => !item.editable)); assert.deepEqual(tree(join(f.storeRoot, "components")), fresh);
    const role = { harness: "codex", model: "test-model", effort: "low" };
    const manifest = { version: 2, featureId: "product", storeId: "team", sharedChange: "shared", coordinationBranch: "main", components: { api: { repository: "api", change: "demo", deliveryBranch: "main", dependencies: [], planning: { repository: "contracts", openspecRoot: "components/api/openspec" }, settings: { implementation: role, review: role, repair: role, tasks: {}, maxFixRounds: 2, setup: [], verifyIntegration: [] } } }, taskMapping: { "1.1": [{ type: "merged", componentId: "api" }] }, verification: [], completion: { requireAllMerged: true } };
    const input = join(f.dir, "manifest.json"); writeFileSync(input, JSON.stringify(manifest));
    const init = spawnSync(process.execPath, [cliPath, "init", "--store", f.storeRoot, "--file", input, "--json"], { cwd: f.code, encoding: "utf8", windowsHide: true }); assert.equal(init.status, 0, init.stdout + init.stderr); assert.equal(JSON.parse(init.stdout).projects.length, 2);
    f.write("openspec/changes/shared/tasks.md", "- [ ] 1.1 Shared delivery\n"); f.write("openspec/config.yaml", "schema: spec-driven\n");
    f.write("components/api/openspec/changes/demo/tasks.md", "- [ ] 1.1 First\n- [ ] 1.2 Second\n");
    f.write("components/api/openspec/changes/demo/execution.yaml", 'version: 2\ntasks:\n  "1.1": {}\n  "1.2": {}\n');
    f.write("runner/features/product/manifest.yaml", JSON.stringify(manifest)); f.write("runner/features/reuse/manifest.yaml", JSON.stringify({ ...manifest, featureId: "reuse" }));
    git(f.code, "config", "openspec-runner.repository", "api");
    git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Initialize disposable planning projects");
    const target = kind => discoverStoreSettings({ storeRoot: f.storeRoot, componentId: "api", featureId: "product", change: "demo" }).find(item => item.kind === kind);
    const commit = path => { git(f.storeRoot, "add", path); git(f.storeRoot, "commit", "-m", "Review selected planning file"); };
    async function saveOne(target, p, edit = editStoreSettings) {
      const before = tree(join(f.storeRoot, "components")), shared = tree(join(f.storeRoot, "openspec")), history = tree(join(f.storeRoot, "runner/features")), head = git(f.storeRoot, "rev-parse", "HEAD");
      const preview = await edit(target, p); assert.equal(preview.applied, false); assert.deepEqual(tree(join(f.storeRoot, "components")), before); assert.deepEqual(tree(join(f.storeRoot, "runner/features")), history); assert.equal(git(f.storeRoot, "rev-parse", "HEAD"), head);
      const applied = await edit(target, p, preview.token); assert.equal(applied.applied, true); assert.equal(git(f.storeRoot, "rev-parse", "HEAD"), head); assert.deepEqual(tree(join(f.storeRoot, "runner/features")), history);
      const after = tree(join(f.storeRoot, "components")); assert.deepEqual(Object.keys(after).filter(path => before[path] !== after[path]), [relative(join(f.storeRoot, "components"), target.path)]); assert.deepEqual(tree(join(f.storeRoot, "openspec")), shared); commit(target.path); return preview;
    }
    const runnerPreview = await saveOne(target("runner"), patch(["maxParallel"], 2)); assert.deepEqual(runnerPreview.impacts.map(item => item.featureId).sort(), ["product", "reuse"]);
    const runnerTarget = target("runner"), original = readFileSync(runnerTarget.path), stalePatch = patch(["maxParallel"], 3), stale = editStoreSettings(runnerTarget, stalePatch);
    writeFileSync(runnerTarget.path, Buffer.concat([original, Buffer.from("\n# external editor\n")])); const edited = readFileSync(runnerTarget.path);
    assert.throws(() => editStoreSettings(runnerTarget, stalePatch, stale.token), /stale/i); assert.deepEqual(readFileSync(runnerTarget.path), edited); writeFileSync(runnerTarget.path, original);
    await saveOne(target("openspec"), patch(["context"], "Line one\nLine two\n"), editUpstreamStoreSettings);
    await saveOne(target("execution"), patch(["tasks", "1.2", "dependsOn"], ["1.1"]));
    assert.deepEqual(readStoreSettings(target("execution")).explicit.tasks["1.2"].dependsOn, ["1.1"]);
    const mapPath = join(f.dir, "machine.json"); writeFileSync(mapPath, JSON.stringify({ contracts: f.storeRoot, api: f.code }));
    const cp = patch(["components", "api", "settings", "maxFixRounds"], 3), selection = { storeRoot: f.storeRoot, featureId: "product", mapPath }, beforeManifest = readFileSync(join(f.storeRoot, "runner/features/product/manifest.yaml")), head = git(f.storeRoot, "rev-parse", "HEAD");
    assert.equal(editCoordinationSettings(selection, cp).applied, false); assert.deepEqual(readFileSync(join(f.storeRoot, "runner/features/product/manifest.yaml")), beforeManifest); assert.equal(git(f.storeRoot, "rev-parse", "HEAD"), head);
    const map = discoverStoreSettings(selection).find(item => item.kind === "machine-map"); assert.deepEqual(checkStoreSettingsConnection(map, f.code).connection, { store: f.storeRoot, map: mapPath });
    const read = spawnSync(process.execPath, [cliPath, "store-settings", "--store", f.storeRoot, "--kind", "runner", "--component", "api", "--json"], { cwd: f.code, encoding: "utf8", windowsHide: true }); assert.equal(read.status, 0, read.stdout + read.stderr); assert.equal(JSON.parse(read.stdout).explicit.maxParallel, 2);
    const privateConfig = join(f.dir, "private-config/openspec/config.json"), registry = join(f.dir, "private-data/openspec/stores/registry.yaml");
    mkdirSync(join(f.dir, "private-config/openspec"), { recursive: true }); mkdirSync(join(f.dir, "private-data/openspec/stores"), { recursive: true });
    writeFileSync(privateConfig, JSON.stringify({ defaultStore: "team", opaque: { preserved: true } })); writeFileSync(registry, "private registry bytes\n");
    const connection = spawnSync(process.execPath, ["--input-type=module", "-e", `import assert from 'node:assert/strict';import {readStoreConnections,editStoreConnections} from ${JSON.stringify(moduleUrl("store-connections"))};const before=readStoreConnections();assert.equal(before.config.defaultStore,'team');for(const id of [null,'team']){const op={kind:'default-store',id},p=editStoreConnections(op);assert.equal(p.applied,false);const result=editStoreConnections(op,p.token);assert.equal(result.applied,true);assert.equal(result.after.config.defaultStore,id??undefined);assert.deepEqual(result.after.config.opaque,{preserved:true})}console.log('isolated default cleared and selected');`], { cwd: f.dir, env: { ...process.env, ACCEPTANCE_CONFIG: privateConfig, ACCEPTANCE_STORE: f.storeRoot, XDG_CONFIG_HOME: join(f.dir, "private-config"), XDG_DATA_HOME: join(f.dir, "private-data") }, encoding: "utf8", windowsHide: true, timeout: 60000 });
    assert.equal(connection.status, 0, connection.stdout + connection.stderr); assert.match(connection.stdout, /isolated default cleared and selected/); assert.equal(readFileSync(registry, "utf8"), "private registry bytes\n"); assert.equal(git(f.storeRoot, "rev-parse", "HEAD"), head);
    assert.equal(existsSync(join(f.code, "openspec")), false); assert.equal(existsSync(join(f.code, ".openspec-runner")), false); assert.equal(git(f.code, "status", "--porcelain"), "");
  });

  test("real imported assignment requires public renewal retirement and replacement import", async t => {
    const f = await storeFeatureFixture(t); fakeOpenSpec(f);
    const codeHead = git(f.code, "rev-parse", "HEAD");
    const imported = await f.component.import({ ...f.selection, token: f.preview.token });
    assert.equal(imported.phase, "ready");
    const importHead = f.head(), initial = cli(f); assert.equal(initial.status, 0, initial.stdout + initial.stderr); assert.equal(f.head(), importHead);
    const initialPreview = JSON.parse(initial.stdout); assert.deepEqual(initialPreview.tasks.map(task => task.task), ["1.1"]);
    const binding = readComponentBinding({ stateDir: f.execution.runtimeDir, change: "demo" });
    const pin = binding.assignment.planningSource.fingerprint;
    const contexts = binding.contextPaths.map(path => [path, tree(path)]);
    f.trackBinding(f.execution, binding);
    const recordsRoot = join(f.storeRoot, "runner/features/product");
    const records = Object.fromEntries(["approvals", "assignments"].map(kind => [kind, tree(join(recordsRoot, kind))]));
    noWorkers(f);
    const activeTarget = discoverStoreSettings({ storeRoot: f.storeRoot, componentId: "api" }).find(item => item.kind === "runner"), activePatch = patch(["maxParallel"], 2), activeBytes = readFileSync(activeTarget.path);
    const blocked = editStoreSettings(activeTarget, activePatch); assert.throws(() => editStoreSettings(activeTarget, activePatch, blocked.token), /blocked.*active assignment/i); assert.deepEqual(readFileSync(activeTarget.path), activeBytes);
    f.coordinator.revoke({ id: "revoke-old", operationId: "revoke-old", expectedHead: f.head(), assignmentId: "assignment", reason: "Revise configuration" });
    rejectedCli(f, "assignment", /revoked|authority|stale/i);
    const target = discoverStoreSettings({ storeRoot: f.storeRoot, componentId: "api" }).find(item => item.kind === "runner");
    const p = patch(["maxParallel"], 2), before = tree(join(f.storeRoot, "components")), head = f.head();
    const preview = editStoreSettings(target, p); assert.deepEqual(tree(join(f.storeRoot, "components")), before); assert.equal(f.head(), head);
    assert.equal(editStoreSettings(target, p, preview.token).applied, true);
    const after = tree(join(f.storeRoot, "components")); assert.deepEqual(Object.keys(after).filter(path => after[path] !== before[path]), [relative(join(f.storeRoot, "components"), target.path)]);
    assert.equal(f.head(), head); assert.deepEqual(tree(join(recordsRoot, "approvals")), records.approvals); assert.deepEqual(tree(join(recordsRoot, "assignments")), records.assignments);
    git(f.storeRoot, "add", target.path); git(f.storeRoot, "commit", "-m", "Revise runner defaults");
    const mapPath = join(f.dir, "map.json"); writeFileSync(mapPath, JSON.stringify({ contracts: f.storeRoot, api: f.code }));
    const selection = { storeRoot: f.storeRoot, featureId: "product", mapPath }, cp = patch(["components", "api", "settings", "maxFixRounds"], 3);
    const manifestPath = join(recordsRoot, "manifest.yaml"), manifestBefore = readFileSync(manifestPath), manifestHead = f.head();
    const manifestPreview = editCoordinationSettings(selection, cp); assert.deepEqual(readFileSync(manifestPath), manifestBefore);
    assert.equal(editCoordinationSettings(selection, cp, manifestPreview.token).applied, true); assert.equal(f.head(), manifestHead);
    assert.equal(git(f.storeRoot, "diff", "--name-only"), "runner/features/product/manifest.yaml"); assert.deepEqual(tree(join(recordsRoot, "approvals")), records.approvals); assert.deepEqual(tree(join(recordsRoot, "assignments")), records.assignments);
    git(f.storeRoot, "add", manifestPath); git(f.storeRoot, "commit", "-m", "Revise approved feature settings");
    (await f.coordinator.approve({ contract: f.contract, id: "approval-new", operationId: "approve-new", expectedHead: f.head(), token: f.coordinator.approvalPreview({ contract: f.contract }).token, approvedBy: "user" }));
    for (const id of ["assignment", undefined]) rejectedCli(f, id, /revoked|authority|stale|assignment/i);
    const request = { contract: f.contract, componentId: "api", owner: "owner" };
    f.coordinator.assign({ ...request, id: "assignment-new", operationId: "assign-new", expectedHead: f.head(), token: f.coordinator.assignmentPreview(request).token });
    for (const id of ["assignment", undefined, "assignment-new"]) rejectedCli(f, id, /revoked|authority|stale|assignment|binding/i);
    const nextSelection = { ...f.selection, assignmentId: "assignment-new" };
    // Public import inspects before token confirmation: even inspection of the new
    // assignment is blocked while the old runtime remains reserved.
    await assert.rejects(f.component.import({ ...nextSelection, token: f.preview.token }), /retir|replace|binding|different assignment/i);
    assert.equal(readComponentBinding({ stateDir: f.execution.runtimeDir, change: "demo" }).assignment.planningSource.fingerprint, pin);
    const local = new Component({ root: f.code, repository: "api", execution: f.execution });
    const retirement = { change: "demo", assignmentId: "assignment", owner: "owner", reason: "Replace revoked assignment" };
    assert.equal(local.retire({ ...retirement, token: local.retirementPreview(retirement).token }).phase, "retired");
    rejectedCli(f, "assignment", /retired|assignment|binding|import/i);
    const nextExecution = f.component.assignmentContext(nextSelection).execution; f.trackExecution(nextExecution);
    const fresh = await f.component.inspect(nextSelection);
    const replacement = await f.component.import({ ...nextSelection, token: fresh.token }); assert.equal(replacement.phase, "ready");
    const nextBinding = readComponentBinding({ stateDir: nextExecution.runtimeDir, change: "demo" });
    assert.equal(nextBinding.assignmentId, "assignment-new"); assert.notEqual(nextBinding.assignment.planningSource.fingerprint, pin); assert.equal(nextBinding.assignment.settings.maxFixRounds, 3);
    const bound = resolveBoundExecutionContext({ implementationRoot: f.code, storeRoot: f.storeRoot, featureId: "product", componentId: "api", change: "demo", assignmentId: "assignment-new" }); assert.equal(bound.runtimeDir, nextExecution.runtimeDir);
    const replacementHead = f.head(), current = cli(f, "assignment-new"); assert.equal(current.status, 0, current.stdout + current.stderr); assert.equal(f.head(), replacementHead);
    const tasks = JSON.parse(current.stdout).tasks; assert.deepEqual(tasks.map(task => task.task), ["1.1"]); assert.equal(tasks[0].settings.model, "test-model"); assert.equal(tasks[0].settings.effort, "low");
    rejectedCli(f, "assignment", /assignment|binding/i);
    for (const [path, bytes] of contexts) assert.deepEqual(tree(path), bytes);
    for (const kind of ["approvals", "assignments"]) { const now = tree(join(recordsRoot, kind)); for (const [path, bytes] of Object.entries(records[kind])) assert.equal(now[path], bytes); assert.equal(Object.keys(now).length, Object.keys(records[kind]).length + 1); }
    assert.equal(git(f.code, "rev-parse", "HEAD"), codeHead); assert.equal(git(f.code, "status", "--porcelain"), ""); noWorkers(f, nextExecution);
  });

  for (const action of ["import", "launch"]) test(`actual ${action} reservation rejects planning drift after real settings guard contention`, async t => {
    const f = await storeFeatureFixture(t);
    if (action === "launch") await f.component.import({ ...f.selection, token: f.preview.token });
    noWorkers(f);
    const bindingPath = componentBindingPath({ stateDir: f.execution.runtimeDir, change: "demo" });
    const originalBinding = existsSync(bindingPath) ? readFileSync(bindingPath) : null;
    const head = f.head(), codeHead = git(f.code, "rev-parse", "HEAD"), worktrees = git(f.code, "worktree", "list", "--porcelain");
    const paths = Object.fromEntries(["held", "release", "prepared", "contended", "critical", "result"].map(name => [name, join(f.dir, `${action}-${name}`)]));
    const children = [];
    function child(source) { const p = spawn(process.execPath, ["--input-type=module", "-e", source], { cwd: f.code, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }); let output = "", exited = false; p.stdout.on("data", b => output += b); p.stderr.on("data", b => output += b); const done = new Promise(resolve => p.on("exit", status => { exited = true; resolve({ status, output }); })); const value = { p, done, exited: () => exited, output: () => output }; children.push(value); return value; }
    const wait = async (path, process) => { const until = Date.now() + 20000; while (!existsSync(path)) { if (process.exited()) throw Error(process.output()); if (Date.now() > until) throw Error(`Timed out: ${path}`); await new Promise(resolve => setTimeout(resolve, 5)); } };
    const holder = child(`import fs from 'node:fs';import {withStoreSettingsMutation} from ${JSON.stringify(moduleUrl("store-settings-mutation"))};withStoreSettingsMutation(${JSON.stringify(f.storeRoot)},()=>{fs.writeFileSync(${JSON.stringify(paths.held)},'held');const end=Date.now()+30000;while(!fs.existsSync(${JSON.stringify(paths.release)})){if(Date.now()>end)throw Error('holder deadline');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5)}});`);
    try {
      await wait(paths.held, holder);
      const source = `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';import {Component} from ${JSON.stringify(moduleUrl("component"))};import {Runner} from ${JSON.stringify(moduleUrl("runner"))};import {resolveBoundExecutionContext} from ${JSON.stringify(moduleUrl("execution-context"))};
const saved=fs.writeFileSync;const lock=${JSON.stringify(join(f.storeRoot, ".git/openspec-runner/store-settings-mutation/lock.json"))};fs.writeFileSync=function(path,...args){try{return saved.call(this,path,...args)}catch(error){if(String(path)===lock&&args[1]?.flag==='wx'&&error.code==='EEXIST')saved(${JSON.stringify(paths.contended)},'OS EEXIST');throw error}};syncBuiltinESMExports();
const execute=({cwd,args})=>{if(args[0]==='status')return JSON.stringify({root:{source:'nearest',path:cwd},planningHome:{root:cwd},changeRoot:'openspec/changes/demo',artifactPaths:{}});if(args[0]==='doctor')return '{"references":[]}';if(args[0]==='instructions')return '{"state":"ready"}';if(args[0]==='validate')return '{"items":[]}';throw Error('unexpected '+args)};
try{${action === "import" ? `const c=new Component({root:${JSON.stringify(f.code)},repository:'api',execute});const inspect=c.inspect.bind(c);c.inspect=async(...args)=>{const result=await inspect(...args);saved(${JSON.stringify(paths.prepared)},'inspected');return result};await c.import({...${JSON.stringify(f.selection)},token:${JSON.stringify(f.preview.token)}});` : `const context=resolveBoundExecutionContext({implementationRoot:${JSON.stringify(f.code)},storeRoot:${JSON.stringify(f.storeRoot)},featureId:'product',componentId:'api',change:'demo'});const r=new Runner(${JSON.stringify(f.code)},undefined,context),lock=r.lock.bind(r);r.lock=callback=>lock(()=>{saved(${JSON.stringify(paths.critical)},'entered');return callback()});saved(${JSON.stringify(paths.prepared)},'called');await r.launch('demo',['1.1']);`}saved(${JSON.stringify(paths.result)},JSON.stringify({accepted:true}));}catch(error){saved(${JSON.stringify(paths.result)},JSON.stringify({accepted:false,message:error.message}));}finally{fs.writeFileSync=saved;syncBuiltinESMExports();}`;
      const contender = child(source); await wait(paths.prepared, contender); await wait(paths.contended, contender);
      assert.equal(existsSync(paths.result), false); assert.equal(existsSync(paths.critical), false);
      const statePath = join(f.execution.runtimeDir, "demo.json");
      assert.equal(existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")).attempts.length : 0, 0); assert.equal(readFeature(f.execution.runtimeDir, "demo")?.jobs.length ?? 0, 0);
      // Active authority blocks a settings save. A manual editor can still dirty planning bytes.
      const planning = join(f.storeRoot, "components/api/openspec/runner.yaml"); writeFileSync(planning, readFileSync(planning, "utf8") + "\n# manual editor changed approved source\n");
      writeFileSync(paths.release, "release");
      const result = await contender.done; assert.equal(result.status, 0, result.output); const rejection = JSON.parse(readFileSync(paths.result, "utf8")); assert.equal(rejection.accepted, false); assert.match(rejection.message, /committed|planning.*bytes|dirty|changed/i); assert.doesNotMatch(rejection.message, /timeout|timed out/i);
      assert.equal((await holder.done).status, 0);
      assert.equal(f.head(), head); assert.equal(git(f.code, "rev-parse", "HEAD"), codeHead); assert.equal(git(f.code, "worktree", "list", "--porcelain"), worktrees); noWorkers(f);
      if (originalBinding) assert.deepEqual(readFileSync(bindingPath), originalBinding); else assert.equal(existsSync(bindingPath), false);
    } finally { writeFileSync(paths.release, "release"); for (const process of children) if (!process.exited()) process.p.kill(); await Promise.all(children.map(process => process.done)); }
  });
}
