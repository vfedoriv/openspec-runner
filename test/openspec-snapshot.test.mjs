import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
const api = await import("../dist/openspec-presets.js");
const codec = await import("../dist/openspec-snapshot.js").catch(() => ({}));
export function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "preset-snapshot-"));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const write = (path,text) => {mkdirSync(dirname(join(root,path)),{recursive:true});writeFileSync(join(root,path),text);};
  write("openspec/config.yaml", "presets:\n  - path: ../collection\n    use: [backend]\ncontext: project context\noperations:\n  apply:\n    guidance: [project]\n");
  write("openspec/changes/demo/.openspec.yaml", "preset: backend\n");
  write("openspec/changes/demo/tasks.md", "- [ ] 1.1 Deliver\n");
  write("collection/presets/backend.yaml", "schema: spec-driven\ncontext: preset context\noperations:\n  apply:\n    guidance: [preset]\n");
  write("collection/schemas/spec-driven/schema.yaml", "name: spec-driven\napply:\n  tracks: tasks.md\n");
  const execute = ({args,cwd}) => args[0] === "--version" ? "2.4.0" : JSON.stringify(args[0] === "status" ? {schemaName:"spec-driven",preset:"backend",root:{path:cwd},artifacts:[{id:"tasks",outputPath:"tasks.md"}]} : {state:"ready",schemaName:"spec-driven",preset:"backend",root:{path:cwd},context:"preset context\n\nproject context",operationGuidance:args[1] === "apply" ? ["preset","project"] : []});
  return {root,write,execute};
}
test("2.5 preset tracking validates the selected file without changing the 2.4 approval digest", t => {
  const f = fixture(t);
  const previous = api.resolveInstructionSnapshot(f.root, "demo", f.execute);
  const snapshot = file => api.resolveInstructionSnapshot(f.root, "demo", request => {
    if (request.args[0] === "--version") return "2.5.0";
    const raw = JSON.parse(f.execute(request));
    if (request.args[1] === "apply") raw.trackingFiles = [file];
    return JSON.stringify(raw);
  });
  const dir = join(f.root, "openspec", "changes", "demo");
  assert.equal(snapshot(join(dir, "tasks.md")).digest, previous.digest);
  assert.throws(() => snapshot(join(dir, "work.md")), { code: "unsupported-task-source" });
});
test("mutating guidance changes the digest while relocating a snapshot does not", t => {
  const f = fixture(t);
  assert.equal(typeof api.resolveInstructionSnapshot,"function");
  const original = api.resolveInstructionSnapshot(f.root,"demo",f.execute);
  const relocatedRoot = join(f.root,"relocated");
  cpSync(join(f.root,"openspec"),join(relocatedRoot,"openspec"),{recursive:true});cpSync(join(f.root,"collection"),join(relocatedRoot,"collection"),{recursive:true});
  const relocated = api.resolveInstructionSnapshot(relocatedRoot,"demo",f.execute);
  assert.equal(original.digest,relocated.digest);
  f.write("collection/presets/backend.yaml","schema: spec-driven\ncontext: preset context\noperations:\n  apply:\n    guidance: [edited]\n");
  const edited = api.resolveInstructionSnapshot(f.root,"demo", request => request.args[0] === "status" ? f.execute(request) : f.execute(request).replace('"preset","project"','"edited","project"'));
  assert.notEqual(original.digest,edited.digest);
  assert.throws(()=>codec.decodeInstructionSnapshot({...original,context:["tampered"]}),/digest/);
  assert.deepEqual(original.apply.guidance,["preset","project"]);
});
test("snapshot codec rejects unknown fields and invalid operation and provenance shapes", t => {
  const f=fixture(t); assert.equal(typeof api.resolveInstructionSnapshot,"function");
  const snapshot=api.resolveInstructionSnapshot(f.root,"demo",f.execute);
  for (const value of [{...snapshot,extra:true},{...snapshot,version:2},{...snapshot,apply:{...snapshot.apply,extra:true}},{...snapshot,preset:{...snapshot.preset,sha:"bad"}}]) assert.throws(()=>codec.decodeInstructionSnapshot(value));
});

