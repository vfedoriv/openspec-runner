import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { git } from "./helpers/store-planning-fixture.mjs";
import { discoverStoreSettings, editStoreSettings } from "../dist/store-settings.js";
import { withStoreSettingsMutation } from "../dist/store-settings-mutation.js";
const moduleUrl = name => new URL(`../dist/${name}.js`, import.meta.url).href;
const wait = async predicate => { const until = Date.now() + 10000; while (!predicate()) { if (Date.now() > until) throw new Error("Timed out awaiting child barrier"); await new Promise(r => setTimeout(r, 10)); } };
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "settings-race-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-b", "main"); git(root, "config", "user.name", "Test"); git(root, "config", "user.email", "test@example.test");
  const write = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  write("openspec/runner.yaml", "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\nmaxParallel: 4\n");
  const role = { harness: "codex", model: "session" };
  write("runner/features/product/manifest.yaml", JSON.stringify({ version: 2, featureId: "product", storeId: "team", sharedChange: "shared", coordinationBranch: "main",
    components: { api: { repository: "api", change: "demo", deliveryBranch: "main", dependencies: [], planning: { repository: "contracts", openspecRoot: "components/api/openspec" }, settings: { implementation: role, tasks: {}, review: role, repair: role, maxFixRounds: 2, setup: [], verifyIntegration: [] } } },
    taskMapping: { "1.1": [{ type: "merged", componentId: "api" }] }, verification: [], completion: { requireAllMerged: true } }));
  git(root, "add", "."); git(root, "commit", "-m", "Plan");
  const children = []; t.after(() => children.forEach(child => child.kill()));
  const child = code => { const process = spawn(globalThis.process.execPath, ["--input-type=module", "-e", code], { cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }); children.push(process); let output = ""; process.stdout.on("data", b => output += b); process.stderr.on("data", b => output += b); const done = new Promise(resolve => process.on("exit", status => resolve({ status, output }))); return { process, done }; };
  return { root, write, child };
}

test("settings apply serializes a linked-worktree reservation and publishes before fresh validation", async t => {
  const f = fixture(t), linked = join(f.root, "linked"); git(f.root, "worktree", "add", "-b", "linked", linked);
  // Git excludes the linked checkout itself from the root's planning files.
  const ready = join(f.root, ".git/ready"), release = join(f.root, ".git/release"), acquired = join(f.root, ".git/acquired");
  const apply = f.child(`import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module'; import {discoverStoreSettings,editStoreSettings} from ${JSON.stringify(moduleUrl("store-settings"))};
    const target=discoverStoreSettings({storeRoot:${JSON.stringify(f.root)}}).find(t=>t.kind==='runner'), patch={changes:[{path:['maxParallel'],value:2}]}, preview=editStoreSettings(target,patch);
    const original=fs.openSync;let paused=false;fs.openSync=function(path,...args){if(!paused&&path===target.path){paused=true;fs.writeFileSync(${JSON.stringify(ready)},'ready');const barrierStart=Date.now();while(!fs.existsSync(${JSON.stringify(release)})){if(Date.now()-barrierStart>15000)throw Error('Child barrier timed out');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);}}return original.call(this,path,...args)};syncBuiltinESMExports(); editStoreSettings(target,patch,preview.token);`);
  await wait(() => existsSync(ready));
  // Force the owner to release between a real exclusive-create collision
  // and the waiter's owner read, independent of process startup speed.
  const contended = join(f.root, ".git/contended");
  const reservation = f.child(`import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module'; import {withStoreSettingsMutation} from ${JSON.stringify(moduleUrl("store-settings-mutation"))}; import {assertStorePlanningClean} from ${JSON.stringify(moduleUrl("store-settings-guards"))};
    const lock = ${JSON.stringify(join(f.root, ".git/openspec-runner/store-settings-mutation/lock.json"))};
    const write = fs.writeFileSync;
    fs.writeFileSync = function(path, ...args) {
      try { return write.call(this, path, ...args); }
      catch (error) {
        if (path === lock && error.code === 'EEXIST') {
          write(${JSON.stringify(contended)}, 'contended');
          const deadline = Date.now() + 10000;
          while (fs.existsSync(lock)) {
            if (Date.now() > deadline) throw Error('Settings owner did not release lock');
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
          }
        }
        throw error;
      }
    };
    syncBuiltinESMExports();
    withStoreSettingsMutation(${JSON.stringify(linked)},()=>{fs.writeFileSync(${JSON.stringify(acquired)},'acquired');try{assertStorePlanningClean(${JSON.stringify(f.root)},'openspec');process.exitCode=2}catch(e){if(!/committed/.test(e.message))throw e}});`);
  try {
    await wait(() => existsSync(contended));
    assert.equal(existsSync(acquired), false);
  } finally { writeFileSync(release, "release"); }
  const a = await apply.done, b = await reservation.done;
  assert.equal(a.status, 0, a.output); assert.equal(b.status, 0, b.output); assert.equal(existsSync(acquired), true);
  assert.match(readFileSync(join(f.root, "openspec/runner.yaml"), "utf8"), /maxParallel: 2/);
  mkdirSync(join(linked, ".openspec-runner/owner/runtime/components"), { recursive: true });
  writeFileSync(join(linked, ".openspec-runner/owner/runtime/components/demo.json"), JSON.stringify({ assignmentId: "revoked-import", phase: "reserved" }));
  const target = discoverStoreSettings({ storeRoot: f.root }).find(target => target.kind === "runner"), patch = { changes: [{ path: ["maxParallel"], value: 3 }] };
  const preview = editStoreSettings(target, patch);
  assert.throws(() => editStoreSettings(target, patch, preview.token), /blocked/);

});

