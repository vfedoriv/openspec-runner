import { test } from "node:test";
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

test("Store import materializes approved guidance and performs no OpenSpec resolution", async t => {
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
