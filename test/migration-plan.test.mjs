import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { migrationFixture } from "./helpers/migration-fixture.mjs";
import { encodeInventory, migrationDigest } from "../dist/migration-evidence.js";

const planArgs = (f) => ["store", "migrate", "plan", "--store", f.store,
  "--file", f.input.file, "--map", f.input.map, "--json"];

test("plan previews the entire selected group without effects", t => {
  const f = migrationFixture(t, ["reader", "docs", "core"]);
  for (const id of Object.keys(f.roots)) {
    f.commit(f.roots[id], { "openspec/changes/shared-name/proposal.md": `# Shared proposal\n\n${id}\n` });
  }
  const components = Object.fromEntries(["core", "docs", "reader"].map(id => [id, f.selection.components[id]]));
  writeFileSync(f.input.file, JSON.stringify({ ...f.selection, components }, null, 2) + "\n");
  const before = f.observe();

  const { exit, json, stderr } = f.cli(...planArgs(f));

  assert.equal(stderr, "");
  assert.equal(exit, 0);
  assert.equal(json.state, "planned");
  assert.deepEqual(Object.keys(json.components), ["core", "docs", "reader"]);
  assert.equal(Object.keys(json.components).length, 3);
  assert.ok(json.token);
  assert.equal(json.preview.evidence.complete, true);
  assert.deepEqual(Object.keys(json.preview.evidence.inventories), ["core", "docs", "reader"]);
  assert.deepEqual(Object.keys(json.preview.evidence.inventoryDigests), ["core", "docs", "reader"]);
  assert.deepEqual(json.preview.evidence.totals, { specs: 3, active: 3, archived: 0, trackedFiles: 6 });
  assert.equal(migrationDigest("inventory", json.preview.evidence.inventories.core), json.preview.evidence.inventoryDigests.core);
  assert.equal(migrationDigest("receipt", json.preview.evidence.receipt), json.receiptDigest);
  assert.equal(JSON.parse(encodeInventory(json.preview.evidence.inventories.core).toString("utf8")).componentId, "core");
  assert.throws(() => migrationDigest("inventory", { ...json.preview.evidence.inventories.core, extra: true }), /unknown or unsafe field/i);
  assert.match(json.receiptDigest, /^[a-f0-9]{64}$/);
  assert.match(json.preview.evidence.receipt.planDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(f.observe(), before);
  const copies = json.preview.files.filter(file => file.path.endsWith("/changes/shared-name/proposal.md"));
  assert.deepEqual(copies.map(file => file.path), [
    "components/core/openspec/changes/shared-name/proposal.md",
    "components/docs/openspec/changes/shared-name/proposal.md",
    "components/reader/openspec/changes/shared-name/proposal.md",
  ]);
  assert.ok(json.preview.files.some(file => file.path === "runner/migrations/initial-import/files/core.json"));
  assert.ok(json.preview.files.some(file => file.path === "runner/migrations/initial-import/import.json"));
  const human = f.cli(...planArgs(f).slice(0, -1));
  assert.equal(human.exit, 0);
  assert.equal(human.json, undefined);
  assert.match(human.stdout, /^Store migration plan:/);
  for (const field of ["version:", "action:", "migrationId:", "state:", "components:", "findings:", "nextActions:",
    "observedHeads:", "effects:", "scope:", "verifiedComponentIds:", "operationId:", "preview:", "token:",
    "receiptDigest:", "evidence:", "inventories:", "inventoryDigests:", "totals:", "receipt:", "unscannedScopes:"])
    assert.ok(human.stdout.includes(field), `human renderer omitted ${field}`);
  assert.ok(human.stdout.includes(json.token));
  assert.ok(human.stdout.includes("runner/migrations/initial-import/import.json"));
  assert.deepEqual(f.observe(), before);
});

test("a blocker in one selected source blocks the group and redacts its preview", t => {
  const f = migrationFixture(t, ["reader", "docs", "core"]);
  const secret = "ghp_1234567890abcdefghijklmnopqrstuvwxyz";
  f.commit(f.roots.docs, { "openspec/README.md": `# Docs\n\nAccess token: ${secret}\n` });
  const before = f.observe();

  const { exit, json, stderr } = f.cli(...planArgs(f));

  assert.equal(stderr, "");
  assert.equal(exit, 1);
  assert.equal(json.state, "blocked");
  assert.deepEqual(Object.keys(json.components), ["core", "docs", "reader"]);
  assert.deepEqual(Object.values(json.components).map(component => component.state), ["blocked", "blocked", "blocked"]);
  assert.ok(json.findings.some(item => item.component === "docs" && item.severity === "blocker"));
  assert.equal(json.token, undefined);
  assert.equal(json.preview.token, undefined);
  assert.equal(json.preview.evidence.complete, true);
  assert.ok(json.preview.evidence.inventories.docs.entries.length > 0);
  assert.ok(json.preview.diffs.some(diff => diff.path.endsWith("/README.md")));
  assert.ok(!JSON.stringify(json).includes(secret));
  const human = f.cli(...planArgs(f).slice(0, -1));
  assert.equal(human.exit, 1);
  assert.equal(human.json, undefined);
  assert.match(human.stdout, /Store migration plan: initial-import \(blocked\)/);
  assert.ok(!human.stdout.includes(secret));
  assert.deepEqual(f.observe(), before);
});

test("plan rejects flags belonging to mutation actions", t => {
  const f = migrationFixture(t, ["core"]);
  const before = f.observe();

  const { exit, json } = f.cli(...planArgs(f).slice(0, -1), "--confirm", "not-a-plan-token", "--json");

  assert.equal(exit, 1);
  assert.match(json.error, /store migrate plan/i);
  assert.deepEqual(f.observe(), before);
});

test("operation identity retains selected source and Store branch bindings", t => {
  const f = migrationFixture(t, ["core"]);
  const first = f.cli(...planArgs(f));
  assert.equal(first.exit, 0);
  assert.match(first.json.operationId, /^[a-f0-9]{64}$/);

  f.git(f.roots.core, "branch", "alternate-core");
  f.selection.components.core.branch = "alternate-core";
  writeFileSync(f.input.file, JSON.stringify(f.selection, null, 2) + "\n");
  const second = f.cli(...planArgs(f));

  assert.equal(second.exit, 0);
  assert.notEqual(second.json.operationId, first.json.operationId);

  f.git(f.store, "branch", "alternate-store");
  f.selection.store.branch = "alternate-store";
  writeFileSync(f.input.file, JSON.stringify(f.selection, null, 2) + "\n");
  const third = f.cli(...planArgs(f));

  assert.equal(third.exit, 0);
  assert.notEqual(third.json.operationId, second.json.operationId);
});
