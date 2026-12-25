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

test("ten-component CLI status retains seven transitions two blockers and one missing observation", t => {
  const ids = Array.from({ length: 10 }, (_, i) => `c${i}`);
  const f = migrationFixture(t, ids); f.importAndDeliver();
  for (const id of ids.slice(0, 7)) f.transition(id);
  for (const id of ids.slice(7, 9)) f.commit(f.roots[id], { "openspec/specs/extra.md": "Unreviewed source planning.\n" });
  const map = JSON.parse(readFileSync(f.mapPath)); delete map[f.selection.components.c9.repository];
  writeFileSync(f.mapPath, JSON.stringify(map));
  const result = statusRun(f, ["status"]);
  assert.equal(result.exit, 0);
  assert.deepEqual(Object.keys(result.json.components).sort(), ids);
  const states = Object.values(result.json.components).map(item => item.state);
  assert.equal(states.filter(state => state === "transitioned").length, 7);
  assert.equal(states.filter(state => state === "blocked").length, 2);
  assert.equal(states.filter(state => state === "unobserved").length, 1);
  assert.equal(result.json.state, "partially_delivered");
});

test("status preserves shared evidence blockers after unauthorized record additions", t => {
  const f = migrationFixture(t, ["a", "b"]); f.importAndDeliver();
  f.commit(f.store, { [`runner/migrations/${f.selection.id}/extra.json`]: "{}\n" });
  const verified = statusRun(f, ["verify"]); assert.notEqual(verified.exit, 0);
  const status = statusRun(f, ["status"]);
  assert.equal(status.exit, 0); assert.equal(status.json.state, "blocked");
  assert.ok(status.json.findings.some(item => item.severity === "blocker"));
  const map = JSON.parse(readFileSync(f.mapPath)); delete map[f.selection.components.b.repository];
  writeFileSync(f.mapPath, JSON.stringify(map));
  assert.equal(statusRun(f, ["status"]).json.state, "blocked");
  assert.notEqual(statusRun(f, ["verify", "--delivery", "--component", "a"]).exit, 0);
});
