import test from "node:test";
import assert from "node:assert/strict";
import { migrationFixture } from "./helpers/migration-fixture.mjs";
import { prepareCleanup, finalizeComponent, verifyCleanupCandidate } from "../dist/migration-cleanup.js";
import { publishCandidate } from "../dist/migration-publish.js";
import { prepareImport } from "../dist/migration-plan.js";
import { recoverOperation } from "../dist/migration-recover.js";

test("cleanup targets one reviewed component without changing its checkout", t => {
  const f = migrationFixture(t, ["lib", "docs", "jobs"]);
  f.importAndDeliver();
  const args = {...f.lookup, component: "docs"};
  const preview = prepareCleanup(args);
  assert.ok(preview.token, JSON.stringify(preview.findings));
  const tip = f.git(f.roots.docs, "rev-parse", "HEAD");
  assertRejectedWithoutMutation(f, args, prepareCleanup({...f.lookup, component:"lib"}).token);
  const r = finalizeComponent({...args, confirm:preview.token});
  assert.equal(r.state, "cleanup_prepared", JSON.stringify(r));
  assert.equal(f.git(f.roots.docs, "rev-parse", "HEAD"), tip);
  assert.equal(f.git(f.roots.docs, "ls-tree", "-r", "--name-only", preview.candidate.expectedAbsentRef, "openspec"), "");
});

test("cleanup recovers exact ref publication without repeating its write", t => {
  const f = migrationFixture(t, ["docs"]); f.importAndDeliver();
  const args = {...f.lookup, component:"docs"};
  const p = prepareCleanup(args);
  const r = publishCandidate({scope:p.candidate.guardScope, confirm:p.token, preview:()=>prepareCleanup(args), validate:verifyCleanupCandidate,
    stage(stage) { if(stage === "ref_created") throw new Error("crash"); }});
  assert.equal(r.state,"recovery_required");
  const recovery = {...args, operation:r.operationId};
  const preview = recoverOperation({...recovery,dryRun:true});
  assert.ok(preview.token, JSON.stringify(preview));
  assert.equal(recoverOperation({...recovery,confirm:preview.token}).state,"cleanup_prepared");
});

test("cleanup preserves guidance bytes and rejects changed planning and malformed markers", t => {
  const f = migrationFixture(t, ["docs"]);
  f.git(f.roots.docs,"config","core.autocrlf","false");
  f.commit(f.roots.docs, {"AGENTS.md":"# 안내\r\n\r\nUnmanaged text.\r\n", "README.md":"OpenSpec instructions.\r\n"});
  f.importAndDeliver();
  const args = {...f.lookup,component:"docs"};
  const preview = prepareCleanup(args);
  assert.ok(preview.token,JSON.stringify(preview.findings));
  const guidance = preview.candidate.edits.find(edit=>edit.path==="AGENTS.md").after.bytes.toString();
  assert.ok(guidance.startsWith("# 안내\r\n\r\nUnmanaged text.\r\n"));
  assert.ok(!/(?<!\r)\n/.test(guidance));
  f.commit(f.roots.docs,{"AGENTS.md":"<!-- openspec-runner:migration -->\n"});
  assertRejectedWithoutMutation(f, args, preview.token, /malformed migration markers/);
  f.commit(f.roots.docs,{"AGENTS.md":"# Restored\n", "openspec/specs/docs.md":"# Changed\n"});
  assertRejectedWithoutMutation(f, args, preview.token, /exactly the approved source planning tree/);
});

test("cleanup supersession retains the earlier undelivered review", t => {
  const f = migrationFixture(t,["docs"]); f.importAndDeliver();
  const args = {...f.lookup,component:"docs"};
  const first = prepareCleanup(args);
  assert.equal(finalizeComponent({...args,confirm:first.token}).state,"cleanup_prepared");
  assert.equal(prepareCleanup(args).token,first.token);
  const next = prepareCleanup({...args,supersede:first.candidate.operationId});
  assert.ok(next.token,JSON.stringify(next.findings));
  assert.notEqual(next.candidate.operationId,first.candidate.operationId);
  assert.equal(finalizeComponent({...args,supersede:first.candidate.operationId,confirm:next.token}).state,"cleanup_prepared");
  assert.ok(f.git(f.roots.docs,"rev-parse",first.candidate.expectedAbsentRef));
});


function assertRejectedWithoutMutation(f, args, confirm, expectedMessage) {
  const before = f.observe();
  const preview = prepareCleanup(args);
  if (expectedMessage) {
    assert.equal(preview.token, undefined);
    assert.ok(preview.findings.some(finding => expectedMessage.test(finding.remediation)), JSON.stringify(preview.findings));
  }
  const result = finalizeComponent({...args, confirm});
  assert.equal(result.state, "blocked", JSON.stringify(result));
  assert.deepEqual(result.effects, []);
  assert.deepEqual(f.observe(), before, "rejected cleanup must preserve refs, journals, index and working files");
}

test("an import approval never authorizes source cleanup", t => {
  const f = migrationFixture(t, ["docs"]);
  const imported = prepareImport(f.input);
  assert.ok(imported.token);
  f.importAndDeliver();
  const args = {...f.lookup, component: "docs"};
  assert.ok(prepareCleanup(args).token);
  assertRejectedWithoutMutation(f, args, imported.token);
  assert.equal(f.git(f.roots.docs, "for-each-ref", "--format=%(refname)", "refs/heads/migration"), "");
});

test("a checkbox changed after import blocks cleanup without changing the checkout", t => {
  const f = migrationFixture(t, ["docs"]);
  const tasks = "openspec/changes/review/tasks.md";
  f.commit(f.roots.docs, {[tasks]: "# Tasks\n\n- [ ] 1. Review source transition\n"});
  f.importAndDeliver();
  const args = {...f.lookup, component: "docs"};
  const approved = prepareCleanup(args);
  assert.ok(approved.token, JSON.stringify(approved.findings));
  f.commit(f.roots.docs, {[tasks]: "# Tasks\n\n- [x] 1. Review source transition\n"});
  assertRejectedWithoutMutation(f, args, approved.token, /exactly the approved source planning tree/);
  assert.equal(f.git(f.roots.docs, "for-each-ref", "--format=%(refname)", "refs/heads/migration"), "");
});

test("an occupied cleanup review ref cannot be overwritten", t => {
  const f = migrationFixture(t, ["docs"]);
  f.importAndDeliver();
  const args = {...f.lookup, component: "docs"};
  const approved = prepareCleanup(args);
  assert.ok(approved.token);
  const head = f.git(f.roots.docs, "rev-parse", "HEAD");
  f.git(f.roots.docs, "update-ref", approved.candidate.expectedAbsentRef, head);
  assertRejectedWithoutMutation(f, args, approved.token, /review branch is occupied/);
  assert.equal(f.git(f.roots.docs, "rev-parse", approved.candidate.expectedAbsentRef), head);
});

test("tracked runtime outside inventoried planning blocks cleanup without publication", t => {
  const f = migrationFixture(t, ["docs"]);
  f.importAndDeliver();
  const args = {...f.lookup, component: "docs"};
  const approved = prepareCleanup(args);
  assert.ok(approved.token);
  f.commit(f.roots.docs, {".openspec-runner/retained-state.json": "{\"state\":\"retained\"}\n"});
  assertRejectedWithoutMutation(f, args, approved.token, /tracked runner runtime/);
  assert.equal(f.git(f.roots.docs, "for-each-ref", "--format=%(refname)", "refs/heads/migration"), "");
});
