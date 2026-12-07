import test from "node:test";
import assert from "node:assert/strict";
import { rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePolicyArgs, runPolicyProbe, boundedResume, streamEvidence, invokePolicyChild } from "./live/model-policy.mjs";
import { getHarness } from "../dist/harnesses/registry.js";

test("policy live driver requires explicit inference and bounded exact selectors", () => {
  for (const args of [[], ["--agent", "codex", "--model", "a"], ["--infer", "--agent", "claude", "--model", "a", "--timeout-ms", "45001"], ["--infer", "--agent", "codex", "--model", "a"]]) assert.throws(() => parsePolicyArgs(args));
  assert.equal(parsePolicyArgs(["--infer", "--agent", "codex", "--model", "a", "--effort", "low"]).timeoutMs, 45000);
});
test("programmatic policy probe also requires explicit inference before creating resources", async () => {
  await assert.rejects(runPolicyProbe({ agent: "codex", model: "a", effort: "low" }), /Require --infer/);
});
test("bounded resume preserves exact model/effort/context tuple without interactive flags", () => {
  const settings = { model: "manual", effort: "low", contextWindowTokens: 100000 };
  const invocation = boundedResume(getHarness("codex"), settings, "cwd", "common", "session", "prompt");
  assert.deepEqual(invocation.args, ["exec", "resume", "--json", "-m", "manual", "-c", 'model_reasoning_effort="low"', "-c", "model_context_window=100000", "session", "-"]);
  assert.equal(invocation.stdin, "prompt");
  assert.deepEqual(streamEvidence('{"type":"thread.started","thread_id":"s"}', "codex"), { session: "s", observedModel: null, observedEffort: null, observedContextWindowTokens: null, messages: [] });
});
test("policy driver preflights initial and resume, rejects deny/context before dispatch, and records observations separately", async t => {
  const evidenceRoot = mkdtempSync(join(tmpdir(), "policy-driver-test-")); t.after(() => rmSync(evidenceRoot, { force: true, recursive: true }));
  const session = "12345678-1234-4234-8234-123456789abc"; let calls = 0, preflights = 0, marker;
  const result = await runPolicyProbe({ infer: true, agent: "claude", model: "advertised", effort: "low", timeoutMs: 100 }, {
    evidenceRoot,
    catalog: async () => ({ entries: [{ selector: "advertised", provenance: ["discovered"], efforts: ["low"] }] }),
    preflight: async subject => { preflights++; if (subject.settings.contextWindowTokens) throw Error("Claude numeric context unsupported"); return { supported: true }; },
    invoke: async invocation => {
      calls++; marker ??= invocation.stdin.match(/Remember (policy-[a-f0-9-]+)\./)[1];
      if (calls === 2) assert.ok(invocation.args.includes("--resume"));
      return { code: 0, rootGone: true, stdout: JSON.stringify({ type: "system", subtype: "init", session_id: session, model: "provider-concrete" }) + "\n" + JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: marker }] } }) };
    },
  });
  assert.equal(result.status, "PASS"); assert.equal(calls, 2); assert.equal(preflights, 3); assert.equal(result.deniedBeforeDispatch, true);
  assert.equal(result.requested.model, "advertised"); assert.equal(result.resume.observedModel, "provider-concrete"); assert.equal(result.resume.observedEffort, null);
  assert.match(result.unsupportedContextError, /unsupported/);
});
test("unadvertised selection never dispatches and has no automatic fallback", async t => {
  const evidenceRoot = mkdtempSync(join(tmpdir(), "policy-driver-test-")); t.after(() => rmSync(evidenceRoot, { force: true, recursive: true }));
  const result = await runPolicyProbe({ infer: true, agent: "codex", model: "missing", effort: "low" }, {
    evidenceRoot, catalog: async () => ({ entries: [] }), invoke: async () => { throw Error("must not dispatch"); },
  });
  assert.equal(result.inferenceCalls, 0); assert.equal(result.status, "BLOCKED"); assert.match(result.reason, /not advertised/);
});
test("bounded policy child accepts stdin, records exit and terminates its owned timeout root", async () => {
  const normal = await invokePolicyChild({ executable: process.execPath, args: ["-e", "process.stdin.on('data', x => process.stdout.write(x));"], cwd: process.cwd(), stdin: "bounded" }, 10000);
  assert.equal(normal.stdout, "bounded"); assert.equal(normal.code, 0); assert.equal(normal.rootGone, true);
  const timeout = await invokePolicyChild({ executable: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], cwd: process.cwd() }, 100);
  assert.equal(timeout.timedOut, true); assert.equal(timeout.rootGone, true); assert.equal(timeout.cleanup.uncertain, false);
});
