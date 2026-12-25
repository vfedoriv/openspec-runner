import test from "node:test";
import assert from "node:assert/strict";
import { migrationArgs, runDashboardMigration, validateMigrationResponse } from "../dist/dashboard-migration-transport.js";
const location = {store:"Team Store",map:"repos.json"};
test("dashboard cleanup preview explicitly targets one component", () => {
  const args = migrationArgs(location,{action:"finalize",id:"batch",component:"docs",dryRun:true});
  assert.deepEqual(args.slice(0,4),["store","migrate","finalize","batch"]);
  assert.equal(args[args.indexOf("--component")+1],"docs");
  assert.ok(args.includes("--dry-run") && !args.includes("--confirm"));
  assert.equal(args[args.indexOf("--store")+1],"Team Store");
});
test("typed transport rejects action mismatch and preserves full membership", () => {
  const request={action:"status",id:"batch",component:"docs"};
  const result={version:1,action:"status",migrationId:"batch",state:"unassessed",components:{},findings:[],nextActions:[],observedHeads:{},effects:[],scope:["docs"],verifiedComponentIds:[]};
  assert.deepEqual(validateMigrationResponse(JSON.stringify(result),"",request),result);
  assert.throws(()=>validateMigrationResponse(JSON.stringify({...result,action:"verify"}),"",request),/action/);
  assert.throws(()=>validateMigrationResponse(JSON.stringify({...result,scope:["other"]}),"",request),/scope/);
  assert.throws(()=>validateMigrationResponse(JSON.stringify(result),"Output truncated",request),/CLI/);
  assert.throws(()=>validateMigrationResponse('{',"",request),/incomplete/);
  assert.throws(()=>validateMigrationResponse('x'.repeat(1048577),"",request),/CLI/);
});
test("scoped review-ref and exact action flags are enforced",()=>{
  assert.ok(migrationArgs(location,{action:"verify",id:"batch",component:"docs",reviewRef:"refs/heads/review"}).includes("--review-ref"));
  assert.throws(()=>migrationArgs(location,{action:"status",id:"batch",confirm:"pasted"}),/option/);
  assert.throws(()=>migrationArgs(location,{action:"verify",id:"batch",reviewRef:"refs/heads/review"}),/component/);
});
test("abort and unobserved cross-component confirmation cannot launch writes",async()=>{
  const controller=new AbortController();controller.abort();
  await assert.rejects(runDashboardMigration(location,{action:"status",id:"batch"},controller.signal),/cancelled/);
  await assert.rejects(runDashboardMigration(location,{action:"finalize",id:"batch",component:"other",confirm:"pasted"},new AbortController().signal),/preview/);
});

import { migrationFixture } from "./helpers/migration-fixture.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
test("bundled CLI transport preserves declared IDs and pairs import with original selection",async t=>{
  const f=migrationFixture(t,["docs","api"]);
  const loc={store:f.store,map:f.mapPath};
  const signal=new AbortController().signal;
  const preview=await runDashboardMigration(loc,{action:"plan",file:f.file},signal);
  assert.deepEqual(Object.keys(preview.components).sort(),["api","docs"]);
  assert.ok(preview.token);
  await assert.rejects(runDashboardMigration(loc,{action:"finalize",id:preview.migrationId,component:"api",confirm:preview.token},signal),/preview/);
  const result=await runDashboardMigration(loc,{action:"import",file:f.file,confirm:preview.token},signal);
  assert.equal(result.state,"import_prepared");
  await assert.rejects(runDashboardMigration(loc,{action:"import",file:f.file,confirm:preview.token},signal),/preview/);
});
test("nonzero diagnostic JSON remains a structured blocked preview",async t=>{
  const f=migrationFixture(t,["docs"]);
  writeFileSync(join(f.roots.docs,"openspec","specs","docs.md"),"uncommitted drift\n");
  const result=await runDashboardMigration({store:f.store,map:f.mapPath},{action:"plan",file:f.file},new AbortController().signal);
  assert.equal(result.state,"blocked");
  assert.ok(result.findings.some(finding=>finding.severity==="blocker"));
});

