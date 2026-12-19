import test from "node:test";
import { standardSessionTest } from "./helpers/native-support.mjs";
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
  assert.throws(() => workflow.localApply(owner, f.r, "demo", "next", true), /active worker/i);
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
standardSessionTest(import.meta.url, "Store assignment waits for portable coordinator consent before import", async t => {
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

import { Runner } from "../dist/runner.js";
test("two local workers release completion only after both integrations", async t => {
  const f = setup(t);
  writeFileSync(join(f.root, "openspec/changes/demo/tasks.md"), "- [ ] 1.1 One\n- [ ] 1.2 Two\n");
  writeFileSync(join(f.root, "openspec/changes/demo/execution.yaml"),
    'version: 2\ntasks:\n  "1.1": {parallel: true}\n  "1.2": {parallel: true}\n');
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Parallel tasks");
  await f.approve();
  const owner = localOwner(f.root, "demo");
  const preview = workflow.localApply(owner, f.r, "demo", "parallel", true);
  const gate = workflow.localApply(owner, f.r, "demo", "parallel", true, preview.token);
  const event = { key: gate.key, revision: 0, actor: "alice", from: "offered", to: "declined" };
  appendAction(owner, event, previewAction(owner, event));
  const workers = await Promise.all(["1.1", "1.2"].map(task => f.r.launch("demo", [task])));
  for (const [a] of workers) {
    const worker = new Runner(a.path), session = "test-" + a.task.replace(".", "-");
    worker.begin("demo", a.task, a.id, session);
    writeFileSync(join(a.path, a.task), "implemented\n");
    git(a.path, "add", "."); git(a.path, "commit", "-m", "Implement");
    worker.report("demo", a.task, a.id, {attempt:a.id, task:a.task, session, outcome:"completed",
      commit:git(a.path,"rev-parse","HEAD"), summary:"Implemented", verification:["Checked"]});
    const state = f.r.read("demo");
    state.attempts.find(entry => entry.id === a.id).worker = {token:"test", exitedAt:"now", exitCode:0, log:"test.log"};
    f.r.save(state);
    f.r.integrate("demo", [a.task]);
    const [{queue}] = histories(owner);
    assert.equal(queue.actions.filter(a => a.key.hook === "change.apply.before").length, 1);
    assert.equal(pending(queue)?.key.hook, a.task === "1.1" ? undefined : "change.apply.completed");
  }
  const [{ queue }] = histories(owner);
  assert.throws(() => f.f.jobPreview("demo", "review"), /Pending lifecycle/);
  const after = { ...event, key: pending(queue).key, revision: queue.revision };
  appendAction(owner, after, previewAction(owner, after));
  await f.review();
  assert.ok(f.f.finalPreview("demo").token);
});

import { deliveredStoreFixture } from "./helpers/store-coordination-fixture.mjs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
test("status derives a lost completion from canonical acceptance without replaying acceptance", async t => {
  const f = await deliveredStoreFixture(t, ["api"], {
    prepare(f) { f.write("components/api/openspec/config.yaml", "schema: spec-driven\nlifecycle: {}\n"); },
    execute({cwd,args}) {
      if (args[0] === "status") return JSON.stringify({schemaName:"spec-driven",root:{source:"nearest",path:cwd},planningHome:{root:cwd},changeRoot:"openspec/changes/demo",artifactPaths:{},artifacts:[{id:"tasks",outputPath:"tasks.md"}]});
      if (args[0] === "doctor") return '{"references":[]}';
      if (args[0] === "instructions") return JSON.stringify({state:"all_done",schemaName:"spec-driven",root:{path:cwd},
        lifecycle:args[1] === "apply" ? { handling:"agent", before:[], completed:[action] } : undefined });
      return '{"valid":true}';
    },
  });
  const head = f.head();
  const [missing] = f.c.status().lifecycleRecovery;
  assert.equal(f.head(), head);
  const cli = fileURLToPath(new URL("../bin/openspec-runner.js", import.meta.url));
  const advance = (...args) => JSON.parse(execFileSync(process.execPath, [cli, "lifecycle", "advance", "shared",
    "--store", f.storeRoot, "--expected-head", head, "--feature", "product", "--operation", missing.operationId, "--json", ...args]));
  const preview = advance("--dry-run");
  assert.equal(f.head(), head);
  assert.equal(advance("--confirm", preview.token).key.hook, "change.apply.completed");
  assert.equal(f.c.status().lifecycleRecovery, undefined);
  assert.equal(f.c.status().lifecycle.length, 1);
});
