import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { featureFixture } from "./helpers/feature-fixture.mjs";
import { git } from "../dist/system.js";
import { localOwner, appendAction, previewAction, histories } from "../dist/lifecycle-journal.js";
import { pending } from "../dist/lifecycle-actions.js";
import * as workflow from "../dist/lifecycle-workflow.js";

const action = { id: "check", mode: "suggest", title: "Check", instructions: "PRIVATE" };
function setup(t, done = false) {
  const f = featureFixture(t, { unchecked: !done });
  writeFileSync(join(f.root, "openspec/config.yaml"), "schema: spec-driven\nlifecycle: {}\n");
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Configure lifecycle");
  f.control({ state: done ? "all_done" : "ready", lifecycle: { apply: { handling: "agent", before: [action], completed: [action] } } });
  return f;
}
test("parallel batches and retries share an approved Apply start", async t => {
  const f = setup(t);
  await f.approve();
  const owner = localOwner(f.root, "demo");
  const preview = workflow.localApply(owner, f.r, "demo", "first", true);
  assert.deepEqual(histories(owner), []);
  assert.equal(workflow.localApply(owner, f.r, "demo", "first", true, preview.token).status, "pending");
  await assert.rejects(f.r.launch("demo", ["1.1"]), /lifecycle/);
  assert.equal(f.r.read("demo").attempts.length, 0);
  const [{ queue }] = histories(owner);
  const event = { key: pending(queue).key, revision: 0, actor: "alice", from: "offered", to: "declined" };
  appendAction(owner, event, previewAction(owner, event));
  const batch = await f.r.launch("demo", ["1.1"]);
  assert.ok(!JSON.stringify(batch).includes("PRIVATE"));
  assert.equal(histories(owner).length, 1);
  assert.equal(f.f.status("demo").lifecycle.operationId, "first");
});
test("all_done uses completion only and blocked starts leave no receipts", t => {
  const f = setup(t, true), owner = localOwner(f.root, "demo");
  f.control({state:"blocked"});
  assert.throws(() => workflow.localApply(owner, f.r, "demo", "done", true), /not ready/);
  assert.deepEqual(histories(owner), []);
  f.control({state:"all_done"});
  const preview = workflow.localApply(owner, f.r, "demo", "done", true);
  assert.equal(workflow.localApply(owner, f.r, "demo", "done", true, preview.token).key.hook, "change.apply.completed");
});

import { storeFeatureFixture } from "./helpers/store-feature-fixture.mjs";
import { sharedOwner } from "../dist/lifecycle-journal.js";
test("Store assignment waits for portable coordinator consent before import", async t => {
  const f = await storeFeatureFixture(t, "codex", {
    prepare(f) { f.write("components/api/openspec/config.yaml", "schema: spec-driven\nlifecycle: {}\n"); },
    execute({cwd,args}) {
      if (args[0] === "status") return JSON.stringify({schemaName:"spec-driven",root:{source:"nearest",path:cwd},planningHome:{root:cwd},changeRoot:"openspec/changes/demo",artifactPaths:{},artifacts:[{id:"tasks",outputPath:"tasks.md"}]});
      if (args[0] === "doctor") return '{"references":[]}';
      if (args[0] === "instructions") return JSON.stringify({state:"ready",schemaName:"spec-driven",root:{path:cwd},
        lifecycle:args[1] === "apply" ? { handling:"agent", before:[action], completed:[action] } : undefined });
      return '{"valid":true}';
    },
    assign(c, assign) {
      assert.throws(assign, /Pending lifecycle/);
      assert.equal(c.status().components.api.assignmentId, undefined);
      const owner = sharedOwner(c.store, c.snapshot().head);
      const [{queue}] = histories(owner);
      const event = { key: pending(queue).key, revision: 0, actor: "alice", from: "offered", to: "declined" };
      appendAction(owner, event, previewAction(owner, event));
      assign();
    },
  });
  assert.equal(f.preview.lifecycle.length, 1);
  assert.equal(histories(sharedOwner(f.coordinator.store, f.head()))[0].queue.actions.length, 1);
});
