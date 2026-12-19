import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { featureFixture, featureSettings, executable, git } from "./helpers/feature-fixture.mjs";
import { loadPlan } from "../dist/plan.js";
function presetFixture(t, options = {}) {
  const f = featureFixture(t, {unchecked:true,...options});
  const collection = join(options.contained ? f.root : f.dir,"collection");
  // Approvals bind exact bytes, including line endings in the integration checkout.
  if (options.contained) writeFileSync(join(f.root, ".gitattributes"), "collection/** text eol=lf\n");
  mkdirSync(join(collection,"presets"),{recursive:true});mkdirSync(join(collection,"schemas/spec-driven"),{recursive:true});
  writeFileSync(join(collection,"schemas/spec-driven/schema.yaml"), "name: spec-driven\napply:\n  tracks: tasks.md\n");
  const edit = guidance => writeFileSync(join(collection,"presets/backend.yaml"), JSON.stringify({schema:"spec-driven",operations:{apply:{guidance:[guidance]}}})); edit("original");
  writeFileSync(join(f.root,"openspec/config.yaml"),JSON.stringify({presets:[{path:options.contained ? "../collection" : collection,use:["backend"]}]}));
  writeFileSync(join(f.root,"openspec/changes/demo/.openspec.yaml"),"preset: backend\n");
  git(f.root,"add",".");git(f.root,"commit","-m","Select preset");
  executable(join(f.bin,"openspec"), `const fs=require('node:fs'),path=require('node:path');const args=process.argv.slice(2);const root=process.cwd();if(args[0]==='--version'){console.log('2.4.0');process.exit(0);}if(args[0]==='validate'){console.log('{"valid":true}');process.exit(0);}const config=JSON.parse(fs.readFileSync('openspec/config.yaml','utf8'));const preset=JSON.parse(fs.readFileSync(path.resolve('openspec',config.presets[0].path,'presets/backend.yaml'),'utf8'));console.log(JSON.stringify(args[0]==='status'?{schemaName:'spec-driven',preset:'backend',root:{path:root},artifacts:[{id:'tasks',outputPath:'tasks.md'}]}:{state:'ready',schemaName:'spec-driven',preset:'backend',root:{path:root},operationGuidance:args[1]==='apply'?preset.operations.apply.guidance:[]}));`);
  f.f.start("demo"); return {...f,edit};
}
test("a changed preset invalidates preview without losing accepted work", async t => {
  const f=presetFixture(t);
  const before=f.f.planPreview("demo",featureSettings), fingerprint=loadPlan(f.root,"demo").fingerprint;
  f.edit("edited");const after=f.f.planPreview("demo",featureSettings);
  assert.equal(before.fingerprint,after.fingerprint);assert.equal(fingerprint,after.fingerprint);assert.notEqual(before.token,after.token);
  await assert.rejects(f.f.approve("demo",featureSettings,before.token),/stale|changed/i);
  assert.equal(f.r.read("demo"),undefined);
  assert.equal(git(f.root,"worktree","list","--porcelain").split('worktree ').length-1,1);
  await f.f.approve("demo",featureSettings,after.token);
  const state=f.r.read("demo"),head=state.head;
  state.baseline=["1.1"];f.r.save(state);
  f.edit("again");
  const reconciled=f.r.reconcile("demo");
  assert.equal(f.r.read("demo").head,head);assert.deepEqual(f.r.read("demo").baseline,["1.1"]);
  assert.equal(reconciled.unchanged,false);
});
test("unchanged legacy previews keep their token shape", t => {
  const f=featureFixture(t);f.f.start("demo");
  const preview=f.f.planPreview("demo",featureSettings);
  assert.equal(preview.instructions,undefined);
  const {token,...body}=preview;
  assert.equal(token,(awaitDigest(body)));
});
import { createHash } from "node:crypto";
function awaitDigest(value){return createHash('sha256').update(JSON.stringify(value)).digest('hex');}

test("launch rejects changed effective instructions and task prompts use approved scoped guidance", async t => {
  const f=presetFixture(t), preview=f.f.planPreview("demo",featureSettings);
  await f.f.approve("demo",featureSettings,preview.token);
  const launch=f.r.preview("demo",["1.1"]);
  assert.equal(launch.instructionDigest,preview.instructions.digest);
  const attempts=await f.r.launch("demo",["1.1"]);
  const attempt=Array.isArray(attempts)?attempts[0]:f.r.read("demo").attempts[0];
  assert.equal(attempt.instructionDigest,preview.instructions.digest);
  assert.match(f.r.prompt("demo",attempt),/original/);
  f.edit("drift");
  assert.throws(()=>f.r.preview("demo",["1.1"]),/instructions|approval/i);
});

