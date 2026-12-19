import { test } from "node:test";
import { standardSessionTest } from "./helpers/native-support.mjs";
import assert from "node:assert/strict";
import { createInstructionSnapshot } from "../dist/openspec-snapshot.js";
import { decodeRecord, replayStatus, stableDigest } from "../dist/coordination-state.js";
import { contextFingerprint } from "../dist/openspec-context.js";
const instructions = createInstructionSnapshot({version:1,schema:"spec-driven",context:["approved shared context"],rules:{},apply:{before:[],completed:[],guidance:["approved component guidance"]},archive:{before:[],completed:[],guidance:[]}});
const settings = {implementation:{harness:"codex",model:"test"},tasks:{},review:{harness:"codex",model:"test"},repair:{harness:"codex",model:"test"},maxFixRounds:2,verifyIntegration:[]};
const contract = {version:1,repository:"https://example.test/store.git",revision:"a".repeat(40),change:"shared",files:[{path:"openspec/changes/shared/tasks.md",content:"- [ ] 1.1 Shared\n"}]};contract.fingerprint=contextFingerprint(contract);
const code = {repository:"https://example.test/code.git",change:"demo",base:"b".repeat(40),planFingerprint:"c".repeat(64),modelPolicy:null,satisfiedTasks:[],settings,instructions};
const identity = {version:1,featureId:"feature",operationId:"operation",createdAt:"2026-12-13T00:00:00Z"};
function records(){
 const payload={manifestFingerprint:"d".repeat(64),contract,components:{api:code},verification:[],instructions};
 const approval={...identity,id:"approval",kind:"approval",...payload,consent:{approvedBy:"reviewer",token:stableDigest({value:payload})}};
 const assignment={...identity,id:"assignment",kind:"assignment",approvalId:"approval",componentId:"api",owner:"worker",...code,contract,dependencies:[]};
 return {approval,assignment};
}
test("portable assignments reject altered snapshots without live worker resolution",()=>{
 const {approval,assignment}=records();
 const approved=decodeRecord({value:approval});const imported=decodeRecord({value:assignment});
 assert.equal(imported.instructions.digest,approved.components.api.instructions.digest);
 assert.throws(()=>decodeRecord({value:{...assignment,instructions:{...instructions,context:["altered"]}}}),/digest/);
});

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { storeFeatureFixture } from "./helpers/store-feature-fixture.mjs";
import { Component } from "../dist/component.js";
import { resolveBoundExecutionContext } from "../dist/execution-context.js";
import { git } from "./helpers/store-planning-fixture.mjs";
import { Feature } from "../dist/feature.js";

standardSessionTest(import.meta.url, "Store import materializes approved guidance and performs no OpenSpec resolution", async t => {
  const f = await storeFeatureFixture(t,"codex",{
    prepare(f) {
      f.write("components/api/openspec/config.yaml",JSON.stringify({presets:[{path:"../collection",use:["backend"]}]}));
      f.write("components/api/openspec/changes/demo/.openspec.yaml","preset: backend\n");
      f.write("components/api/collection/presets/backend.yaml",JSON.stringify({schema:"spec-driven",operations:{apply:{guidance:["portable approved guidance"]}}}));
      f.write("components/api/collection/schemas/spec-driven/schema.yaml","name: spec-driven\napply:\n  tracks: tasks.md\n");
    },
    execute({cwd,args}) {
      if(args[0]==="--version") return "2.4.0";
      if(args[0]==="status") return JSON.stringify({schemaName:"spec-driven",preset:"backend",root:{source:"nearest",path:cwd},planningHome:{root:cwd},changeRoot:"openspec/changes/demo",artifactPaths:{},artifacts:[{id:"tasks",outputPath:"tasks.md"}]});
      if(args[0]==="doctor") return '{"references":[]}';
      if(args[0]==="instructions") return JSON.stringify({state:"ready",schemaName:"spec-driven",preset:"backend",root:{path:cwd},operationGuidance:args[1]==="apply"?["portable approved guidance"]:[]});
      if(args[0]==="validate") return '{"valid":true}';
      throw Error(`Unexpected command ${args}`);
    }
  });
  let workerOpenSpecCalls=0;
  const worker=new Component({root:f.code,repository:"api",execute(){workerOpenSpecCalls++;throw Error("Workers cannot resolve OpenSpec");}});
  const clone=join(f.dir,"second-store-clone");
  git(f.dir,"clone",f.storeRoot,clone);git(clone,"config","openspec-runner.repository","contracts");
  const selection={...f.selection,storeRoot:clone};
  const inspected=await worker.inspect(selection);
  const imported=await worker.import({...selection,token:inspected.token});
  const execution=resolveBoundExecutionContext({implementationRoot:f.code,storeRoot:clone,featureId:"product",componentId:"api",change:"demo"});
  f.trackExecution(execution);
  const approved=f.coordinator.snapshot().records.find(record=>record.kind==="approval");
  const feature=new Feature(f.code,undefined,execution);
  assert.equal(feature.read("demo").approval.instructions.digest,approved.components.api.instructions.digest);
  assert.equal(imported.assignment.instructions.digest,approved.components.api.instructions.digest);
  assert.equal(workerOpenSpecCalls,0);
  assert.ok(imported.contextPaths.some(root=>existsSync(join(root,"openspec-runner/instructions.json"))));
  const plan=feature.runner.preview("demo",["1.1"]);
  assert.equal(plan.instructionDigest,approved.components.api.instructions.digest);
});