test("durable long-operation intent releases publication guards and excludes simultaneous duplicate side effects", async t => {
  const f = fixture(t), ready = join(f.root, ".git/operation-ready"), release = join(f.root, ".git/operation-release"), effects = join(f.root, ".git/effects");
  const expectedHead = git(f.root, "rev-parse", "HEAD");
  const script = pause => `import fs from 'node:fs'; import {CoordinationStore} from ${JSON.stringify(moduleUrl("coordination-state"))}; import {coordinationOperation} from ${JSON.stringify(moduleUrl("coordination-operation"))};
    coordinationOperation({store:new CoordinationStore({root:${JSON.stringify(f.root)},featureId:'product'}),input:{id:'same',operationId:'same',expectedHead:${JSON.stringify(expectedHead)}},action:'archive',initialize:()=>({}),execute:({journal})=>{if(!journal.completed){fs.appendFileSync(${JSON.stringify(effects)},'effect\\n');${pause ? `fs.writeFileSync(${JSON.stringify(ready)},'ready');const barrierStart=Date.now();while(!fs.existsSync(${JSON.stringify(release)})){if(Date.now()-barrierStart>15000)throw Error('Child barrier timed out');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);}` : ""}}}});`;
  const first = f.child(script(true)); await Promise.race([wait(() => existsSync(ready)), first.done.then(result => { throw new Error(JSON.stringify(result)); })]);
  assert.equal(withStoreSettingsMutation(f.root, () => "free"), "free");
  const target = discoverStoreSettings({ storeRoot: f.root }).find(t => t.kind === "runner"), patch = { changes: [{ path: ["maxParallel"], value: 2 }] };
  const preview = editStoreSettings(target, patch); assert.throws(() => editStoreSettings(target, patch, preview.token), /blocked/);
  const second = f.child(script(false));
  await new Promise(r => setTimeout(r, 100)); writeFileSync(release, "release");
  const a = await first.done, b = await second.done; assert.equal(a.status, 0, a.output); assert.equal(b.status, 0, b.output);
  assert.equal(readFileSync(effects, "utf8"), "effect\n");
});

test("approval and assignment publication revalidate planning bytes and code HEAD after waiting for settings", async t => {
  const f = fixture(t), code = join(f.root, "code"); mkdirSync(code);
  git(code, "init", "-b", "main"); git(code, "config", "user.name", "Test"); git(code, "config", "user.email", "test@example.test"); git(code, "commit", "--allow-empty", "-m", "Code");
  for (const [action, mutate] of [["approve", () => git(code, "commit", "--allow-empty", "-m", "Changed code base")], ["assign", () => writeFileSync(join(f.root, "openspec/runner.yaml"), "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\nmaxParallel: 2\n")]]) {
    const held = join(f.root, `.git/${action}-held`), release = join(f.root, `.git/${action}-release`), prepared = join(f.root, `.git/${action}-prepared`);
    const holder = f.child(`import fs from 'node:fs';import {withStoreSettingsMutation} from ${JSON.stringify(moduleUrl("store-settings-mutation"))};withStoreSettingsMutation(${JSON.stringify(f.root)},()=>{fs.writeFileSync(${JSON.stringify(held)},'held');const barrierStart=Date.now();while(!fs.existsSync(${JSON.stringify(release)})){if(Date.now()-barrierStart>15000)throw Error('Child barrier timed out');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10)}});`);
    await wait(() => existsSync(held));
    const publisher = f.child(`import fs from 'node:fs';import {Coordination} from ${JSON.stringify(moduleUrl("coordination"))};
      const c=new Coordination({root:${JSON.stringify(f.root)},featureId:'product',repositories:{contracts:${JSON.stringify(f.root)},api:${JSON.stringify(code)}}});
      c.${action === "approve" ? "approvalPreview" : "assignmentPreview"}=()=>({token:'reviewed',components:{}});
      const prepare=c.preparedSettings.bind(c);c.preparedSettings=(...args)=>{const result=prepare(...args);fs.writeFileSync(${JSON.stringify(prepared)},'prepared');return result};
      try{await c.${action}({contract:{repository:'contracts',context:{planningRoot:${JSON.stringify(f.root)},artifactPaths:[]}},id:'new-record',operationId:'new-record',expectedHead:${JSON.stringify(git(f.root, "rev-parse", "HEAD"))},token:'reviewed',approvedBy:'user',componentId:'api',owner:'owner'});throw Error('published stale inputs')}catch(error){if(!/changed.*publication/i.test(error.message))throw error}`);
    await wait(() => existsSync(prepared)); mutate(); writeFileSync(release, "release");
    const a = await holder.done, b = await publisher.done; assert.equal(a.status, 0, a.output); assert.equal(b.status, 0, b.output);
    assert.equal(existsSync(join(f.root, "runner/features/product", action === "approve" ? "approvals" : "assignments", "new-record.json")), false);
  }
});
