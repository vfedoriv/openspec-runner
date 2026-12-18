import test from "node:test";
import assert from "node:assert/strict";
import { integratedFixture } from "./helpers/delivery-fixture.mjs";
import { collectDeliveryReport } from "../dist/delivery-report.js";
import { saveFeature } from "../dist/feature-state.js";

test("a failed attempt is never reported as integrated and uncovered requirements remain visible", t => {
  const f = integratedFixture(t), request = { cwd: f.root, change: "demo" };
  const report = collectDeliveryReport(request);
  const known = new Set(report.references.map(r => r.id));
  assert.ok(report.gaps.some(g => g.includes("unlinked")));
  assert.ok(report.rows.every(r => r.refs.length && r.refs.every(id => known.has(id))));
  assert.ok(report.references.some(r => r.commit === f.head && r.id.startsWith("integration:")));
  assert.ok(!JSON.stringify(report).includes("failed-2"));
  assert.ok(report.gaps.some(g => /policy/.test(g)));
  const state = f.r.read("demo");
  state.attempts[0].worker = { exitCode: 1, exitedAt: "2026-12-12" };
  f.r.save(state);
  const failed = collectDeliveryReport(request);
  assert.ok(failed.rows.some(r => r.authority === "runner-record" && /exit 1/.test(r.claim)));
  assert.ok(!failed.rows.some(r => r.section === "integrated work"));
});

test("a stale approval after repair cannot establish final review", t => {
  const f = integratedFixture(t);
  saveFeature(f.r.repo.stateDir, { version: 1, change: "demo", phase: "completed", planningRoot: f.root,
    jobs: [], fixRounds: 1, approvalHistory: [], finalApproval: { review: "old", head: f.r.read("demo").integration.base } });
  assert.ok(collectDeliveryReport({ cwd: f.root, change: "demo" }).gaps.some(g => /review/.test(g)));
});

import { writeFileSync } from "node:fs";
import { git } from "./helpers/feature-fixture.mjs";

test("only explicit numeric task references link committed requirements", t => {
  const f = integratedFixture(t);
  writeFileSync(f.root + "/openspec/changes/demo/spec.md", "### Requirement: Produce output\n### Requirement: Other\nTasks: 1.1, 1.2\n");
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Requirements");
  const state = f.r.read("demo");
  state.head = git(f.root, "rev-parse", "HEAD");
  f.r.save(state);
  const report = collectDeliveryReport({ cwd: f.root, change: "demo" });
  assert.equal(report.rows.filter(r => r.section === "requirement links").length, 1);
  assert.ok(report.gaps.some(g => g.includes("1 unlinked")));
});
