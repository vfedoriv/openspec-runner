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

for (const mode of ["squash", "rebase"]) test(`rewritten ${mode} rejects documentation outside the reviewed managed edit`, async t => {
  const f = migrationFixture(t, ["x"]);
  f.commit(f.roots.x, { "README.md": "Original project prose mentioning openspec\n" });
  f.importAndDeliver();
  f.transition("x", mode);
  const message = f.git(f.roots.x, "show", "-s", "--format=%B", "HEAD");
  const fs = await import("node:fs");
  const path = await import("node:path");
  const readme = fs.readFileSync(path.join(f.roots.x, "README.md"), "utf8");
  f.commit(f.roots.x, { "README.md": readme.replace("Original project prose", "Arbitrary rewritten prose") });
  f.git(f.roots.x, "reset", "--soft", "HEAD~2");
  f.git(f.roots.x, "commit", "-m", message);
  assert.equal(f.delivery("x").state, "blocked");
});

test("final delivery check rejects Store drift after cleanup preparation", async t => {
  const { prepareCleanup, finalizeComponent } = await import("../dist/migration-cleanup.js");
  const { checkDeliveryReady } = await import("../dist/migration-delivery.js");
  const f = migrationFixture(t, ["x"]);
  f.importAndDeliver();
  const input = { ...f.lookup, component: "x" };
  const preview = prepareCleanup(input);
  assert.equal(finalizeComponent({ ...input, confirm: preview.token }).state, "cleanup_prepared");
  const checkout = (root, repository, branch) => ({root, repository, branch, common: f.git(root, "rev-parse", "--path-format=absolute", "--git-common-dir"), head: f.git(root, "rev-parse", "HEAD")});
  const source = checkout(f.roots.x, "source-x", "delivery-x");
  const ready = () => checkDeliveryReady(checkout(f.store, "store-repo", "main"), source, f.selection.id, "x", preview.candidate.expectedAbsentRef);
  assert.equal(ready().sourceRevision, source.head);
  assert.equal(ready().observation.state, "delivery_ready");
  const original = f.git(f.store, "show", "HEAD:components/x/openspec/specs/x.md") + "\n";
  f.commit(f.store, {"components/x/openspec/specs/x.md": "Advance after cleanup approval\n"});
  assert.throws(ready, /delivery check|freeze/i);
  f.commit(f.store, {"components/x/openspec/specs/x.md": original});
  assert.throws(ready, /freeze/i);
});


test("delivery rejects a syntactically valid substituted operation identity", t => {
  const f = migrationFixture(t, ["x"]);
  f.importAndDeliver();
  f.transition("x", "squash");
  const message = f.git(f.roots.x, "show", "-s", "--format=%B", "HEAD").replace(/^Migration-Operation: .+$/m, `Migration-Operation: ${"a".repeat(64)}`);
  f.git(f.roots.x, "commit", "--amend", "-m", message);
  assert.equal(f.delivery("x").state, "blocked");
});

test("preparation and delivery share CRLF guidance replacement and executable modes", t => {
  const f = migrationFixture(t, ["x"]);
  const prefix = "Keep surrounding project guidance\r\n";
  const suffix = "\r\nKeep the final paragraph\r\n";
  f.commit(f.roots.x, {".gitattributes": "AGENTS.md -text\n", "AGENTS.md": prefix + "<!-- openspec-runner:migration -->\r\nOld managed text\r\n<!-- /openspec-runner:migration -->" + suffix});
  f.chmod(f.roots.x, "AGENTS.md", 0o755);
  f.git(f.roots.x, "update-index", "--chmod=+x", "AGENTS.md");
  f.git(f.roots.x, "commit", "-m", "Preserve executable project guidance");
  f.importAndDeliver();
  f.transition("x", "squash");
  assert.equal(f.delivery("x").state, "transitioned");
  const text = f.git(f.roots.x, "show", "HEAD:AGENTS.md");
  assert.ok(text.startsWith(prefix));
  assert.ok(text.endsWith(suffix.trimEnd()));
  assert.match(f.git(f.roots.x, "ls-tree", "HEAD", "AGENTS.md"), /^100755 /);
});