test("renewing only instruction approval makes unfinished attempts stale",async t=>{
 const f=presetFixture(t),before=f.f.planPreview("demo",featureSettings);
 await f.f.approve("demo",featureSettings,before.token);
 const [attempt]=await f.r.launch("demo",["1.1"]);
 const state=f.r.read("demo");state.attempts[0].phase="failed";f.r.save(state);
 f.edit("replacement");const next=f.f.planPreview("demo",featureSettings);
 await f.f.approve("demo",featureSettings,next.token);
 assert.equal(f.r.read("demo").attempts[0].phase,"stale");
 assert.throws(()=>f.r.prompt("demo",attempt),/digest/);
});

test("renewed instructions require a fresh whole-feature review",async t=>{
 const f=presetFixture(t,{unchecked:false});let preview=f.f.planPreview("demo",featureSettings);await f.f.approve("demo",featureSettings,preview.token);await f.review();
 f.edit("new review scope");preview=f.f.planPreview("demo",featureSettings);await f.f.approve("demo",featureSettings,preview.token);
 assert.throws(()=>f.f.finalPreview("demo"),/fresh review/);
});
test("committed contained collection changes reconcile into the integration checkout",async t=>{
 const f=presetFixture(t,{contained:true});let preview=f.f.planPreview("demo",featureSettings);await f.f.approve("demo",featureSettings,preview.token);
 f.edit("committed replacement");git(f.root,"add","collection");git(f.root,"commit","-m","Change committed preset");
 const before=f.r.read("demo").head;f.r.reconcile("demo");const state=f.r.read("demo");
 assert.notEqual(state.head,before);assert.match(readFileSync(join(state.integration.path,"collection/presets/backend.yaml"),"utf8"),/committed replacement/);
 preview=f.f.planPreview("demo",featureSettings);await f.f.approve("demo",featureSettings,preview.token);
});
test("workers cannot return changes to selected contained collections",async t=>{
 const f=presetFixture(t,{contained:true});const p=f.f.planPreview("demo",featureSettings);await f.f.approve("demo",featureSettings,p.token);
 const [attempt]=await f.r.launch("demo",["1.1"]);writeFileSync(join(attempt.path,"collection/presets/backend.yaml"),'schema: changed\n');git(attempt.path,"add","collection");git(attempt.path,"commit","-m","Tamper with preset");
 assert.throws(()=>f.r.verifyResult(attempt,{commit:git(attempt.path,"rev-parse","HEAD")},"demo"),/planning|instructions/i);
});
test("explicit validation accepts verified preset projects",async t=>{
 const f=presetFixture(t);const previous=process.cwd(),exit=process.exitCode,log=console.log;let output;
 process.chdir(f.root);console.log=value=>{output=JSON.parse(value);};
 try {const {main}=await import('../dist/cli.js');await main(['validate','demo','--json']);assert.equal(output.error,undefined);assert.equal(output.valid,true);assert.equal(output.openspec.instructions.operationGuidance,undefined);assert.equal(output.openspec.instructions.instructionDigest,f.r.resolveInstructions('demo').digest);}finally{process.chdir(previous);console.log=log;process.exitCode=exit;}
});

test("direct resume and provider-time source edits are rejected",async t=>{
 const f=presetFixture(t);const p=f.f.planPreview('demo',featureSettings);await f.f.approve('demo',featureSettings,p.token);const [a]=await f.r.launch('demo',['1.1']);
 f.edit('drift');assert.throws(()=>f.r.command('demo',{...a,session:'saved-session'}),/instruction|source/i);
 f.edit('original');const {getHarness}=await import('../dist/harnesses/registry.js');const harness=getHarness('codex'),original=harness.capabilities;
 harness.capabilities=async(...args)=>{const result=await original(...args);f.edit('provider-time drift');return result;};
 try{await assert.rejects(f.r.worker('demo','1.1',a.id),/instruction|source/i);}finally{harness.capabilities=original;}
});
test("ordinary launch JSON omits full approved guidance",async t=>{
 const f=presetFixture(t);const p=f.f.planPreview('demo',featureSettings);await f.f.approve('demo',featureSettings,p.token);
 const previous=process.cwd(),exit=process.exitCode,log=console.log;let output;process.chdir(f.root);console.log=value=>{output=JSON.parse(value);};
 try{const {main}=await import('../dist/cli.js');await main(['launch','demo','--tasks','1.1','--json']);assert.equal(output.error,undefined);assert.equal(JSON.stringify(output).includes('"guidance":["original"]'),false);assert.equal(JSON.stringify(output).includes('\\"original\\"'),false);}finally{process.chdir(previous);console.log=log;process.exitCode=exit;}
});
test("pending archive retry rechecks sources before another upstream invocation",async t=>{
 const f=presetFixture(t,{unchecked:false});const p=f.f.planPreview('demo',featureSettings);await f.f.approve('demo',featureSettings,p.token);await f.review();f.f.approveFinal('demo',f.f.finalPreview('demo').token);
 const binary=join(f.bin,'openspec');writeFileSync(binary,readFileSync(binary,'utf8').replace("if(args[0]==='validate')",`if(args[0]==='archive'){const control=JSON.parse(fs.readFileSync(${JSON.stringify(f.controlPath)},'utf8'));control.archiveCalls=(control.archiveCalls||0)+1;fs.writeFileSync(${JSON.stringify(f.controlPath)},JSON.stringify(control));process.exit(1);}if(args[0]==='validate')`));
 assert.throws(()=>f.f.archive('demo'));f.edit('archive drift');assert.throws(()=>f.f.archive('demo'),/instruction|source/i);assert.equal(f.getControl().archiveCalls,1);
});