import { execFileSync } from "node:child_process";
import { symlinkSync, readFileSync, renameSync } from "node:fs";
test("Git presets require an explicit identity-checked clone and read pinned blobs", t=>{
 const f=fixture(t),source=join(f.root,"collection"),remote="https://example.test/presets.git";
 const git=(...args)=>execFileSync("git",args,{cwd:source,encoding:"utf8"}).trim();
 git("init","-b","main");git("config","user.name","Test");git("config","user.email","test@example.test");git("remote","add","origin",remote);git("add",".");git("commit","-m","Preset");const sha=git("rev-parse","HEAD");
 f.write("openspec/config.yaml",JSON.stringify({presets:[{repo:remote,sha,use:["backend"]}],context:"project context",operations:{apply:{guidance:["project"]}}}));
 assert.throws(()=>api.resolveInstructionSnapshot(f.root,"demo",f.execute),/preset-map|unverified/);
 const original=api.resolveInstructionSnapshot(f.root,"demo",f.execute,{[remote]:source});
 f.write("collection/presets/backend.yaml","schema: other\n");
 const pinned=api.resolveInstructionSnapshot(f.root,"demo",f.execute,{[remote]:source});
 assert.equal(pinned.digest,original.digest);assert.equal(pinned.preset.sha,sha);
 git("remote","set-url","origin","https://example.test/other.git");
 assert.throws(()=>api.resolveInstructionSnapshot(f.root,"demo",f.execute,{[remote]:source}),/identity mismatch/);
});
test("folder snapshots reject symlinks and incompatible tracking and ignore checkbox changes",t=>{
 const f=fixture(t),before=api.resolveInstructionSnapshot(f.root,"demo",f.execute);
 f.write("openspec/changes/demo/tasks.md","- [x] 1.1 Deliver\n");
 assert.equal(api.resolveInstructionSnapshot(f.root,"demo",f.execute).digest,before.digest);
 f.write("collection/schemas/spec-driven/schema.yaml","apply:\n  tracks: false\n");
 assert.throws(()=>api.resolveInstructionSnapshot(f.root,"demo",f.execute),error=>error.code==="unsupported-task-source");
 f.write("collection/schemas/spec-driven/schema.yaml","apply:\n  tracks: tasks.md\n");
 mkdirSync(join(f.root,"collection/schemas/spec-driven/templates"),{recursive:true});symlinkSync(join(f.root,"openspec/config.yaml"),join(f.root,"collection/schemas/spec-driven/templates/link.md"));
 assert.throws(()=>api.resolveInstructionSnapshot(f.root,"demo",f.execute),/symlink/);
});

test("portable folders require relative declarations and folder inspection rejects symlink ancestors",t=>{
 const f=fixture(t);f.write('openspec/config.yaml',JSON.stringify({presets:[{path:join(f.root,'collection'),use:['backend']}]}));
 assert.throws(()=>api.portablePresetPaths(f.root),/relative|portable|Portable/);
});