test("a self-consistent replacement digest still cannot replace an assignment approval pin",()=>{
 const {approval,assignment}=records();approval.operationId="approve";assignment.operationId="assign";
 const manifest={version:1,featureId:"feature",storeId:"team",sharedChange:"shared",coordinationBranch:"coordination",components:{api:{repository:code.repository,change:"demo",deliveryBranch:"main",settings,dependencies:[]}},taskMapping:{"1.1":[{type:"merged",componentId:"api"}]},verification:[],completion:{requireAllMerged:true}};
 const snapshot={manifest,records:[approval,assignment],head:"a".repeat(40)};
 assert.equal(replayStatus({snapshot}).components.api.assignmentId,"assignment");
 const {digest,...body}=instructions;
 const changed={...assignment,instructions:createInstructionSnapshot({...body,context:["different but correctly hashed"]})};
 assert.throws(()=>replayStatus({snapshot:{...snapshot,records:[approval,changed]}}),/approval snapshot/);
});

test("legacy alias-bearing project YAML remains readable without preset declarations",()=>{
 const {approval}=records();delete approval.instructions;delete approval.components.api.instructions;
 approval.contract={...contract,files:[...contract.files,{path:'openspec/config.yaml',content:'schema: spec-driven\ncontext: &context legacy\nunknown: *context\n'}]};approval.contract.fingerprint=contextFingerprint(approval.contract);
 assert.equal(decodeRecord({value:approval}).contract.files.at(-1).content.includes('*context'),true);
});
standardSessionTest(import.meta.url, "v2 components with no Store instruction pin never resolve code-local declarations",async t=>{
 const f=await storeFeatureFixture(t);const {mkdirSync,writeFileSync}=await import('node:fs');mkdirSync(join(f.code,'openspec'));writeFileSync(join(f.code,'openspec/config.yaml'),'presets:\n  - path: ../missing\n    use: [ignored]\n');
 assert.equal(f.coordinator.approvalPreview({contract:f.contract}).components.api.instructions,undefined);
});
standardSessionTest(import.meta.url, "shared and component instruction snapshots bind the same consent payload",async t=>{
 const f=await storeFeatureFixture(t,'codex',{
  prepare(f){for(const prefix of ['', 'components/api/']){f.write(`${prefix}openspec/config.yaml`,JSON.stringify({presets:[{path:'../collection',use:['backend']}]}));f.write(`${prefix}openspec/changes/${prefix?'demo':'shared'}/.openspec.yaml`,'preset: backend\n');f.write(`${prefix}collection/presets/backend.yaml`,JSON.stringify({schema:'spec-driven',operations:{apply:{guidance:['scoped guidance']}}}));f.write(`${prefix}collection/schemas/spec-driven/schema.yaml`,'apply:\n  tracks: tasks.md\n');}},
  execute({cwd,args}){if(args[0]==='--version')return '2.4.0';const change=args[args.indexOf('--change')+1];if(args[0]==='status')return JSON.stringify({schemaName:'spec-driven',preset:'backend',root:{path:cwd,source:'nearest'},planningHome:{root:cwd},changeRoot:`openspec/changes/${change}`,artifactPaths:{},artifacts:[{id:'tasks',outputPath:'tasks.md'}]});if(args[0]==='doctor')return '{"references":[]}';if(args[0]==='instructions')return JSON.stringify({state:'ready',schemaName:'spec-driven',preset:'backend',root:{path:cwd},operationGuidance:args[1]==='apply'?['scoped guidance']:[]});if(args[0]==='validate')return '{"valid":true}';throw Error(args.join(' '));}
 });
 const approval=f.coordinator.snapshot().records.find(record=>record.kind==='approval');assert.ok(approval.instructions);assert.notEqual(f.coordinator.status().phase,'awaiting-approval');
 await f.component.import({...f.selection,token:f.preview.token});const feature=new Feature(f.code,undefined,f.execution);
 const [task]=await feature.runner.launch('demo',['1.1']);await feature.runner.worker('demo','1.1',task.id);feature.runner.integrate('demo',['1.1']);const review=await feature.launch('demo','review');await feature.worker('demo',review.id);
 const exporter=new Component({root:f.code,repository:'api',execution:f.execution}),request={change:'demo',outcome:'completed'},exported=exporter.exportSubmission({...request,id:'shared-receipt',operationId:'shared-receipt',token:exporter.submissionPreview(request).token});
 f.coordinator.importSubmission({bytes:JSON.stringify(exported.record),expectedHead:f.head()});const accepted=f.coordinator.acceptancePreview({submissionId:'shared-receipt'});f.coordinator.accept({submissionId:'shared-receipt',id:'accept-shared',operationId:'accept-shared',expectedHead:f.head(),token:accepted.token});
 const tuple=f.coordinator.reviewPreview({stage:'combined'});const original=f.coordinator.execute;
 f.coordinator.execute=request=>{assert.equal(existsSync(join(f.storeRoot,'.git/openspec-runner/lock.json')),false,'OpenSpec must run before publication lock');return original(request);};
 f.coordinator.recordReview({stage:'combined',id:'shared-tuple-review',operationId:'shared-tuple-review',expectedHead:f.head(),token:tuple.token,review:{tuple:tuple.tuple,token:tuple.token,reviewedBy:'reviewer',summary:'Reviewed the tuple',findings:[]}});
 f.coordinator.execute=request=>{const value=original(request);return request.args[0]==='instructions'?JSON.stringify({...JSON.parse(value),lifecycle:{handling:'new upstream handling',before:[],completed:[]}}):value;};
 assert.throws(()=>f.coordinator.reviewPreview({stage:'combined'}),/instruction|Effective/i);

});


import { coordinationFixture } from "./helpers/coordination-fixture.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
test("v1 coordinated folders must be relative, contained and committed",t=>{
 const f=coordinationFixture(t);mkdirSync(join(f.root,'collection/presets'),{recursive:true});writeFileSync(join(f.root,'collection/presets/backend.yaml'),'schema: spec-driven\n');writeFileSync(join(f.root,'openspec/changes/demo/.openspec.yaml'),'preset: backend\n');
 writeFileSync(join(f.root,'openspec/config.yaml'),JSON.stringify({presets:[{path:join(f.root,'collection'),use:['backend']}]}));assert.throws(()=>f.c.approvalPreview({contract:f.contract}),/relative|Portable|portable/);
 writeFileSync(join(f.root,'openspec/config.yaml'),'presets:\n  - path: ../collection\n    use: [backend]\n');assert.throws(()=>f.c.approvalPreview({contract:f.contract}),/HEAD|Commit|commit|git show/i);
});
