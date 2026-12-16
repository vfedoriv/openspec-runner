import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { render } from "ink";
import { PassThrough, Writable } from "node:stream";
import { OpenSpecView, healthLines } from "../dist/dashboard-openspec.js";
import { planningCommand } from "../dist/dashboard-planning-transport.js";

test("a slow old project cannot populate the new selection", async t => {
  const stdin = new PassThrough();
  stdin.isTTY = true;
  stdin.setRawMode = () => stdin;
  let output = "";
  const stdout = new Writable({ write(chunk, _, done) { output += chunk; done(); } });
  Object.assign(stdout, { columns: 40, rows: 10, isTTY: true });
  const calls = [];
  let closed = false;
  const view = root => React.createElement(OpenSpecView, {
    snapshot: { repository: { root }, features: [{ change: "demo" }] },
    signal: new AbortController().signal, onClose() { closed = true; },
    run: (...args) => new Promise(resolve => calls.push({ args, resolve })),
  });
  const app = render(view("/first"), { stdin, stdout, stderr: stdout, exitOnCtrlC: false });
  t.after(() => app.unmount());
  const pause = () => new Promise(resolve => setTimeout(resolve, 60));
  await pause();
  assert.equal(calls.length, 0);
  stdin.write("r"); await pause();
  assert.equal(calls.length, 1);
  stdout.columns = 110;
  app.rerender(view("/second")); await pause();
  calls[0].resolve({ selection: "/first", rows: [{ id: "late", summary: "OLDSECRET" }] });
  await pause();
  assert.doesNotMatch(output, /OLDSECRET/);
  assert.ok(calls[0].args.at(-1).aborted);
  stdin.write("r"); await pause();
  calls[1].resolve({ selection: "/second", generation: Date.now(), rows: [] });
  await pause();
  stdin.write("h"); await pause();
  assert.equal(calls[2].args[3].resource, "history");
  const command = planningCommand(calls[2].args[1], "codex", calls[2].args[3]);
  assert.deepEqual(command.argv, ["lifecycle", "history", "demo", "--json"]);
  assert.equal(command.mutation, false);
  stdin.write("\x1b"); await pause();
  assert.equal(closed, true);
  const lines = healthLines({ rows: [{ id: "actions", summary: "\x1b[31m" + "a".repeat(5000) }] });
  assert.ok(!lines.join("").includes("\x1b") && lines.join("").length < 1000);
});

test("binding forms use project and checkout paths", async () => {
  const { connectionFormOperation } = await import("../dist/dashboard-connections.js");
  const draft = { id: "/project", path: "/checkout" };
  assert.deepEqual(connectionFormOperation("bind", draft), { kind: "bind", project: "/project", path: "/checkout" });
  assert.deepEqual(connectionFormOperation("unbind", draft), { kind: "unbind", project: "/project" });
});

test("local action editor stages explicit declarations and extraction is review only", async () => {
  const { openSpecSettingsFields, parseSettingsField } = await import("../dist/dashboard-settings.js");
  const { presetReview } = await import("../dist/dashboard-openspec.js");
  const fields = openSpecSettingsFields({ lifecycle: { actions: { demo: { instructions: "check" } } } });
  const field = fields.find(f => f.path.join(".") === "lifecycle.actions.demo");
  assert.deepEqual(parseSettingsField(field, '{"instructions":"review"}'), { instructions: "review" });
  const review = presetReview('["extract","demo","../my collection"]', ["openspec/config.yaml", "openspec/changes/demo/.openspec.yaml"]);
  assert.deepEqual(review.changedFiles, []);
  assert.match(review.lines.join(" "), /openspec.*preset.*extract.*my collection.*changes\/demo.*approval/);
});

const shared = {
  repository: { root: "/repo" }, features: [],
  settings: { targets: [{
    selection: { storeRoot: "/store" },
    references: [{ featureId: "team", change: "demo" }, { featureId: "other", change: "demo" }],
  }] },
};
test("shared health and history retain the feature owner for identical change names", async () => {
  const { openSpecChoices } = await import("../dist/dashboard-openspec.js");
  const choices = openSpecChoices(shared).filter(c => c.change);
  assert.deepEqual(choices.map(c => c.featureId), ["team", "other"]);
  const { scope, change, featureId } = choices[0];
  const health = planningCommand(scope, "codex", { resource: "health", change, featureId });
  assert.deepEqual(health.argv, ["doctor", "--openspec", "--store", "/store", "--feature", "team", "--change", "demo", "--json"]);
  const history = { resource: "history", change, featureId };
  assert.throws(() => planningCommand(scope, "codex", history));
  const command = planningCommand(scope, "codex", { ...history, head: "abc" });
  assert.deepEqual(command.argv, ["lifecycle", "history", "demo", "--store", "/store", "--feature", "team", "--expected-head", "abc", "--json"]);
  assert.equal(command.mutation, false);
});

test("imported health labels current settings separately from assignment evidence", async () => {
  const { openSpecChoices } = await import("../dist/dashboard-openspec.js");
  const executionSelection = { store: "/store", feature: "team", component: "api", change: "demo", assignment: "id" };
  const { scope } = openSpecChoices({ ...shared, executionSelection }).find(c => c.scope.pinned);
  assert.match(scope.label, /current settings.*assignment.*team\/api/i);
  assert.doesNotMatch(scope.label, /approved snapshot/i);
});
