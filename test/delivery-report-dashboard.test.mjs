import test from "node:test";
import assert from "node:assert/strict";
import { integratedFixture } from "./helpers/delivery-fixture.mjs";
import { collectDashboard } from "../dist/dashboard-reader.js";
import { actionsFor } from "../dist/dashboard-actions.js";
import { runDashboardAction } from "../dist/dashboard-action-runner.js";
import * as view from "../dist/dashboard-view.js";
import { readFileSync } from "node:fs";

test("partial evidence is visible and opening a report never invokes a provider", async t => {
  const f = integratedFixture(t);
  const snapshot = collectDashboard({ cwd: f.root });
  const feature = snapshot.features.find(row => row.change === "demo");
  const before = readFileSync(f.controlPath, "utf8"), state = f.r.read("demo");
  const action = actionsFor(snapshot, feature.id).find(a => a.id.endsWith(":delivery-report"));
  assert.deepEqual(action.argv, ["summary", "demo", "--delivery-report"]);
  const result = await runDashboardAction({ snapshot, action, signal: new AbortController().signal });
  assert.match(result.text, /Coverage gaps/);
  assert.match(result.text, /worker-report/);
  assert.match(result.text, /integration:attempt-1/);
  assert.equal(readFileSync(f.controlPath, "utf8"), before);
  assert.deepEqual(f.r.read("demo"), state);
  feature.executionScope = { store: "/store", feature: "shared", component: "api", assignment: "current" };
  assert.deepEqual(actionsFor(snapshot, feature.id).find(a => a.id === action.id).argv,
    [...action.argv, "--store", "/store", "--feature", "shared", "--component", "api", "--assignment", "current"]);
  const key = view.deliverySelection(snapshot, feature.id);
  feature.executionScope.store = "/other";
  assert.notEqual(view.deliverySelection(snapshot, feature.id), key);
});

test("archive stage and freshness follow the inspected source", () => {
  const report = { summaryDigest: "new", gaps: ["unlinked"], rows: [{ section: "delivery", claim: "archive-prepared" }] };
  const panel = view.deliveryPanel(report, "old");
  assert.ok(panel.gaps.length > 0);
  assert.equal(panel.stage, "archive-prepared");
  assert.equal(panel.freshness, "superseded");
  report.rows[0].claim = "archive-delivered";
  assert.equal(view.deliveryPanel(report, "new").stage, "archive-delivered");
});
