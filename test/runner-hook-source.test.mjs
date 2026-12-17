import test from "node:test";
import assert from "node:assert/strict";
import { readRunnerHook } from "../dist/runner-hook-source.js";

test("an empty ordered hook is distinct from a discovery failure", () => {
  const cwd = process.cwd(), hook = "custom.runner.review.completed";
  const action = id => ({ id, title: id, mode: "suggest", instructions: "Summarize" });
  const read = (fields, preset, version = "2.4.0") => readRunnerHook(cwd, hook, ({ args }) =>
    args[0] === "--version" ? version : JSON.stringify({ root: { path: cwd }, hook, actions: [], ...fields }), preset);
  assert.deepEqual(read({}), []);
  assert.deepEqual(read({ actions: ["one","two"].map(action) }, undefined, "2.3.0").map(a => a.id), ["one","two"]);
  for (const fields of [{ actions: null }, { hook: "wrong" }, { presets: {} }, { actions: [{}] }]) assert.throws(() => read(fields));
  assert.throws(() => read({ root: { path: "/" } }), /root/);
  assert.throws(() => read({}, undefined, "2.1.1"), /version/);
  assert.throws(() => readRunnerHook(cwd, "custom.runner.unknown"), /hook/);
  const presets = [{ name: "wrong", error: "invalid" }, { name: "selected", actions: [action("preset-action")] }];
  const input = { presets, actions: [action("project-action")] };
  assert.throws(() => read(input, "wrong"), /preset/i);
  assert.deepEqual(read(input, "selected").map(a => a.id), ["preset-action","project-action"]);
  assert.deepEqual(read(input).map(a => a.id), ["project-action"]);
  assert.throws(() => read({ presets, actions: [action("preset-action")] }, "selected"), /duplicate/i);
});

test("an action listing cannot replace configured consent or trigger sequence", async () => {
  const { resolveRunnerHooks } = await import("../dist/runner-hook-source.js");
  const hook = "custom.runner.plan.approved";
  const project = { lifecycle: { triggers: ["first", "last"].map(action => ({ action, on: hook, mode: "suggest" })) } };
  const read = actions => resolveRunnerHooks(process.cwd(), project, {}, undefined, ({ cwd, args }) => args[0] === "--version"
    ? "2.4.0" : JSON.stringify({ root: { path: cwd }, hook, actions }));
  const actions = ["first", "last"].map(id => ({ id, title: id, instructions: "Check", mode: "suggest" }));
  assert.throws(() => read([...actions].reverse()), /trigger/);
  assert.throws(() => read([{ ...actions[0], mode: "auto" }, actions[1]]), /trigger/);
});
