// Run after pnpm run build with OpenSpec 2.4.0 on PATH.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { storeFeatureFixture } from "../helpers/store-feature-fixture.mjs";
import { startQueue, sharedOwner } from "../../dist/lifecycle-journal.js";
import { buildQueue } from "../../dist/lifecycle-actions.js";
import { discoverStoreSettings, editUpstreamStoreSettings } from "../../dist/store-settings.js";
import { openSpecChoices } from "../../dist/dashboard-openspec.js";
import { runDashboardPlanning } from "../../dist/dashboard-action-runner.js";
import { run } from "../../dist/system.js";

test("shared history resolves the selected owner and local saves preserve assignment pins", async t => {
  const dir = mkdtempSync(join(tmpdir(), "openspec-dashboard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const key of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "OPENSPEC_HOME"]) {
    process.env[key] = join(dir, key);
    mkdirSync(process.env[key]);
  }
  process.env.OPENSPEC_TELEMETRY = "0";
  assert.equal(run("openspec", ["--version"], dir, 10000), "2.4.0");
  const f = await storeFeatureFixture(t);
  const owner = sharedOwner(f.coordinator.store, f.head());
  startQueue(owner, buildQueue(owner.scope, "apply", "before", [
    { id: "review", title: "private", mode: "suggest", instructions: "private" },
  ]));
  const targets = discoverStoreSettings({ storeRoot: f.storeRoot });
  const choices = openSpecChoices({ repository: { root: f.code }, features: [], settings: { targets } });
  const { scope, change, featureId } = choices.find(c => c.featureId === "product" && c.change === "shared");
  const call = (resource, head) => runDashboardPlanning(f.code, scope, "codex",
    { resource, head, featureId, change }, new AbortController().signal);
  const health = await call("health");
  assert.match(health.rows.find(r => r.id === "actions").summary, /1 pending.*offered/);
  assert.ok(!JSON.stringify(health).includes("private"));
  assert.equal(health.head, f.head());
  const history = await call("history", health.head);
  assert.equal(history.operations[0].pending.state, "offered");

  const head = f.head(), snapshot = f.coordinator.snapshot();
  const target = component => targets.find(t => t.kind === "openspec" && t.selection.componentId === component);
  const edit = { changes: [
    { path: ["lifecycle", "actions", "review"], value: { instructions: "review" } },
    { path: ["lifecycle", "triggers"], value: [{ action: "review", mode: "suggest", on: "change.apply.before" }] },
  ] };
  const preview = await editUpstreamStoreSettings(target("web"), edit);
  assert.equal((await editUpstreamStoreSettings(target("web"), edit, preview.token)).applied, true);
  assert.equal(f.head(), head);
  assert.deepEqual(f.coordinator.snapshot(), snapshot);

  const blocked = await editUpstreamStoreSettings(target("api"), edit);
  assert.ok(blocked.impacts.some(i => i.blockers.length));
  await assert.rejects(editUpstreamStoreSettings(target("api"), edit, blocked.token), /blocked/);
  assert.equal(f.head(), head);
  assert.deepEqual(f.coordinator.snapshot(), snapshot);
});
