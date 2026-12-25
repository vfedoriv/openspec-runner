import test from "node:test";
import assert from "node:assert/strict";
import { migrationFixture } from "./helpers/migration-fixture.mjs";

test("post-cleanup planning writes cannot be hidden by deleting them", t => {
  const f = migrationFixture(t, ["x"]);
  f.importAndDeliver();
  f.transition("x", "merge");
  assert.equal(f.delivery("x").state, "transitioned");
  f.commit(f.roots.x, {"openspec/tmp.md": "tmp"});
  f.commit(f.roots.x, {"openspec/tmp.md": null});
  assert.ok(f.delivery("x").findings.some(x => x.code === "delivery_unproven"));
});

for (const mode of ["merge", "squash", "rebase"]) test(`delivery retains original parent evidence with ${mode}`, t => {
  const f = migrationFixture(t, ["x"]);
  f.importAndDeliver();
  const parent = f.git(f.roots.x, "rev-parse", "HEAD");
  f.transition("x", mode);
  const observation = f.delivery("x");
  assert.equal(observation.state, "transitioned", JSON.stringify(observation));
  assert.equal(observation.observedRevisions.originalParent, parent);
  f.commit(f.roots.x, {"AGENTS.md": "Manually reviewed guidance\n"});
  assert.equal(f.delivery("x").state, "transitioned");
  f.commit(f.store, {"components/x/openspec/specs/x.md": "Later planning edit\n"});
  const drift = f.delivery("x");
  assert.equal(drift.state, "transitioned", JSON.stringify(drift));
  assert.ok(drift.findings.some(item => item.code === "current_project_drift" && item.path));
});

for (const duplicate of [false, true]) test(`delivery rejects ${duplicate ? "duplicated" : "missing"} trailers`, t => {
  const f = migrationFixture(t, ["x"]);
  f.importAndDeliver();
  f.transition("x", "squash");
  const message = f.git(f.roots.x, "show", "-s", "--format=%B", "HEAD");
  f.git(f.roots.x, "commit", "--amend", "-m", duplicate ? `${message}\nMigration-Id: ${f.selection.id}` : message.replace(/^Migration-Parent:.*\n?/m, ""));
  assert.equal(f.delivery("x").state, "blocked");
});

test("a surviving superseded cleanup never grants delivery credit", t => {
  const f = migrationFixture(t, ["x"]);
  f.importAndDeliver();
  f.transition("x", "squash");
  const root = f.roots.x;
  const message = f.git(root, "show", "-s", "--format=%B", "HEAD");
  const operation = /^Migration-Operation: (.+)$/m.exec(message)[1];
  const revision = f.git(root, "commit-tree", "HEAD^{tree}", "-p", "HEAD^", "-m", `${message}\nMigration-Supersedes: ${operation}`);
  f.git(root, "update-ref", `refs/heads/migration/${f.selection.id}/new-review`, revision);
  assert.equal(f.delivery("x").state, "blocked");
});

test("pending components retain ongoing Store freeze checks", t => {
  const f = migrationFixture(t, ["x"]);
  f.importAndDeliver();
  assert.equal(f.delivery("x").state, "pending");
  f.commit(f.store, {"components/x/openspec/specs/x.md": "Unreviewed planning advance\n"});
  assert.equal(f.delivery("x").state, "blocked");
});
