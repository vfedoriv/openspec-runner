import { prepareImport } from "../dist/migration-plan.js";
import { resolveScope } from "../dist/migration-selection.js";
import { advanceJournal, openIntent, readMigrationJournal, verifiedCommitMetadata } from "../dist/migration-journal.js";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { hostname } from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import { migrationFixture } from "./helpers/migration-fixture.mjs";
import { recoverOperation } from "../dist/migration-recover.js";
for (const stage of ["intent", "built", "publishing", "ref_created", "published", "completed"]) {
  test(`reconcile interruption at ${stage}`, t => {
    const f = migrationFixture(t, ["a"]);
    const operation = f.interrupt(stage);
    const args = { ...f.lookup, operation };
    const preview = recoverOperation({ ...args, dryRun: true });
    if (stage === "publishing") {
      assert.equal(preview.token, undefined);
      assert.equal(preview.state, "recovery_required");
      return;
    }
    assert.ok(preview.token, JSON.stringify(preview));
    const result = recoverOperation({ ...args, confirm: preview.token });
    assert.equal(result.state, "import_prepared", JSON.stringify(result));
    assert.ok(f.git(f.store, "show-ref").includes("migration/initial-import/import"));
    assert.equal(recoverOperation({ ...args, confirm: preview.token }).effects.length, 0);
  });
}
test("a crash after ref creation needs no second commit", t => {
  const f = migrationFixture(t, ["a"]);
  const operation = f.interrupt("ref_created");
  const before = f.git(f.store, "show-ref");
  const args = { ...f.lookup, operation };
  const preview = recoverOperation({ ...args, dryRun: true });
  assert.ok(preview.token);
  recoverOperation({ ...args, confirm: preview.token });
  assert.equal(f.git(f.store, "show-ref"), before);
});
test("safe prepublication abandonment preserves closed evidence", t => {
 const f = migrationFixture(t, ["a"]), operation = f.interrupt("intent");
 const args = {...f.lookup, operation, abandon: true};
 const p = recoverOperation({...args, dryRun:true});
 assert.ok(p.token);
 assert.equal(recoverOperation({...args,confirm:p.token}).state,"abandoned");
 assert.equal(recoverOperation({...f.lookup,operation,dryRun:true}).token,undefined);
});
test("moved refs and drift never authorize repair", t => {
 const f = migrationFixture(t,["a"]), operation=f.interrupt("ref_created");
 f.rewriteRef("refs/heads/migration/initial-import/import", {"extra":"changed"});
 assert.equal(recoverOperation({...f.lookup,operation,dryRun:true}).token,undefined);
});
test("changed source invalidates prepublication recovery", t => {
 const f = migrationFixture(t,["a"]), operation=f.interrupt("built");
 f.commit(f.roots.a,{"openspec/specs/a.md":"drift"});
 assert.equal(recoverOperation({...f.lookup,operation,dryRun:true}).token,undefined);
});
test("confirmation binds journal generation and specific abandonment", t => {
 const f=migrationFixture(t,["a"]), operation=f.interrupt("intent"), args={...f.lookup,operation};
 const preview=recoverOperation({...args,dryRun:true});
 assert.equal(recoverOperation({...args,abandon:true,confirm:preview.token}).state,"recovery_required");
 assert.equal(recoverOperation({...args,dryRun:true,confirm:preview.token}).token,undefined);
 const abandon=recoverOperation({...args,abandon:true,dryRun:true});
 assert.equal(recoverOperation({...args,abandon:true,confirm:abandon.token}).state,"abandoned");
 assert.equal(recoverOperation({...args,confirm:preview.token}).state,"recovery_required");
});
test("uncertain publication cannot be abandoned",t=>{
 const f=migrationFixture(t,["a"]),operation=f.interrupt("publishing");
 assert.equal(recoverOperation({...f.lookup,operation,abandon:true,dryRun:true}).token,undefined);
});
test("live publisher blocks recovery preview",t=>{
 const f=migrationFixture(t,["a"]),operation=f.interrupt("intent");
 const common=f.git(f.store,"rev-parse","--git-common-dir");
 // This is an unrelated live runner lock; recovery never steals or removes it.
 writeFileSync(join(f.store,common,"openspec-runner","lock.json"),JSON.stringify({pid:process.pid,host:hostname()}));
 assert.equal(recoverOperation({...f.lookup,operation,dryRun:true}).token,undefined);
});
test("definitive rejection permits confirmed resume",t=>{
 const f=migrationFixture(t,["a"]),operation=f.interrupt("publishing");
 const checkout=prepareImport(f.input).candidate.target;
 const journal=readMigrationJournal(checkout,f.selection.id,operation);
 advanceJournal(journal,{...journal,generation:journal.generation+1,stage:"rejected",observations:[...journal.observations,{
  at:new Date().toISOString(),stage:"rejected",outcome:"rejected",ref:null,commit:null,detail:"Definitive transaction rejection fixture",
 }]});
 const args={...f.lookup,operation},preview=recoverOperation({...args,dryRun:true});
 assert.ok(preview.token,JSON.stringify(preview));
 assert.equal(recoverOperation({...args,confirm:preview.token}).state,"import_prepared");
});
test("superseding work prevents recovery of old intent",t=>{
 const f=migrationFixture(t,["a"]),operation=f.interrupt("intent");
 f.commit(f.roots.a,{"openspec/specs/new.md":"new source generation"});
 const preview=prepareImport(f.input),candidate=preview.candidate;
 // Reproduce another immutable operation only to record a distinct, superseding intent.
 const scope=resolveScope(f.input);
 candidate.findings=[];
 candidate.guardScope=scope;
 openIntent(scope.store,candidate,verifiedCommitMetadata(scope.store,"Superseding fixture intent"));
 assert.equal(recoverOperation({...f.lookup,operation,dryRun:true}).token,undefined);
});
test("retained reflog publication evidence prevents abandonment", t => {
  const f = migrationFixture(t, ["a"]);
  const operation = f.interrupt("built");
  const checkout = prepareImport(f.input).candidate.target;
  const journal = readMigrationJournal(checkout, f.selection.id, operation);
  const args = { ...f.lookup, operation, abandon: true };
  const approvedPreview = recoverOperation({ ...args, dryRun: true });
  assert.ok(approvedPreview.token);
  const ref = "refs/heads/temporary-review";
  f.git(f.store, "update-ref", "--create-reflog", ref, journal.commit);
  f.git(f.store, "update-ref", ref, journal.parent, journal.commit);
  assert.ok(f.git(f.store, "reflog", "show", "--format=%H", ref).includes(journal.commit));
  const preview = recoverOperation({ ...args, dryRun: true });
  assert.equal(preview.token, undefined);
  assert.equal(preview.state, "recovery_required");
  assert.equal(recoverOperation({ ...args, confirm: approvedPreview.token }).state, "recovery_required");
});
