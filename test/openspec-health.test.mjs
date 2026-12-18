import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectOpenSpecHealth } from "../dist/openspec-health.js";

test("failure reporting is independent of the prompt flag", t => {
  const cwd = mkdtempSync(join(tmpdir(), "health-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "openspec"));
  const calls = [];
  let preview = { changes: [], failures: [{ tool: "codex", error: "private" }], asks: false };
  let root = { path: cwd };
  const execute = ({ command, args }) => {
    calls.push(command);
    if (args[0] === "--version") return "2.4.0";
    if (args.includes("--help")) return "Usage: openspec update [options]\n --dry-run  Preview\n --json  JSON";
    if (args[0] === "context") return JSON.stringify({ root, status: [] });
    if (args[0] === "update") return JSON.stringify(preview);
    return "{}";
  };
  const inspect = () => inspectOpenSpecHealth(cwd, undefined, true, { execute });
  const result = inspect();
  const row = (r, id) => r.rows.find(x => x.id === id);
  assert.equal(result.asks, false);
  assert.equal(row(result, "update").status, "error");
  assert.ok(!JSON.stringify(result).includes("private"));
  preview = { changes: [], failures: [] };
  assert.equal(inspect().asks, undefined);
  for (const bad of [{ asks: 0 }, { status: "ok" }, { changes: [{}] }, { failures: null }]) {
    preview = { changes: [], failures: [], ...bad };
    assert.equal(row(inspect(), "update").status, "error");
  }
  assert.ok(calls.every(c => c === "openspec"));
  root = null;
  assert.equal(row(inspect(), "root").status, "error");
  for (const failure of [() => "{", () => { throw Error("ENOENT"); }, () => { throw Error("ETIMEDOUT"); }])
    assert.ok(inspectOpenSpecHealth(cwd, undefined, false, { execute: failure }).rows.some(r => r.status === "error"));
  for (const skill of ["apply-change", "archive-change", "propose"]) {
    const path = join(cwd, ".agents/skills/openspec-" + skill);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "SKILL.md"), "fixture");
  }
  assert.equal(row(inspect(), "skills").status, "ok");
});

test("feature support needs matching help and structured errors preserve prompt evidence", t => {
  const cwd = mkdtempSync(join(tmpdir(), "health-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "openspec"));
  const execute = ({ args }) => {
    if (args[0] === "--version") return "2.4.0";
    if (args.includes("--help")) return args[0] === "update" ? "Usage: openspec update [options]\n--dry-run --json" : "Usage: openspec";
    if (args[0] === "context") return JSON.stringify({ root: { path: cwd }, status: [] });
    if (args[0] === "update") return JSON.stringify({ changes: [], failures: [], status: [{ severity: "error", message: "private" }], asks: false });
    throw Error("unexpected command");
  };
  const result = inspectOpenSpecHealth(cwd, undefined, true, { execute });
  assert.equal(result.asks, false);
  assert.equal(result.rows.find(r => r.id === "update").status, "error");
  assert.notEqual(result.rows.find(r => r.id === "features").status, "ok");
  assert.ok(!JSON.stringify(result).includes("private"));
});

test("a legacy release cannot silently ignore lifecycle settings without a change", t => {
  const cwd = mkdtempSync(join(tmpdir(), "health-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "openspec"));
  writeFileSync(join(cwd, "openspec/config.yaml"), "schema: spec-driven\nlifecycle: {}\n");
  const execute = ({ args }) => args[0] === "--version" ? "2.1.1" : JSON.stringify({ root: { path: cwd }, status: [] });
  const result = inspectOpenSpecHealth(cwd, undefined, false, { execute });
  assert.equal(result.rows.find(r => r.id === "settings")?.status, "error");
});
