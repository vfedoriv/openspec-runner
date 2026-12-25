import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { migrationFixture } from "./helpers/migration-fixture.mjs";
import { prepareImport } from "../dist/migration-plan.js";
import { verifyImport } from "../dist/migration-verify.js";

test("withdrawal ends exactly one component ownership interval", t => {
  const f = migrationFixture(t, ["one", "two"]);
  f.importAndDeliver();
  f.withdraw("one");
  assert.equal(f.owner("one").kind, "withdrawn");
  assert.equal(f.owner("two").kind, "active");
});
test("withdrawal evidence cannot be deleted and targets cannot disappear alone", t => {
  const f = migrationFixture(t, ["one"]);
  f.importAndDeliver();
  f.withdraw("one");
  f.commit(f.store, { "runner/migrations/initial-import/withdrawals/one.json": null });
  assert.equal(f.owner("one").kind, "blocked");
});
test("fresh import links the withdrawal and reproduces verification", t => {
  const f = migrationFixture(t, ["one"]);
  f.importAndDeliver();
  const withdrawn = f.withdraw("one");
  f.selection.id = "second-import";
  writeFileSync(f.file, JSON.stringify(f.selection));
  const preview = prepareImport(f.input);
  assert.equal(preview.evidence.inventories.one.priorWithdrawalDigest, withdrawn.digest);
  assert.ok(preview.token, JSON.stringify(preview.findings));
  f.importAndDeliver();
  assert.equal(f.owner("one").kind, "active");
  const proof = verifyImport({ ...f.lookup, id: "second-import" });
  assert.deepEqual(proof.findings.filter(f => f.severity === "blocker"), []);
  assert.deepEqual(proof.verifiedComponentIds, ["one"]);
});

test("changed restoration requires complete reconciliation", t => {
  const f = migrationFixture(t, ["one"]);
  f.importAndDeliver();
  f.commit(f.roots.one, { "openspec/specs/one.md": "Changed restored specification\n" });
  f.withdraw("one");
  f.selection.id = "retry";
  writeFileSync(f.file, JSON.stringify(f.selection));
  assert.equal(prepareImport(f.input).token, undefined);
});
test("missing receipts and unreviewed target deletions block reuse", t => {
  const f = migrationFixture(t, ["one"]);
  f.importAndDeliver();
  f.commit(f.store, { "runner/migrations/initial-import/import.json": null });
  assert.equal(f.owner("one").kind, "blocked");
});

test("fresh clone replays withdrawals without runtime files", async t => {
  const { migrationOwner } = await import("../dist/migration-ownership.js");
  const { join } = await import("node:path");
  const f = migrationFixture(t, ["one", "two"]);
  f.importAndDeliver();
  f.withdraw("one");
  const root = join(f.dir, "fresh clone");
  f.git(f.dir, "clone", "--no-local", f.store, root);
  const checkout = { root, common: join(root, ".git"), repository: "store-repo", branch: "main", head: f.git(root, "rev-parse", "HEAD") };
  assert.equal(migrationOwner(checkout, "one", "source-one").kind, "withdrawn");
  assert.equal(migrationOwner(checkout, "two", "source-two").kind, "active");
});

test("conflicting live receipts block component ownership", async t => {
  const { encodeReceipt } = await import("../dist/migration-evidence.js");
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const f = migrationFixture(t, ["one"]);
  f.importAndDeliver();
  const receipt = JSON.parse(readFileSync(join(f.store, "runner/migrations/initial-import/import.json"), "utf8"));
  receipt.migrationId = "conflict";
  f.commit(f.store, { "runner/migrations/conflict/import.json": encodeReceipt(receipt) });
  assert.equal(f.owner("one").kind, "blocked");
});

test("deleting targets without a reviewed withdrawal blocks reuse", t => {
  const f = migrationFixture(t, ["one"]);
  f.importAndDeliver();
  const paths = f.git(f.store, "ls-tree", "-r", "--name-only", "HEAD", "components/one").split("\n").filter(Boolean);
  f.commit(f.store, Object.fromEntries(paths.map(path => [path, null])));
  assert.equal(f.owner("one").kind, "blocked");
});

test("standalone withdrawal verification requires original inventory", async t => {
  const { verifyWithdrawal } = await import("../dist/migration-ownership.js");
  const f = migrationFixture(t, ["one"]);
  f.importAndDeliver();
  const { record } = f.withdraw("one");
  const source = { root: f.roots.one, repository: "source-one", head: record.restorationCommit };
  assert.equal(verifyWithdrawal(record, source)[0].severity, "blocker");
});

test("unquoted YAML component references prevent withdrawal", t => {
  const f = migrationFixture(t, ["one"]);
  f.importAndDeliver();
  f.commit(f.store, { "runner/features/live.yaml": "participants:\n  - one\n" });
  f.withdraw("one");
  assert.equal(f.owner("one").kind, "blocked");
});

test("source cleanup trailers block direct classification without receipt", async t => {
  const { migrationOwner } = await import("../dist/migration-ownership.js");
  const f = migrationFixture(t, ["one"]);
  f.git(f.roots.one, "commit", "--allow-empty", "-m", "Cleanup\n\nMigration-Component: one\nMigration-Receipt: missing");
  const clone = `${f.dir}/cleanup clone`;
  f.git(f.dir, "clone", "--no-local", f.roots.one, clone);
  const source = { root: clone, repository: "source-one", head: f.git(clone, "rev-parse", "HEAD") };
  const store = { root: f.store, repository: "store-repo", head: f.git(f.store, "rev-parse", "HEAD") };
  assert.equal(migrationOwner(store, "one", "source-one", source).kind, "blocked");
});
