import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { readConflicts } from "../dist/conflicts-cli.js";

test("local conflicts report deterministic evidence and omissions", t => {
  const cwd = mkdtempSync(join(tmpdir(), "conflicts-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const change of ["demo", "peer", "archive", "bad"]) {
    const dir = join(cwd, "openspec/changes", change, "specs/api");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "spec.md"), change === "bad" ? Buffer.from([255]) : "### Requirement: API access");
  }
  symlinkSync(join(cwd, "openspec/changes/demo"), join(cwd, "openspec/changes/link"), "junction");
  const run = () => execFileSync(process.execPath, [resolve("bin/openspec-runner.js"), "conflicts", "demo", "--json"], { cwd, encoding: "utf8", env: { ...process.env, PATH: "" } });
  const output = run();
  assert.equal(run(), output);
  const report = JSON.parse(output);
  assert.equal(report.matches.length, 2);
  assert.equal(report.gaps.length, 3);
  assert.throws(() => readConflicts({ cwd, change: "bad" }), /unreadable/i);
});

test("local scan bounds siblings, rejects oversized text and skips completed work", t => {
  const cwd = mkdtempSync(join(tmpdir(), "limits-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dir = join(cwd, "openspec/changes");
  for (const name of ["target", "big", "done", ...Array.from({ length: 205 }, (_, i) => "peer-" + i)]) {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, "proposal.md"), name === "big" ? "x".repeat(1048577) : "`src/a.ts`");
  }
  const state = join(cwd, ".git/openspec-runner/features");
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "done.json"), JSON.stringify({ change: "done", phase: "completed" }));
  const report = readConflicts({ cwd, change: "target" });
  assert.ok(!report.scanned.includes("done"));
  assert.ok(report.scanned.length <= 200);
  assert.ok(report.gaps.some(g => g.includes("size limit")));
  assert.ok(report.gaps.some(g => g.includes("200 change limit")));
});

test("Store v2 scans use approved deltas and flag changed planning content", async t => {
  const { deliveredStoreFixture } = await import("./helpers/store-coordination-fixture.mjs");
  const { git } = await import("./helpers/feature-fixture.mjs");
  const path = "components/api/openspec/changes/demo/specs/api/spec.md";
  const f = await deliveredStoreFixture(t, ["api"], {
    finalize: false, prepare: project => project.write(path, "### Requirement: API access"),
  });
  const map = join(f.dir, "map.json");
  writeFileSync(map, JSON.stringify(f.c.repositories));
  const scan = () => readConflicts({ feature: "product", store: f.storeRoot, map });
  assert.ok(scan().scanned.includes("product/api"));
  f.write(path, "### Requirement: changed");
  git(f.storeRoot, "add", path);
  git(f.storeRoot, "commit", "-m", "Revise delta");
  const stale = scan();
  assert.ok(!stale.scanned.includes("product/api"));
  assert.ok(stale.gaps.some(g => g.includes("product/api") && g.includes("stale")));
  f.write(path, "x".repeat(1048577));
  git(f.storeRoot, "add", path);
  git(f.storeRoot, "commit", "-m", "Oversized delta");
  assert.ok(scan().gaps.some(g => g.includes("size limit")));
});
