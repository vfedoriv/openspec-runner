import test from "node:test";
import assert from "node:assert/strict";
const body = "## MODIFIED Requirements\r\n### Requirement: Login\nTasks: 1.1\n~~~md\n### Requirement: Fake\n~~~\n#### Scenario: Reject\nTask: 1.2";
test("examples and task scope", async () => {
  const { parseSpecification } = await import("../dist/specification.js");
  const { requirements } = parseSpecification(body);
  assert.equal(requirements.length, 1);
  assert.deepEqual(requirements[0].tasks, ["1.1"]);
  assert.deepEqual(requirements[0].scenarios[0].tasks, ["1.2"]);
});
test("omission before approval", async () => {
  const { compareScenarios } = await import("../dist/scenario-diff.js");
  const delta = { path: "spec.md", content: body };
  assert.equal(compareScenarios({ capability:"auth", delta, canonical:{...delta,content:body+"\n#### Scenario: Lost"} })[0].kind,"omitted");
});
test("check results distinguish failure and success", async () => {
  const { executeChecks } = await import("../dist/verification-runs.js");
  const input={cwd:process.cwd(),commands:[[process.execPath,"-e",""]],phase:"final"};
  assert.equal(executeChecks(input).observations[0].exitCode,0);
  assert.throws(()=>executeChecks({...input,commands:[[process.execPath,"-e","process.exit(7)"]]}));
});
test("named passes cannot survive incomplete retries", async () => {
  const { parseNamedResults, projectCoverage } = await import("../dist/scenario-coverage.js");
  const named = parseNamedResults('OPENSPEC_RUNNER_RESULTS_V1={"tests":[{"classname":"","name":"test","outcome":"passed"}]}');
  const row = { mapping:"mapped", tests:[named.cases[0].key] };
  const run = { observations:[{ named, head:"abc", exitCode:0, outcome:"passed", basis:"commit" }], expectedCount:1 };
  assert.equal(projectCoverage([row],"abc",run)[0].outcome,"passed");
  assert.equal(projectCoverage([row],"def",run)[0].freshness,"stale");
  assert.equal(projectCoverage([row],"abc",undefined)[0].outcome,"unknown");
  named.cases.push(named.cases[0]);
  assert.equal(projectCoverage([row],"abc",run)[0].outcome,"ambiguous");
});
test("indented code does not start a fence", async () => {
  const {parseSpecification}=await import("../dist/specification.js");
  assert.equal(parseSpecification("    ~~~\r\n"+body).requirements.length,1);
});
test("hidden untracked files invalidate exact check observations", async t => {
  const {featureFixture,git}=await import("./helpers/feature-fixture.mjs");
  const {root}=featureFixture(t);
  git(root,"config","status.showUntrackedFiles","no");
  (await import("node:fs")).writeFileSync(root+"/stray.txt","x");
  const {executeChecks}=await import("../dist/verification-runs.js");
  const run=executeChecks({cwd:root,phase:"final",expectedHead:git(root,"rev-parse","HEAD"),commands:[[process.execPath,"-e",""]]});
  assert.equal(run.observations[0].basis,"uncertain");
});
test("ambiguous requirements never certify even distinct scenarios", async () => {
  const {buildScenarioIndex}=await import("../dist/scenario-coverage.js");
  const dir="openspec/changes/demo";
  const files=[{path:dir+"/specs/auth/spec.md",content:body+"\n### Requirement: Login\n#### Scenario: Other"}];
  assert.equal(buildScenarioIndex(files,dir,"api").rows[0].mapping,"ambiguous");
});
test("same component name and shared planning have disjoint scenario IDs", async () => {
  const {buildScenarioIndex}=await import("../dist/scenario-coverage.js");
  const dir="openspec/changes/demo";
  const files=[{path:dir+"/specs/auth/spec.md",content:body}];
  assert.notEqual(buildScenarioIndex(files,dir,"shared").rows[0].id,buildScenarioIndex(files,dir,"component/shared").rows[0].id);
});
test("invalid latest references cannot be silently dropped in favor of earlier successes", async () => {
  const { runHistory } = await import("../dist/verification-runs.js");
  assert.equal(runHistory({verificationRuns:[null]}).invalid,true);
  assert.deepEqual(runHistory({}).refs,[]);
});
