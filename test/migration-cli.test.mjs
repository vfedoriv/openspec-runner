import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { migrationFixture } from "./helpers/migration-fixture.mjs";
import { summarizeStates } from "../dist/migration-status.js";

const statusRun = (f, args) => f.cli("store", "migrate", args[0], f.selection.id, "--store", f.store, "--map", f.mapPath, "--json", ...args.slice(1));

test("verified withdrawals close work without granting delivery credit", t => {
  const f = migrationFixture(t, ["a", "b", "c"]);
  f.importAndDeliver(); f.transition("a"); f.transition("b"); f.withdraw("c");
  const observed = statusRun(f, ["status"]); assert.equal(observed.json.state, "closed_with_withdrawals", JSON.stringify(observed.json));
  assert.equal(statusRun(f, ["verify"]).exit, 0);
  assert.notEqual(statusRun(f, ["verify", "--delivery"]).exit, 0);
  assert.equal(statusRun(f, ["verify", "--delivery", "--component", "a"]).exit, 0);
});

test("status precedence counts final and outstanding observations exactly once", () => {
  const state = (...states) => summarizeStates(states.map(state => ({ state })));
  assert.equal(state("transitioned"), "transitioned");
  assert.equal(state("withdrawn"), "withdrawn");
  assert.equal(state("withdrawn", "transitioned"), "closed_with_withdrawals");
  assert.equal(state("transitioned", "blocked"), "partially_delivered");
  const pending = ["uncertain", "blocked", "unobserved", "cleanup_prepared", "store_verified"];
  for (let i = 0; i < pending.length; i++) assert.equal(state(...pending.slice(i)), pending[i]);
});

test("CLI rejects duplicate options and invalid action flag combinations", t => {
  const f = migrationFixture(t, ["a"]);
  for (const flags of [["--candidate", "--component", "a"], ["--candidate", "--delivery"], ["--review-ref", "refs/heads/x"], ["--json"], ["--file", f.file]])
    assert.notEqual(statusRun(f, ["verify", ...flags]).exit, 0);
  assert.notEqual(statusRun(f, ["finalize", "--component", "a"]).exit, 0);
});

test("CLI exposes final delivery freeze check without delivery credit", t => {
  const f = migrationFixture(t, ["a", "b"]); f.importAndDeliver();
  const preview = statusRun(f, ["finalize", "--component", "a", "--dry-run"]);
  assert.equal(preview.exit, 0);
  const prepared = statusRun(f, ["finalize", "--component", "a", "--confirm", preview.json.token]);
  assert.equal(prepared.exit, 0);
  const ref = prepared.json.effects[0].ref;
  const ready = statusRun(f, ["verify", "--component", "a", "--review-ref", ref]);
  assert.equal(ready.exit, 0); assert.equal(ready.json.state, "delivery_ready");
  assert.deepEqual(ready.json.verifiedComponentIds, []);
  assert.notEqual(statusRun(f, ["verify", "--delivery", "--component", "a"]).exit, 0);
  f.commit(f.store, { "components/a/openspec/config.yaml": "changed: true\n" });
  assert.notEqual(statusRun(f, ["verify", "--component", "a", "--review-ref", ref]).exit, 0);
});

test("filtered status needs only relevant checkout and leaves overall unassessed", t => {
  const f = migrationFixture(t, ["a", "b"]); f.importAndDeliver(); f.transition("a");
  const map = JSON.parse(readFileSync(f.mapPath)); delete map[f.selection.components.b.repository];
  writeFileSync(f.mapPath, JSON.stringify(map));
  const scoped = statusRun(f, ["status", "--component", "a"]);
  assert.equal(scoped.exit, 0); assert.equal(scoped.json.state, "unassessed");
  assert.equal(statusRun(f, ["verify", "--delivery", "--component", "a"]).exit, 0);
  const full = statusRun(f, ["status"]);
  assert.equal(full.exit, 0); assert.equal(full.json.components.b.state, "unobserved");
});

test("CLI drives import candidate verification, stale consent and human status", t => {
  const f = migrationFixture(t, ["a"]);
  const base = ["--store", f.store, "--map", f.mapPath];
  const plan = f.cli("store", "migrate", "plan", ...base, "--file", f.file, "--json");
  assert.equal(plan.exit, 0);
  const stale = f.cli("store", "migrate", "import", ...base, "--file", f.file, "--confirm", "stale", "--json");
  assert.notEqual(stale.exit, 0);
  const prepared = f.cli("store", "migrate", "import", ...base, "--file", f.file, "--confirm", plan.json.token, "--json");
  assert.equal(prepared.exit, 0);
  assert.equal(statusRun(f, ["verify", "--candidate"]).exit, 0);
  const human = f.cli("store", "migrate", "status", f.selection.id, ...base);
  assert.equal(human.exit, 0); assert.match(human.stdout, /Store migration status/);
});

test("CLI recovery uses exclusive preview consent and validates malformed maps", t => {
  const f = migrationFixture(t, ["a"]);
  const operation = f.interrupt("built");
  const preview = statusRun(f, ["recover", "--operation", operation, "--dry-run"]);
  assert.equal(preview.exit, 0);
  const repaired = statusRun(f, ["recover", "--operation", operation, "--confirm", preview.json.token]);
  assert.equal(repaired.exit, 0);
  assert.equal(repaired.json.action, "recover");
  writeFileSync(f.mapPath, '{"store-repo":"x","store-repo":"y"}');
  assert.notEqual(statusRun(f, ["verify", "--candidate"]).exit, 0);
});

test("seven transitions two blockers and one missing observation retain ten entries", () => {
  const observations = [...Array(7).fill("transitioned"), "blocked", "blocked", "unobserved"].map((state, i) => ({ componentId: String(i), state }));
  assert.equal(new Set(observations.map(item => item.componentId)).size, 10);
  assert.equal(summarizeStates(observations), "partially_delivered");
  assert.equal(observations.filter(item => item.state === "transitioned").length, 7);
});
