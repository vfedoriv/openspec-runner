import { test } from "node:test";
import assert from "node:assert/strict";
import { codexHarness } from "../dist/harnesses/codex.js";
import { claudeHarness } from "../dist/harnesses/claude.js";
import { codexArgs } from "../dist/codex.js";
import { chmodSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { execFileSync } from "node:child_process";
import { resolveCommand } from "../dist/platform-command.js";

const session = "00000000-0000-4000-8000-000000000000";
const settings = { model: "fixture-model", effort: "high", contextWindowTokens: 128000 };
const capabilities = {
  harness: "codex", installed: true, supported: true, reasons: [],
  version: "codex-cli 0.172.0",
  features: { effort: true },
  contextWindow: { status: "supported", reason: "Pinned 0.172.0 config contract", discoveredMaximumTokens: 200000 },
};

test("Codex forwards numeric context and common effort on initial launch and resume", () => {
  for (const invocation of [
    codexHarness.initialInvocation(settings, "/work", "/common", "prompt", session),
    codexHarness.resumeInvocation(settings, "/work", "/common", session),
  ]) {
    assert.ok(invocation.args.includes("model_context_window=128000"));
    assert.ok(invocation.args.includes('model_reasoning_effort="high"'));
    assert.equal(invocation.args.some(arg => arg.includes("auto_compact")), false);
  }
  assert.ok(codexArgs({ ...settings, reasoningEffort: "low" }, "/work").includes('model_reasoning_effort="high"'));
});

test("Codex rejects invalid numeric context before initial or resumed invocation", () => {
  for (const contextWindowTokens of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, "128000", null]) {
    const invalid = { ...settings, contextWindowTokens };
    assert.throws(() => codexHarness.initialInvocation(invalid, "/work", "/common", "p", session), /positive safe integer/);
    assert.throws(() => codexHarness.resumeInvocation(invalid, "/work", "/common", session), /positive safe integer/);
  }
});

test("Codex validates discovered capacity and rejects unsupported or unverified conditional capability", () => {
  assert.doesNotThrow(() => codexHarness.validateModelSettings(settings, capabilities));
  assert.throws(() => codexHarness.validateModelSettings({ ...settings, contextWindowTokens: 200001 }, capabilities), /capacity|maximum/);
  for (const status of ["unsupported", "conditional"]) {
    assert.throws(() => codexHarness.validateModelSettings(settings, {
      ...capabilities, contextWindow: { status, reason: "Unverified deployment" },
    }), /Unverified deployment/);
  }
});

test("adapter model validation rejects unsupported explicit effort without inventing a vocabulary", () => {
  for (const adapter of [codexHarness, claudeHarness]) {
    const caps = { ...capabilities, harness: adapter.id, supportedEfforts: ["custom-effort"] };
    assert.throws(() => adapter.validateModelSettings({ model: "fixture", effort: "high" }, caps), /effort/);
    assert.doesNotThrow(() => adapter.validateModelSettings({ model: "fixture", effort: "custom-effort" }, caps));
    assert.throws(() => adapter.validateModelSettings({ model: "fixture", effort: "custom-effort" }, {
      ...caps, features: { effort: false },
    }), /effort/);
    assert.doesNotThrow(() => adapter.validateModelSettings({ model: "fixture" }, { ...caps, features: { effort: false } }));
  }
});

test("Claude rejects numeric context even when a caller claims conditional gateway support", () => {
  assert.throws(() => claudeHarness.validateModelSettings(settings, {
    ...capabilities, harness: "claude", version: "2.1.332 (Claude Code)",
    contextWindow: { status: "conditional", reason: "Not demonstrated" },
  }), /numeric context|context override/i);
  assert.throws(() => claudeHarness.initialInvocation(settings, "/work", "/common", "p", session), /numeric context|context override/i);
  assert.throws(() => claudeHarness.resumeInvocation(settings, "/work", "/common", session), /numeric context|context override/i);
});