test("folder inspection rejects redirected source ancestors",{skip:process.platform==='win32'},t=>{
 const f=fixture(t);symlinkSync(join(f.root,'collection'),join(f.root,'alias'),'dir');f.write('openspec/config.yaml','presets:\n  - path: ../alias\n    use: [backend]\n');
 assert.throws(()=>api.inspectPreset(f.root,'demo',f.execute),/symlink|redirect/i);
});
test("artifact instruction roots must match the selected project",t=>{
 const f=fixture(t);f.write('collection/presets/backend.yaml',JSON.stringify({schema:'spec-driven',context:'preset context',rules:{proposal:['rule']},operations:{apply:{guidance:['preset']}}}));
 assert.throws(()=>api.resolveInstructionSnapshot(f.root,'demo',request=>request.args[0]==='instructions'&&request.args[1]==='proposal'?JSON.stringify({schemaName:'spec-driven',preset:'backend',root:{path:tmpdir()},context:'preset context\n\nproject context',rules:['rule']}):f.execute(request)),/root|project|selection/i);
});
test("selected Git collections have an aggregate inventory limit",t=>{
 const f=fixture(t),source=join(f.root,'collection'),remote='https://example.test/bounded.git';
 const git=(...args)=>execFileSync('git',args,{cwd:source,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 for(let i=0;i<2050;i++)f.write(`collection/schemas/spec-driven/templates/${i}.md`,'template');git('init','-b','main');git('config','user.name','Test');git('config','user.email','test@example.test');git('remote','add','origin',remote);git('add','.');git('commit','-m','Oversized inventory');const sha=git('rev-parse','HEAD');
 f.write('openspec/config.yaml',JSON.stringify({presets:[{repo:remote,sha,use:['backend']}],context:'project context',operations:{apply:{guidance:['project']}}}));
 assert.throws(()=>api.resolveInstructionSnapshot(f.root,'demo',f.execute,{[remote]:source}),/limit|bounded|large|2048/);
 git('rm','-r','schemas/spec-driven/templates');for(let i=0;i<17;i++)f.write(`collection/schemas/spec-driven/templates/large-${i}.md`,'x'.repeat(1024*1024));git('add','.');git('commit','-m','Aggregate content limit');
 f.write('openspec/config.yaml',JSON.stringify({presets:[{repo:remote,sha:git('rev-parse','HEAD'),use:['backend']}],context:'project context',operations:{apply:{guidance:['project']}}}));
 assert.throws(()=>api.resolveInstructionSnapshot(f.root,'demo',f.execute,{[remote]:source}),/aggregate|bounded|limit/);
});


test("schema defaults and renamed templates change the source digest",t=>{
 const f=fixture(t);f.write('collection/schemas/spec-driven/templates/first.md','same template bytes');const original=api.resolveInstructionSnapshot(f.root,'demo',f.execute);
 renameSync(join(f.root,'collection/schemas/spec-driven/templates/first.md'),join(f.root,'collection/schemas/spec-driven/templates/renamed.md'));const renamed=api.resolveInstructionSnapshot(f.root,'demo',f.execute);assert.notEqual(renamed.digest,original.digest);
 f.write('collection/schemas/spec-driven/schema.yaml','apply:\n  tracks: tasks.md\n  instruction: changed schema default\n');const changed=api.resolveInstructionSnapshot(f.root,'demo',f.execute);assert.notEqual(changed.digest,renamed.digest);assert.deepEqual(changed.apply.guidance,original.apply.guidance);
});

test("captured lifecycle actions remain readable but cannot enter worker prompts",()=>{
 const snapshot=codec.createInstructionSnapshot({version:1,schema:'spec-driven',context:[],rules:{},apply:{before:[{id:'check',mode:'auto',title:'Check',instructions:'Do a check'}],completed:[],guidance:[]},archive:{before:[],completed:[],guidance:[]}});
 assert.equal(codec.decodeInstructionSnapshot(snapshot).apply.before.length,1);
 assert.doesNotMatch(codec.scopedInstructionPrompt(snapshot,snapshot.digest),/Do a check/);
});

test("only configured runner hooks are resolved and pinned", t => {
  const f = fixture(t), hook = "custom.runner.review.completed";
  const calls = [];
  function resolve(title) {
    f.write("collection/presets/backend.yaml", "schema: spec-driven\ncontext: preset context\noperations:\n  apply:\n    guidance: [preset]\nlifecycle:\n  actions:\n    summary: {title: Summary, instructions: Review}\n  triggers:\n    - {on: " + hook + ", action: summary, mode: suggest}\n");
    return api.resolveInstructionSnapshot(f.root, "demo", request => {
      if (request.args[0] !== "lifecycle") return f.execute(request);
      calls.push(request.args);
      return JSON.stringify({ root: { path: f.root }, hook, actions: [], presets: [
        { name: "backend", actions: [{ id: "summary", mode: "suggest", instructions: "Review", title }] },
      ] });
    });
  }
  const approved = resolve("Summary");
  assert.deepEqual(calls, [["lifecycle","actions","--at",hook,"--json"]]);
  assert.equal(approved.runnerHooks[hook][0].id, "summary");
  assert.notEqual(resolve("Edited").digest, approved.digest);
  assert.throws(() => codec.createInstructionSnapshot({ ...approved, runnerHooks: { unknown: [] } }));
});
