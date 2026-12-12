import test from "node:test";
import assert from "node:assert/strict";
import { featureFixture, git } from "./helpers/feature-fixture.mjs";
import { getHarness } from "../dist/harnesses/registry.js";
for (const action of ["preview", "launch"]) test(`role ${action} rejects changes during provider preflight before allocation`, async t => {
  const fixture = featureFixture(t);
  await fixture.approve();
  const harness = getHarness("codex"), capabilities = harness.capabilities, models = harness.models;
  t.after(() => { harness.capabilities = capabilities; harness.models = models; });
  const before = git(fixture.root, "worktree", "list", "--porcelain");
  harness.capabilities = async () => {
    const state = fixture.f.read("demo");
    state.approval.token = "renewed-during-preflight";
    fixture.f.save(state);
    return { harness: "codex", supported: true, features: { effort: true } };
  };
  harness.models = async () => ({ status: "unavailable", exhaustive: false });
  await assert.rejects(action === "preview" ? fixture.f.verifiedJobPreview("demo", "review") : fixture.f.launch("demo", "review"), /changed|approval|head|base|reconcile/i);
  assert.equal(fixture.f.read("demo").jobs.length, 0);
  assert.equal(git(fixture.root, "worktree", "list", "--porcelain").split("\n").filter(line => line.startsWith("worktree ")).length,
    before.split("\n").filter(line => line.startsWith("worktree ")).length);
});
