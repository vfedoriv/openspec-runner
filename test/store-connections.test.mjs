import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
const api = await import("../dist/openspec-settings.js");

test("connections validate closed typed operations and exact public argv", () => {
  assert.equal(typeof api.storeConnectionArguments, "function");
  assert.deepEqual(api.storeConnectionArguments({ kind: "default-store", id: null }), ["config", "unset", "defaultStore"]);
  assert.deepEqual(api.storeConnectionArguments({ kind: "default-store", id: "team" }), ["config", "set", "defaultStore", "team", "--string"]);
  assert.deepEqual(api.storeConnectionArguments({ kind: "unregister", id: "team" }), ["store", "unregister", "team", "--json"]);
  assert.throws(() => api.storeConnectionArguments({ kind: "unregister", id: "team", force: true }), /field|operation/i);
  assert.throws(() => api.storeConnectionArguments({ kind: "setup", id: "team", path: "relative", initGit: false }), /absolute/i);
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "connections-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin"); mkdirSync(bin);
  const config = join(root, "config", "openspec", "config.json"); mkdirSync(join(root, "config", "openspec"), { recursive: true });
  writeFileSync(config, JSON.stringify({ defaultStore: "team", opaque: { nested: true }, telemetry: { anonymousId: "preserved" } }));
  const store = join(root, "store"); mkdirSync(store); mkdirSync(join(store, ".openspec-store")); writeFileSync(join(store, ".openspec-store", "store.yaml"), "version: 1\nid: team\n");
  const registry = join(root, "data", "openspec", "stores"); mkdirSync(registry, { recursive: true }); writeFileSync(join(registry, "registry.yaml"), "original\n");
  writeFileSync(join(bin, "fake.mjs"), `import fs from 'node:fs';import path from 'node:path'; const a=process.argv.slice(2), root=process.env.FIXTURE_ROOT;fs.appendFileSync(path.join(root,'calls'),JSON.stringify(a)+'\\n');const config=path.join(process.env.XDG_CONFIG_HOME,'openspec','config.json'); const emit=v=>console.log(JSON.stringify(v)); if(a.includes('--version'))console.log(process.env.FAKE_VERSION??'2.1.1');else if(a.includes('--help'))console.log(process.env.FAKE_HELP_MISSING || process.env.FAKE_HELP_COMMAND===a[1]?'':'Usage: openspec '+a.slice(0,-1).join(' ')+' [options]'+String.fromCharCode(10)+'--json --id --yes --path --init-git --no-init-git --remote --string');else if(a[0]==='config'&&a[1]==='path')console.log(config);else if(a[0]==='config'&&a[1]==='list')console.log(fs.readFileSync(config,'utf8'));else if(a[0]==='config'){const c=JSON.parse(fs.readFileSync(config));if(a[1]==='unset')delete c.defaultStore;else c.defaultStore=a[3];fs.writeFileSync(config,JSON.stringify(c));console.log('updated');}else if(a[1]==='list')emit({stores:fs.existsSync(path.join(root,'removed'))?[]:[{id:'team',root:path.join(root,'store')}],status:[]});else if(a[1]==='doctor')emit({stores:[],status:[]});else {if(process.env.FAKE_PAYLOAD){if(process.env.FAKE_REMOVE)fs.writeFileSync(path.join(root,'removed'),'true');if(process.env.FAKE_WARNING)console.error('upstream warning retained');console.log(process.env.FAKE_PAYLOAD);process.exit(0);}if(process.env.FAKE_MALFORMED){console.log('not-json');process.exit(0);}fs.writeFileSync(path.join(process.env.XDG_DATA_HOME,'openspec','stores','registry.yaml'),'partial');emit({status:[{severity:'error',code:'failed',message:'partial failure'}]});process.exitCode=1;}`);
  writeFileSync(join(bin, "openspec.cmd"), '@echo off\nnode "%~dp0fake.mjs" %*\n');
  writeFileSync(join(bin, "openspec"), '#!/usr/bin/env node\nimport "./fake.mjs";\n', { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`, XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"), FIXTURE_ROOT: root };
  const run = (source, extra = {}) => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", `import * as api from ${JSON.stringify(new URL("../dist/openspec-settings.js", import.meta.url).href)};${source}`], { cwd: root, env: { ...env, ...extra }, encoding: "utf8" }));
  return { root, config, store, run, env };
}
test("isolated child reads outside Git, clears default preserving opaque preferences, and retains failure diagnostics", t => {
  const f = fixture(t);
  const state = f.run('console.log(JSON.stringify(api.readStoreConnections()))'); assert.equal(state.stores[0].id, "team");
  const result = f.run('const op={kind:"default-store",id:null};const p=api.editStoreConnections(op);console.log(JSON.stringify(api.editStoreConnections(op,p.token)))');
  assert.equal(result.applied, true); assert.equal(result.after.config.defaultStore, undefined); assert.deepEqual(result.after.config.opaque, { nested: true });
  assert.equal(result.after.config.telemetry.anonymousId, "preserved");
  const failure = f.run('const op={kind:"unregister",id:"team"};const p=api.editStoreConnections(op);console.log(JSON.stringify(api.editStoreConnections(op,p.token)))');
  assert.equal(failure.applied, false); assert.equal(failure.partialEffects, true); assert.equal(failure.observationsChanged, true); assert.equal(failure.payload.status[0].code, "failed");
  assert.ok(failure.effects.some(effect => /keeps all checkout/.test(effect)));
  assert.ok(!readFileSync(join(f.root, "calls"), "utf8").includes('"remove"'));
});
test("preview binds raw config and metadata and late setup destination; ID mismatch and version fail safely", t => {
  const f = fixture(t);
  for (const mutation of [`fs.appendFileSync(${JSON.stringify(f.config)},' ')`, `fs.appendFileSync(${JSON.stringify(join(f.store,".openspec-store","store.yaml"))},'# changed')`]) {
    assert.equal(f.run(`import fs from 'node:fs';const op={kind:'unregister',id:'team'};const p=api.editStoreConnections(op);${mutation};try{api.editStoreConnections(op,p.token);console.log('false')}catch(e){console.log(JSON.stringify(/stale/.test(e.message)))}`), true);
  }
  assert.equal(f.run(`import fs from 'node:fs';const op={kind:'setup',id:'new',path:${JSON.stringify(join(f.root,"new"))},initGit:false};const p=api.editStoreConnections(op);fs.mkdirSync(op.path);try{api.editStoreConnections(op,p.token);console.log('false')}catch(e){console.log(JSON.stringify(/new ID|absent|stale/.test(e.message)))}`), true);
  assert.equal(f.run(`try{api.editStoreConnections({kind:'register',id:'wrong',path:${JSON.stringify(f.store)},createMetadata:false});console.log('false')}catch(e){console.log(JSON.stringify(/mismatch|different/.test(e.message)))}`), true);
  assert.equal(f.run(`try{api.editStoreConnections({kind:"unregister",id:"team"});console.log('false')}catch(e){console.log(JSON.stringify(/2.1.1/.test(e.message)))}`, { FAKE_VERSION: "2.0.0" }), true);
});
test("actual runner CLI reads, previews and confirms through isolated upstream executable", t => {
  const f = fixture(t), entry = resolve("bin/openspec-runner.js");
  const run = args => JSON.parse(execFileSync(process.execPath, [entry, "store-connections", ...args, "--json"], { cwd: f.root, env: f.env, encoding: "utf8" }));
  assert.equal(run([]).config.defaultStore, "team");
  const input = join(f.root, "operation.json"); writeFileSync(input, JSON.stringify({ kind: "default-store", id: null }));
  const preview = run(["--file", input, "--dry-run"]); assert.equal(preview.applied, false); assert.equal(JSON.parse(readFileSync(f.config)).defaultStore, "team");
  assert.equal(run(["--file", input, "--confirm", preview.token]).applied, true);
  assert.throws(() => run(["--file", input]), /dry-run|confirm/);
});
test("optional installed OpenSpec smoke uses private child XDG roots and disposable Store", { skip: process.env.OPENSPEC_CONNECTION_SMOKE !== "1" }, t => {
  const root = mkdtempSync(join(tmpdir(), "connections-live-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  const module = new URL("../dist/openspec-settings.js", import.meta.url).href;
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", `import * as api from ${JSON.stringify(module)};import path from 'node:path';const apply=op=>{const p=api.editStoreConnections(op);const r=api.editStoreConnections(op,p.token);if(!r.applied)throw Error(JSON.stringify(r));return r;};apply({kind:'setup',id:'fixture',path:path.join(process.cwd(),'store'),initGit:false});apply({kind:'default-store',id:'fixture'});apply({kind:'default-store',id:null});apply({kind:'unregister',id:'fixture'});apply({kind:'register',id:'fixture',path:path.join(process.cwd(),'store'),createMetadata:false});apply({kind:'unregister',id:'fixture'});console.log(JSON.stringify(api.readStoreConnections()));`], { cwd: root, env: { ...process.env, XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"), OPENSPEC_TELEMETRY: "0", CI: "1" }, encoding: "utf8", timeout: 120000 });
  assert.deepEqual(JSON.parse(output).stores, []);
});

test("malformed mutation stdout cannot claim success and still rereads observations", t => {
  const f = fixture(t);
  const result = f.run('const op={kind:"unregister",id:"team"};const p=api.editStoreConnections(op);console.log(JSON.stringify(api.editStoreConnections(op,p.token)))', { FAKE_MALFORMED: "1" });
  assert.equal(result.applied, false); assert.equal(result.partialEffects, true); assert.ok(result.after); assert.ok(result.afterObservations);
});
test("unregister preview reports dependent local references without repairing declarations", t => {
  const f = fixture(t); mkdirSync(join(f.store, "openspec"));
  const path = join(f.store, "openspec", "config.yaml"); writeFileSync(path, "references:\n  - team\n");
  const result = f.run('console.log(JSON.stringify(api.editStoreConnections({kind:"unregister",id:"team"})))');
  assert.ok(result.before.localReferences.some(reference => reference.id === "team" && reference.path === path));
  assert.equal(readFileSync(path, "utf8"), "references:\n  - team\n");
});

test("missing public command capabilities block all mutation previews", t => {
  const f = fixture(t); assert.equal(f.run('try{api.editStoreConnections({kind:"unregister",id:"team"});console.log("false")}catch(e){console.log(JSON.stringify(/capability/.test(e.message)))}', { FAKE_HELP_MISSING: "1" }), true);
});
for (const mode of ["normal", "packed", "gitfile"]) test(`same-branch commit after preview invalidates confirmation before mutation (${mode})`, t => {
  const f = fixture(t);
  const gitEnv = { ...f.env, GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.test", GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.test", GIT_CONFIG_GLOBAL: join(f.root, "no-global"), GIT_CONFIG_NOSYSTEM: "1" };
  execFileSync("git", ["init", "-b", "main", ...(mode === "gitfile" ? ["--separate-git-dir",join(f.root,"admin")] : []), f.store], { env: gitEnv });
  execFileSync("git", ["-C", f.store, "commit", "--allow-empty", "-m", "initial"], { env: gitEnv });
  if(mode === "packed") execFileSync("git", ["-C",f.store,"pack-refs","--all"], {env:gitEnv});
  assert.equal(f.run(`import {execFileSync} from 'node:child_process';const op={kind:'unregister',id:'team'};const p=api.editStoreConnections(op);execFileSync('git',['-C',${JSON.stringify(f.store)},'commit','--allow-empty','-m','next'],{env:${JSON.stringify(gitEnv)}});try{api.editStoreConnections(op,p.token);console.log('false')}catch(e){console.log(JSON.stringify(/stale/.test(e.message)))}`), true);
  const calls = readFileSync(join(f.root, "calls"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(calls.filter(args => args[1] === "unregister" && !args.includes("--help")).length, 0);
});
test("Git observation supports unborn HEAD but blocks malformed Git administration", t => {
  const f = fixture(t); execFileSync("git", ["init", "-b", "main", f.store], { env: { ...f.env, GIT_CONFIG_GLOBAL: join(f.root, "no-global"), GIT_CONFIG_NOSYSTEM: "1" } });
  const preview = f.run('console.log(JSON.stringify(api.editStoreConnections({kind:"unregister",id:"team"})))');
  assert.equal(preview.beforeObservations[0].observation.git.commit, null);
  assert.equal(preview.beforeObservations[0].observation.git.branch, "refs/heads/main");
  writeFileSync(join(f.store, ".git", "HEAD"), "invalid-head\n");
  assert.equal(f.run('try{api.editStoreConnections({kind:"unregister",id:"team"});console.log("false")}catch(e){console.log(JSON.stringify(/safely observe|Git/.test(e.message)))}'), true);
});

test("structured mutation success requires supported outcome and matching poststate, retaining successful stderr", t => {
  const f = fixture(t);
  for (const payload of [[], { unrelated: true }, { store: { id: "team", root: f.store }, registry: { path: join(f.root,"data","openspec","stores","registry.yaml"), removed: true }, files: { deleted: false, deleted_path: null, left_on_disk: f.store }, status: [] }]) {
    const result = f.run('const op={kind:"unregister",id:"team"};const p=api.editStoreConnections(op);console.log(JSON.stringify(api.editStoreConnections(op,p.token)))', { FAKE_PAYLOAD: JSON.stringify(payload), FAKE_WARNING: "1" });
    assert.equal(result.applied, false, JSON.stringify(payload)); assert.equal(result.partialEffects, true); assert.ok(result.after); assert.match(result.stderr, /upstream warning retained/); if (payload.store) assert.match(result.outcomeError, /remains registered/);
  }
  const payload = { store: {id:"team",root:f.store}, registry: {path:join(f.root,"data","openspec","stores","registry.yaml"),removed:true}, files:{deleted:false,deleted_path:null,left_on_disk:f.store},status:[] };
  const success = f.run('const op={kind:"unregister",id:"team"};const p=api.editStoreConnections(op);console.log(JSON.stringify(api.editStoreConnections(op,p.token)))', {FAKE_PAYLOAD:JSON.stringify(payload),FAKE_REMOVE:"1",FAKE_WARNING:"1"});assert.equal(success.applied,true);assert.match(success.stderr,/upstream warning retained/);
});


test("Store mutations probe only their selected command and unknown versions remain inspectable", t => {
  const f = fixture(t);
  for (const version of ["2.1.1", "2.3.0", "2.4.0"]) {
    const preview = f.run('console.log(JSON.stringify(api.editStoreConnections({kind:"default-store",id:"team"})))', { FAKE_VERSION: version, FAKE_HELP_COMMAND: "setup" });
    assert.equal(preview.applied, false);
    assert.equal(preview.before.version, version);
  }
  assert.equal(f.run('console.log(JSON.stringify(api.readStoreConnections()))', { FAKE_VERSION: "3.0.0" }).version, "3.0.0");
  for (const kind of ["register", "unregister", "setup", "default-store"]) {
    const op = kind === "register" ? { kind, path: f.store, createMetadata: false } : kind === "setup" ? { kind, id: "new", path: join(f.root, "new"), initGit: false } : { kind, id: "team" };
    assert.equal(f.run(`try{api.editStoreConnections(${JSON.stringify(op)});console.log("false")}catch(error){console.log(JSON.stringify(/capability/.test(error.message)))}`, { FAKE_HELP_COMMAND: kind === "default-store" ? "set" : kind }), true);
  }
  const calls = readFileSync(join(f.root, "calls"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(calls.filter(args => ["register", "unregister", "setup", "set"].includes(args[1]) && !args.includes("--help")).length, 0);
});


test("missing unset help blocks default clearing before any mutation", t => {
  const f = fixture(t);
  assert.equal(f.run('try{api.editStoreConnections({kind:"default-store",id:null});console.log("false")}catch(error){console.log(JSON.stringify(/config unset capability/.test(error.message)))}', { FAKE_HELP_COMMAND: "unset" }), true);
  assert.equal(JSON.parse(readFileSync(f.config, "utf8")).defaultStore, "team");
  const calls = readFileSync(join(f.root, "calls"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(calls.filter(args => args[1] === "unset" && !args.includes("--help")).length, 0);
});

test("unregister impact recognizes scalar and dedicated checkout map pointers", t => {
  const f = fixture(t); mkdirSync(join(f.store, "openspec"));
  const path = join(f.store, "openspec", "config.yaml");
  for (const pointer of ["store: team\n", "store:\n  id: team\n  checkout: dedicated\n"]) {
    writeFileSync(path, pointer);
    const result = f.run('console.log(JSON.stringify(api.editStoreConnections({kind:"unregister",id:"team"})))');
    assert.ok(result.before.localReferences.some(reference => reference.id === "team" && reference.path === path));
    assert.equal(readFileSync(path, "utf8"), pointer);
  }
});