test("instruction renewal can supersede a completed stale repair while retaining history",async t=>{
 const f=presetFixture(t,{unchecked:false});const p=f.f.planPreview('demo',featureSettings);await f.f.approve('demo',featureSettings,p.token);
 f.control({findings:[{id:'F1',category:'correctness',location:'output.txt:1',impact:'Wrong output',correction:'Fix output'}]});await f.review();const repair=await f.f.launch('demo','repair');await f.f.worker('demo',repair.id);
 f.edit('renewed repair scope');const next=f.f.planPreview('demo',featureSettings);await f.f.approve('demo',featureSettings,next.token);const retained=f.f.read('demo').jobs.find(job=>job.id===repair.id);assert.equal(retained.phase,'stale');assert.ok(retained.report);
});

test("recovered merge commits cannot replace committed preset sources",async t=>{
 const f=presetFixture(t,{contained:true});const p=f.f.planPreview('demo',featureSettings);await f.f.approve('demo',featureSettings,p.token);const [a]=await f.r.launch('demo',['1.1']);
 const {Runner}=await import('../dist/runner.js');const worker=new Runner(a.path);worker.begin('demo','1.1',a.id,'fixture-session');writeFileSync(join(a.path,'output.txt'),'task output\n');git(a.path,'add','output.txt');git(a.path,'commit','-m','Task');worker.report('demo','1.1',a.id,{attempt:a.id,task:'1.1',session:'fixture-session',outcome:'completed',commit:git(a.path,'rev-parse','HEAD'),summary:'Implemented',verification:['checked']});
 let state=f.r.read('demo');state.attempts[0].worker={token:'fixture',exitedAt:new Date().toISOString(),exitCode:0,log:join(f.dir,'worker.log')};f.r.save(state);const before=state.head;f.r.integrate('demo',['1.1']);state=f.r.read('demo');
 writeFileSync(join(state.integration.path,'collection/presets/backend.yaml'),'schema: changed\n');git(state.integration.path,'add','collection');git(state.integration.path,'commit','--amend','--no-edit');
 state.head=before;state.attempts[0].phase='completed';state.transaction={tasks:['1.1'],current:'1.1',before,phase:'committing',marker:`openspec-runner:${a.id}`};f.r.save(state);
 assert.throws(()=>f.r.integrate('demo',[],'continue'),/planning|preset|instruction/i);
});

test("doctor verifies an explicitly selected preset change",async t=>{
 const f=presetFixture(t),previous=process.cwd(),exit=process.exitCode,log=console.log;let output;process.chdir(f.root);console.log=value=>{output=JSON.parse(value);};
 try{const {doctorCommand}=await import('../dist/doctor.js');await doctorCommand(['--change','demo','--json']);assert.equal(output.checks.find(check=>check.id==='openspec-declarations').status,'ready');}finally{process.chdir(previous);console.log=log;process.exitCode=exit;}
});

test("unchanged legacy alias-bearing settings retain active approval compatibility",t=>{
 const f=featureFixture(t);writeFileSync(join(f.root,'openspec/config.yaml'),'schema: spec-driven\ncontext: &context legacy\nunknown: *context\n');git(f.root,'add','.');git(f.root,'commit','-m','Legacy settings');f.f.start('demo');assert.equal(f.f.planPreview('demo',featureSettings).instructions,undefined);
});

test("only refresh compares mutable preset instructions to the approved snapshot", async t => {
  const { readPlanDiff } = await import("../dist/plan-diff-cli.js");
  const { root, f, edit, r } = presetFixture(t);
  const preview = f.planPreview("demo", featureSettings);
  await f.approve("demo", featureSettings, preview.token);
  const read = refresh => readPlanDiff({ cwd: root, change: "demo", refresh });
  assert.equal(read(true).external, "current");
  edit("private replacement");
  const before = r.read("demo");
  assert.equal(read(false).external, "unknown");
  assert.deepEqual(read(false).entries, []);
  const refreshed = read(true);
  assert.equal(refreshed.external, "changed");
  assert.deepEqual(refreshed.entries[0].fields, ["preset", "apply"]);
  assert.deepEqual(refreshed.affected, ["1.1"]);
  assert.doesNotMatch(JSON.stringify(refreshed), /private replacement/);
  assert.deepEqual(r.read("demo"), before);
  r.reconcile("demo");
  assert.notEqual(r.read("demo").inventoryDigest, before.inventoryDigest);
  assert.equal(read(true).next, "renew-approval");
});
