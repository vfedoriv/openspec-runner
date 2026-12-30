import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { applyInstructions } from "../dist/plan.js";
const problem = { message: "duplicate action ID", issues: ["duplicate deploy"], fix: "Rename the action" };
test("ready plus lifecycleError stops relevant work", () => {
  assert.throws(() => applyInstructions(process.cwd(), "demo", () => JSON.stringify({ state: "ready", lifecycleError: problem })), /duplicate/i);
});
test("decoder validates lifecycle errors before readiness and preserves ordered guidance", async () => {
  const { decodeInstructions } = await import("../dist/openspec-instructions.js");
  assert.throws(() => decodeInstructions({state:"ready", lifecycleError: problem}), /duplicate/i);
  assert.deepEqual(decodeInstructions({ state: "all_done", operationGuidance: ["First", "Second"] }), { before: [], completed: [], guidance: ["First", "Second"] });
  for (const raw of [null, [], { operationGuidance: "bad" }, { actions: "bad" }]) assert.throws(() => decodeInstructions(raw), /invalid/i);
});
test("readOperation rejects missing shell output and configured presets on old CLIs", async () => {
  const { readOperation } = await import("../dist/openspec-instructions.js");
  assert.throws(() => readOperation(process.cwd(), "apply", "demo", () => ""), /empty stdout/i);
});

test("resolved actions preserve trigger order and malformed action data fails closed", async () => {
  const { decodeInstructions, readOperation } = await import("../dist/openspec-instructions.js");
  const action = { id: "deploy", title: "Deploy", mode: "suggest", instructions: "Request deployment" };
  const raw = { state: "ready", lifecycle: { before: [action, { ...action, id: "check", mode: "auto" }], completed: [action], handling: "Stop on failure" } };
  assert.deepEqual(decodeInstructions(raw).before.map(item => item.id), ["deploy", "check"]);
  assert.throws(() => readOperation(process.cwd(), "apply", "demo", () => JSON.stringify(raw)), /unsupported/i);
  for (const override of [{ mode: "shell" }, { title: undefined }, { instructions: 1 }, { description: [] }]) {
    assert.throws(() => decodeInstructions({ lifecycle: { ...raw.lifecycle, before: [{ ...action, ...override }] } }), /invalid/i);
  }
  for (const lifecycle of [{ before: {} }, { handling: 9 }, null]) assert.throws(() => decodeInstructions({ lifecycle }), /invalid/i);
});
test("archive unreadable instructions only permit verified legacy fallback and never mask structured errors", async () => {
  const { readOperation } = await import("../dist/openspec-instructions.js");
  const execute = version => ({ args }) => { if (args[0] === "--version") return version; throw new Error("Unavailable instruction kind"); };
  assert.deepEqual(readOperation(process.cwd(), "archive", "demo", execute("2.1.1")), { before: [], completed: [], guidance: [] });
  for (const version of ["2.3.0", "2.4.0", "2.5.0", "unknown"]) assert.throws(() => readOperation(process.cwd(), "archive", "demo", execute(version)), /Unavailable/);
  assert.throws(() => readOperation(process.cwd(), "archive", "demo", () => JSON.stringify({ lifecycleError: problem })), /duplicate/i);
});

test("null instruction arrays and malformed lifecycle errors cannot use legacy fallback", async () => {
  const { decodeInstructions, readOperation } = await import("../dist/openspec-instructions.js");
  for (const raw of [{ operationGuidance: null }, { lifecycle: { before: null, handling: "Stop" } }, { lifecycleError: null }]) assert.throws(() => decodeInstructions(raw), /invalid/i);
  assert.throws(() => readOperation(process.cwd(), "archive", "demo", ({ args }) => args[0] === "--version" ? "2.1.1" : '{"lifecycleError":null}'), /invalid/i);
});

test("old CLI cannot silently ignore selected presets before instruction reads", async t => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { readOperation } = await import("../dist/openspec-instructions.js");
  const root = mkdtempSync(join(tmpdir(), "runner-preset-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "openspec")); writeFileSync(join(root, "openspec/config.yaml"), "schema: spec-driven\npreset: team\n");
  let calls = 0; const oldCliWithPreset = { allowed: true };
  try { readOperation(root, "apply", "demo", () => { calls++; return '{"state":"ready"}'; }); } catch (error) { assert.match(error.message, /preset.*unsupported/i); oldCliWithPreset.allowed = false; }
  assert.equal(oldCliWithPreset.allowed, false); assert.equal(calls, 0);
});

test("instruction reads reject project and change redirects", async () => {
  const { readOperation } = await import("../dist/openspec-instructions.js");
  const { resolve } = await import("node:path");
  for (const raw of [{ state: "ready", root: { path: resolve(process.cwd(), "other") } }, { state: "ready", changeName: "other" }, { state: "ready", root: null }]) assert.throws(() => readOperation(process.cwd(), "apply", "demo", () => JSON.stringify(raw)), /selected|root/i);
});

test("readiness rejects presets before even invoking upstream status", async t => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os"); const { join, delimiter } = await import("node:path");
  const { spawnSync } = await import("node:child_process");
  const { executable } = await import("./helpers/feature-fixture.mjs");
  const root = mkdtempSync(join(tmpdir(), "runner-readiness-preset-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "openspec")); mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "openspec/config.yaml"), "schema: spec-driven\npreset: team\n");
  const log = join(root, "calls");
  executable(join(root, "bin/openspec"), `require('node:fs').appendFileSync(${JSON.stringify(log)},process.argv[2]+'\\n');console.log('{"state":"ready"}');`);
  const module = new URL("../dist/plan.js", import.meta.url).href;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `import {readiness} from ${JSON.stringify(module)};try{readiness(process.cwd(),'demo')}catch(error){console.error(error.message);process.exitCode=1}`], { cwd: root, env: { ...process.env, PATH: join(root, "bin") + delimiter + process.env.PATH }, encoding: "utf8" });
  assert.equal(result.status, 1); assert.match(result.stderr, /preset.*unsupported/i);
  assert.equal(existsSync(log) ? readFileSync(log, "utf8") : "", "");
});

test("custom schema cannot disable task tracking while reporting ready", () => {
  assert.throws(() => applyInstructions(process.cwd(), "demo", () => JSON.stringify({ state: "ready", taskTrackingConfigured: false })), error => error.code === "unsupported-task-source");
});

test("apply accepts legacy responses and 2.5 tracking only for the selected tasks.md", () => {
  const cwd = process.cwd();
  const file = join(cwd, "openspec", "changes", "demo", "tasks.md");
  const read = fields => applyInstructions(cwd, "demo", () => JSON.stringify({ state: "ready", ...fields }));
  assert.equal(read({}).state, "ready");
  const progress = { total: 1, complete: 0, remaining: 1 };
  assert.deepEqual(read({ trackingFiles: [file], progress }).progress, progress);
  for (const trackingFiles of [null, file, [], [null], ["tasks.md"], [file, file], [join(cwd, "openspec", "changes", "other", "tasks.md")]]) {
    assert.throws(() => read({ trackingFiles }), { code: "unsupported-task-source" });
  }
  assert.throws(() => read({ taskTrackingConfigured: false, trackingFiles: [file] }), { code: "unsupported-task-source" });
});
