import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { featureFixture, git } from "./helpers/feature-fixture.mjs";
import { collectDeliveryReport } from "../dist/delivery-report.js";

test("final preview is ephemeral and archive keeps separate revision evidence", async t => {
  const name = "private case";
  const line = "OPENSPEC_RUNNER_RESULTS_V1=" + JSON.stringify({tests:[{classname:"",name,outcome:"passed"}]});
  const { root, f, r, approve, review } = featureFixture(t, { checks:[[process.execPath,"-e","console.log(" + JSON.stringify(line) + ")"]] });
  const dir = join(root,"openspec/changes/demo");
  mkdirSync(join(dir,"specs/auth"),{recursive:true});
  writeFileSync(join(dir,"specs/auth/spec.md"),"## ADDED Requirements\n### Requirement: Login\n#### Scenario: Reject\nTasks: 1.1\n");
  writeFileSync(join(dir,"scenario-tests.json"),JSON.stringify({scenarios:[{capability:"auth",requirement:"Login",scenario:"Reject",tests:[{name}]}]}));
  git(root,"add",".");
  git(root,"commit","-m","Map cases");
  await approve();
  await review();
  const preview = f.finalPreview("demo");
  assert.equal(preview.scenarioCoverage.rows[0].outcome,"passed");
  assert.equal(r.read("demo").verificationRuns,undefined);
  f.approveFinal("demo",preview.token);
  f.archive("demo");
  const runs = r.read("demo").verificationRuns;
  assert.deepEqual(runs.map(x=>x.phase),["final","pre-archive","post-archive"]);
  const report = () => collectDeliveryReport({cwd:root,change:"demo"});
  assert.equal(report().rows.filter(row=>row.section==="scenarios" && row.claim.endsWith("passed")).length,2);
  assert.ok(!JSON.stringify(report()).includes(name));
  const path = join(r.repo.stateDir,"verification",runs.at(-1).id+".json");
  assert.ok(!readFileSync(path,"utf8").includes(name));
  writeFileSync(path,"{}");
  assert.equal(report().rows.filter(row=>row.section==="scenarios" && row.claim.endsWith("passed")).length,1);
});

test("first approval and plan diff warn about omissions without changing consent", async t => {
  const { featureSettings } = await import("./helpers/feature-fixture.mjs");
  const { execFileSync, spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const { root, f, dir } = featureFixture(t);
  const canonical = join(root, "openspec/specs/auth");
  const delta = join(root, "openspec/changes/demo/specs/auth");
  for (const folder of [canonical,delta]) mkdirSync(folder,{recursive:true});
  writeFileSync(join(canonical,"spec.md"),"### Requirement: Login\n#### Scenario: Reject\n#### Scenario: Revoked\n");
  writeFileSync(join(delta,"spec.md"),"## MODIFIED Requirements\n### Requirement: Login\n#### Scenario: Reject\n");
  git(root,"add",".");
  git(root,"commit","-m","Omit scenario");
  f.start("demo");
  const settings = join(dir,"settings.json");
  writeFileSync(settings,JSON.stringify(featureSettings));
  const cli = fileURLToPath(new URL("../bin/openspec-runner.js",import.meta.url));
  const args = [cli,"feature","approve","demo","--file",settings,"--dry-run","--json"];
  const preview = JSON.parse(execFileSync(process.execPath,args,{cwd:root,encoding:"utf8"}));
  assert.equal(preview.token,f.planPreview("demo",featureSettings).token);
  const diff = spawnSync(process.execPath,[cli,"plan","diff","demo","--json"],{cwd:root,encoding:"utf8"});
  assert.equal(diff.status,1);
  for (const item of [preview,JSON.parse(diff.stdout)]) {
    assert.equal(item.scenarioReview[0].findings[0].kind,"omitted");
    assert.equal(item.scenarioReview[0].findings[0].scenario,"Revoked");
  }
  await f.approve("demo",featureSettings,preview.token);
  assert.equal(f.read("demo").approval.scenarioReview,undefined);
});
