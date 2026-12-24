import test from "node:test";
import assert from "node:assert/strict";
import { migrationFixture } from "./helpers/migration-fixture.mjs";
import { prepareCleanup, finalizeComponent, verifyCleanupCandidate } from "../dist/migration-cleanup.js";
import { publishCandidate } from "../dist/migration-publish.js";
import { recoverOperation } from "../dist/migration-recover.js";

test("cleanup targets one reviewed component without changing its checkout", t => {
  const f = migrationFixture(t, ["lib", "docs", "jobs"]);
  f.importAndDeliver();
  const args = {...f.lookup, component: "docs"};
  const preview = prepareCleanup(args);
  assert.ok(preview.token, JSON.stringify(preview.findings));
  const tip = f.git(f.roots.docs, "rev-parse", "HEAD");
  assert.equal(finalizeComponent({...args, confirm: prepareCleanup({...f.lookup, component:"lib"}).token}).state, "blocked");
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
  assert.equal(prepareCleanup(args).token,undefined);
  f.commit(f.roots.docs,{"AGENTS.md":"# Restored\n", "openspec/specs/docs.md":"# Changed\n"});
  assert.equal(prepareCleanup(args).token,undefined);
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