test("closed response validation rejects unknown fields and malformed nested values",()=>{
  const request={action:"status",id:"batch"};
  const result={version:1,action:"status",migrationId:"batch",state:"unassessed",components:{},findings:[],nextActions:[],observedHeads:{},effects:[],scope:[],verifiedComponentIds:[]};
  for (const patch of [
    {state:"unsupported"}, {extra:true}, {findings:[null]},
    {components:{docs:{componentId:"docs",repository:"repo",branch:"main",state:"unsupported",observedRevisions:{},findings:[],nextActions:[]}}},
    {findings:[{code:"x",severity:"unknown",phase:"x",scope:"x",remediation:"x"}]},
    {effects:[{repository:"x",branch:"main",head:"abc",privatePath:"secret"}]},
    {preview:{files:[],diffs:[],observations:[],candidate:{}}},
    {preview:{files:[],diffs:[],observations:[],evidence:{complete:true,inventories:{},inventoryDigests:{},totals:{specs:0,active:0,archived:0,trackedFiles:0},unscannedScopes:[{component:"docs",scope:"unknown"}]}}},
  ]) assert.throws(()=>validateMigrationResponse(JSON.stringify({...result,...patch}),"",request),/closed envelope/);
});

test("lost cleanup output requires observation of the original component",async t=>{
  const f=migrationFixture(t,["aa","bb"]);
  f.importAndDeliver();
  const loc={store:f.store,map:f.mapPath};
  const signal=new AbortController().signal;
  const first={action:"finalize",id:f.selection.id,component:"aa",dryRun:true};
  const preview=await runDashboardMigration(loc,first,signal);
  assert.ok(preview.token);
  const controller=new AbortController();
  const mutation=runDashboardMigration(loc,{action:"finalize",id:f.selection.id,component:"aa",confirm:preview.token},controller.signal);
  controller.abort();
  await assert.rejects(mutation,/outcome is unknown/);
  const second={action:"finalize",id:f.selection.id,component:"bb",dryRun:true};
  const peer=await runDashboardMigration(loc,second,signal);
  assert.ok(peer.token);
  await runDashboardMigration(loc,{action:"status",id:f.selection.id,component:"bb"},signal);
  await assert.rejects(runDashboardMigration(loc,{action:"finalize",id:f.selection.id,component:"bb",confirm:peer.token},signal),/Previous confirmation outcome is unknown/);
  await assert.rejects(runDashboardMigration(loc,{action:"status",id:"unrelated"},signal));
  await assert.rejects(runDashboardMigration(loc,{action:"finalize",id:f.selection.id,component:"bb",confirm:peer.token},signal),/Previous confirmation outcome is unknown/);
  await runDashboardMigration(loc,{action:"status",id:f.selection.id,component:"aa"},signal);
  const refreshed=await runDashboardMigration(loc,second,signal);
  const completed=await runDashboardMigration(loc,{action:"finalize",id:f.selection.id,component:"bb",confirm:refreshed.token},signal);
  assert.equal(completed.state,"cleanup_prepared");
});

test("an unfinished confirmation blocks writes from a reopened panel", async t => {
  const f = migrationFixture(t, ["aa", "bb"]);
  f.importAndDeliver();
  const loc = { store: f.store, map: f.mapPath }, signal = new AbortController().signal;
  const preview = await runDashboardMigration(loc, { action: "finalize", id: f.selection.id, component: "aa", dryRun: true }, signal);
  const peer = await runDashboardMigration(loc, { action: "finalize", id: f.selection.id, component: "bb", dryRun: true }, signal);
  const controller = new AbortController();
  const mutation = runDashboardMigration(loc, { action: "finalize", id: f.selection.id, component: "aa", confirm: preview.token }, controller.signal);
  const lost = assert.rejects(mutation, /outcome is unknown/);
  controller.abort();
  await assert.rejects(runDashboardMigration(loc, { action: "finalize", id: f.selection.id, component: "bb", confirm: peer.token }, signal), /confirmation is still in flight/);
  await lost;
  await assert.rejects(runDashboardMigration(loc, { action: "finalize", id: f.selection.id, component: "bb", confirm: peer.token }, signal), /Previous confirmation outcome is unknown/);
  await runDashboardMigration(loc, { action: "status", id: f.selection.id, component: "aa" }, signal);
  const refreshed = await runDashboardMigration(loc, { action: "finalize", id: f.selection.id, component: "bb", dryRun: true }, signal);
  assert.equal((await runDashboardMigration(loc, { action: "finalize", id: f.selection.id, component: "bb", confirm: refreshed.token }, signal)).state, "cleanup_prepared");
});