test("Claude explicit effort overrides inherited effort only in the invocation environment", t => {
  const prior = process.env.CLAUDE_CODE_EFFORT_LEVEL;
  process.env.CLAUDE_CODE_EFFORT_LEVEL = "low";
  t.after(() => { if (prior === undefined) delete process.env.CLAUDE_CODE_EFFORT_LEVEL; else process.env.CLAUDE_CODE_EFFORT_LEVEL = prior; });
  for (const invocation of [
    claudeHarness.initialInvocation({ model: "sonnet", effort: "high" }, "/work", "/common", "p", session),
    claudeHarness.resumeInvocation({ model: "sonnet", effort: "high" }, "/work", "/common", session),
  ]) assert.equal(invocation.env.CLAUDE_CODE_EFFORT_LEVEL, "high");
  assert.equal(process.env.CLAUDE_CODE_EFFORT_LEVEL, "low");
  const defaults = claudeHarness.initialInvocation({ model: "sonnet" }, "/work", "/common", "p", session);
  assert.equal(Object.hasOwn(defaults.env, "CLAUDE_CODE_EFFORT_LEVEL"), false);
  assert.equal(defaults.args.includes("--effort"), false);
});

test("omitted Codex context leaves invocation config unchanged and Claude extended selectors stay opaque", () => {
  assert.deepEqual(codexArgs({ model: "fixture-model" }, "/work"), ["-C", "/work", "-m", "fixture-model"]);
  const invocation = claudeHarness.initialInvocation({ model: "sonnet[1m]" }, "/work", "/common", "p", session);
  assert.equal(invocation.args[invocation.args.indexOf("--model") + 1], "sonnet[1m]");
  assert.equal(Object.keys(invocation.env).some(key => key.includes("CONTEXT")), false);
});

test("Codex adapter resolves inherited common effort and context without carrying settings across model changes", () => {
  const assignment = { dependsOn: [], parallel: false };
  const inherited = { ...settings, harness: "codex" };
  const resolved = codexHarness.resolveSettings(assignment, inherited);
  assert.equal(resolved.effort, "high");
  assert.equal(resolved.contextWindowTokens, 128000);
  const changed = codexHarness.resolveSettings({ ...assignment, model: "different" }, inherited);
  assert.equal(changed.effort, undefined);
  assert.equal(changed.contextWindowTokens, undefined);
});

test("pinned fake Codex metadata and process boundary preserve initial and resumed approved settings", async t => {
  const dir = mkdtempSync(join(tmpdir(), "runner-context-"));
  const oldPath = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${oldPath}`;
  t.after(() => { process.env.PATH = oldPath; rmSync(dir, { recursive: true, force: true }); });
  const fake = join(dir, "codex");
  writeFileSync(fake, `#!/usr/bin/env node
const args=process.argv.slice(2);
if(args.includes('--version')) console.log('codex-cli 0.172.0');
else if(args.includes('--help')) console.log('--config --add-dir --model --cd');
else console.log(JSON.stringify(args));
`);
  chmodSync(fake, 0o755);
  // On Windows a Node entrypoint wrapper needs a .js suffix for safe resolution.
  if (process.platform === "win32") {
    writeFileSync(`${fake}.js`, readFileSync(fake));
    writeFileSync(`${fake}.cmd`, '@echo off\nnode "%~dp0codex.js" %*\n');
  }
  const observed = await codexHarness.capabilities(dir);
  assert.equal(observed.version, "codex-cli 0.172.0");
  assert.equal(observed.contextWindow.status, "supported");
  for (const invocation of [
    codexHarness.initialInvocation(settings, dir, dir, "p", session),
    codexHarness.resumeInvocation(settings, dir, dir, session),
  ]) {
    const command = resolveCommand(invocation);
    const args = JSON.parse(execFileSync(command.executable, command.args, { cwd: dir, env: command.env, timeout: 5000, encoding: "utf8" }));
    assert.ok(args.includes("model_context_window=128000"));
    assert.ok(args.includes('model_reasoning_effort="high"'));
  }
});
