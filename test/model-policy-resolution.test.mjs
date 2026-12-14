import test from "node:test";
import assert from "node:assert/strict";
import * as policy from "../dist/model-policy.js";
const make = (h = {}) => policy.validateModelPolicy({version:1,harnesses:{codex:{profiles:[{id:"routine",model:"a"},{id:"careful",model:"b",effort:"high",contextWindowTokens:100}], ...h}}});
const run = (p, choice, extra = {}) => policy.evaluateModelPolicy({subject:"task",harness:"codex",role:"implementation",policy:p,choice,...extra});
const codes = d => d.diagnostics.map(x => x.code);
test("access uses exact selectors and deny takes precedence", () => {
 for (const [access, model, allowed] of [
  [{mode:"allowlist",allow:["a","b"],deny:["b"]},"b",false],
  [{mode:"allowlist",allow:[],deny:[]},"a",false],
  [{mode:"allowlist",allow:["a"],deny:[]},"A",false],
  [{mode:"allowlist",allow:["*"],deny:[]},"a",false],
  [{mode:"allowlist",allow:["a"],deny:[]},"a",true],
 ]) assert.equal(run(make({access}),{model}).allowed, allowed);
});
const rules = [{id:"base",role:"implementation",allowedProfiles:["routine","careful"],recommendedProfile:"routine"},{id:"typed",role:"implementation",taskType:"hard",allowedProfiles:["careful"],recommendedProfile:"careful"}];
test("task intersections require classification and full literal tuples", () => {
 const p = make({taskTypes:[{id:"hard"}],rules});
 assert.ok(codes(run(p,{model:"a"})).includes("missing-task-type"));
 for (const [choice, allowed] of [[{model:"a"},false],[{model:"b",effort:"high",contextWindowTokens:100},true],[{model:"b",effort:"high"},false],[{model:"b",contextWindowTokens:100},false]]) assert.equal(run(p,choice,{taskType:"hard"}).allowed,allowed);
 const d = run(p,undefined,{taskType:"hard"});
 assert.deepEqual(d.admissibleProfiles.map(p=>p.id),["careful"]);
 assert.deepEqual(d.matchingRuleIds,["base","typed"]);
 assert.deepEqual(d.recommendation.choice,{model:"b",effort:"high",contextWindowTokens:100});
 assert.equal(d.resolution,"unresolved");
 assert.equal(d.readyForLaunch,false);
});
test("role defaults skip task classification but retain access restrictions", () => {
 const p=make({taskTypes:[{id:"hard"}],rules,access:{deny:["a"]}});
 assert.equal(run(p,{model:"b",effort:"high",contextWindowTokens:100},{subject:"role"}).allowed,true);
 assert.equal(run(p,{model:"a"},{subject:"role"}).allowed,false);
});
test("blocked recommendation reports alternatives without substitution", () => {
 const d=run(make({rules:[rules[0]],access:{deny:["a"]}}),undefined);
 assert.equal(d.recommendation.profileId,"routine");
 assert.equal(d.recommendation.allowed,false);
 assert.equal(d.diagnostics.find(d=>d.code==="blocked-recommendation").severity,"error");
 assert.ok(codes(d).includes("blocked-recommendation"));
 assert.deepEqual(d.admissibleProfiles.map(p=>p.id),["careful"]);
});
test("effort default differs from explicit effort", () => {
 for (const [model,choice,allowed] of [[{selector:"a",allowedEfforts:[]},{model:"a"},true],[{selector:"a",allowedEfforts:[]},{model:"a",effort:"high"},false],[{selector:"a",allowDefaultEffort:false},{model:"a"},false]]) assert.equal(run(make({models:[model]}),choice).allowed,allowed);
 assert.deepEqual(policy.materializeProfile(make(),"codex","routine"),{model:"a"});
 assert.throws(()=>policy.materializeProfile(make(),"codex","missing"),/Unknown profile/);
});
test("capability limits remain distinct from declared capacity", () => {
 const p=make({models:[{selector:"a",declaredContextWindowTokens:1000}]});
 const capabilities={status:"available",exhaustive:false,contextOverrideSupported:true,models:[{selector:"a",maxContextWindowTokens:100,allowedEfforts:["high"]}]};
 const d=run(p,{model:"a",contextWindowTokens:200},{capabilities});
 assert.ok(codes(d).includes("context-exceeds-capacity"));
 assert.equal(d.allowed,false);
 assert.equal(run(p,{model:"a",effort:"low"},{capabilities}).allowed,false);
 assert.ok(codes(run(p,{model:"a",contextWindowTokens:50},{capabilities:{...capabilities,contextOverrideSupported:false}})).includes("unsupported-context-override"));
});
test("unknown discovery never verifies manually configured selectors", () => {
 for (const capabilities of [undefined,{status:"unavailable",exhaustive:false,models:[]},{status:"available",exhaustive:false,models:[]}]) {
  const d=run(undefined,{model:"manual"},{capabilities});
  assert.equal(d.allowed,true); assert.equal(d.verification,"unverified");
  assert.deepEqual(d.effective,{model:"manual"});
 }
 const d=run(undefined,{model:"manual"},{capabilities:{status:"available",exhaustive:true,models:[]}});
 assert.ok(codes(d).includes("unsupported-model"));
});
test("planning recommendations do not control current session", () => {
 const d=run(make({defaults:{planning:"routine"}}),undefined,{subject:"planning",role:"planning"});
 assert.equal(d.recommendation.profileId,"routine"); assert.equal(d.effective,undefined);
 assert.equal(d.controlsCurrentSession,false);
});
test("explicit allowed overrides remain restricted while blocked advice is visible", () => {
 const p=make({rules:[rules[0]],access:{deny:["a"]}});
 const d=run(p,{model:"b",effort:"high",contextWindowTokens:100});
 assert.equal(d.allowed,true); assert.equal(d.readyForLaunch,true);
 assert.equal(d.diagnostics.find(d=>d.code==="blocked-recommendation").severity,"warning");
 assert.ok(codes(d).includes("blocked-recommendation"));
 assert.equal(run(p,{model:"b",effort:"high"}).allowed,false);
});
test("role subjects apply only role-wide rules and empty intersections block", () => {
 const p=make({taskTypes:[{id:"hard"}],rules});
 assert.equal(run(p,{model:"a"},{subject:"role"}).allowed,true);
 const empty=make({rules:[{id:"none",role:"implementation",allowedProfiles:[]}]});
 assert.equal(run(empty,{model:"a"}).allowed,false);
 assert.deepEqual(run(empty,undefined).admissibleProfiles,[]);
 assert.ok(codes(run(p,{model:"a"},{taskType:"other"})).includes("unknown-task-type"));
});
test("stale discovery and incomplete metadata never claim verification", () => {
 const base={status:"available",exhaustive:true,models:[{selector:"a",allowedEfforts:["high"],allowDefaultEffort:true,maxContextWindowTokens:100}],contextOverrideSupported:true};
 assert.equal(run(undefined,{model:"a",effort:"high",contextWindowTokens:50},{capabilities:base}).verification,"verified");
 assert.equal(run(undefined,{model:"a"},{capabilities:{...base,models:[{selector:"a"}]}}).verification,"unverified");
 const stale=run(undefined,{model:"manual",contextWindowTokens:500},{capabilities:{...base,fresh:false}});
 assert.equal(stale.allowed,true); assert.equal(stale.verification,"unverified");
});
test("malformed present policy and invalid complete tuples block", () => {
 assert.ok(codes(run({version:2,harnesses:{}},{model:"a"})).includes("invalid-policy"));
 for(const choice of [{model:""},{model:"a",effort:""},{model:"a",contextWindowTokens:0},{model:"a",contextWindowTokens:1.5}]) assert.ok(codes(run(undefined,choice)).includes("invalid-choice"));
 const choice={model:"a",effort:"high"}; const before=structuredClone(choice);
 const d=run(undefined,choice); d.effective.model="changed";
 assert.deepEqual(choice,before);
});
