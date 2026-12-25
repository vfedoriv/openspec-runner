import test from "node:test";
import assert from "node:assert/strict";
import { initialPanel, migrationView } from "../dist/dashboard-migration.js";
const previewResult = id => ({ version: 1, action: "finalize", migrationId: "batch", state: "cleanup_preview", components: {}, findings: [], nextActions: [], observedHeads: {}, effects: [], scope: [id], verifiedComponentIds: [], token: "token", preview: { files: [], diffs: [], observations: [] } });
test("a delayed preview cannot authorize a different component", () => {
  const first = migrationView(initialPanel(["one", "two"]), { type: "preview", component: "one", request: { action: "finalize", id: "batch", component: "one", dryRun: true } });
  const next = migrationView(first, { type: "select", component: "two" });
  const late = migrationView(next, { type: "result", generation: first.generation, result: previewResult("one") });
  assert.equal(late.component, "two"); assert.equal(late.confirmation, undefined);
});

test("navigation, filters, file edits and newer observations invalidate exact preview", () => {
  const request = { action: "finalize", id: "batch", component: "one", dryRun: true };
  const pending = migrationView(initialPanel(["one", "two"]), { type: "preview", request });
  const ready = migrationView(pending, { type: "result", generation: pending.generation, result: previewResult("one") });
  assert.equal(ready.confirmation.token, "token");
  for (const event of [{ type: "select", component: "two" }, { type: "change", field: "search", value: "one" }, { type: "change", field: "file", value: "other.json" }, { type: "invalidate" }]) {
    const next = migrationView(ready, event); assert.equal(next.confirmation, undefined); assert.ok(next.generation > ready.generation);
  }
  const newer = migrationView(ready, { type: "preview", request: { action: "status", id: "batch" } });
  assert.equal(migrationView(newer, { type: "result", generation: ready.generation, result: previewResult("one") }).confirmation, undefined);
});

async function harness(t, columns, run) {
  const React = await import("react"), { render } = await import("ink"), { PassThrough, Writable } = await import("node:stream");
  const { DashboardMigrationPanel } = await import("../dist/dashboard-migration.js");
  const stdin = new PassThrough(); stdin.isTTY = true; stdin.setRawMode = () => stdin;
  let output = "", saved = 0;
  const stdout = new Writable({ write(chunk, _, done) { output += chunk; done(); } }); stdout.columns = columns; stdout.rows = columns === 40 ? 10 : 24; stdout.isTTY = true;
  const lifetime = new AbortController();
  const props = { location: { store: "/store", map: "/map" }, signal: lifetime.signal, onClose() {}, onSaved() { saved++; }, run };
  const instance = render(React.createElement(DashboardMigrationPanel, props), { stdin, stdout, stderr: stdout, interactive: true, exitOnCtrlC: false, patchConsole: false });
  t.after(() => { lifetime.abort(); instance.unmount(); instance.cleanup(); stdin.destroy(); });
  const flush = async () => { await new Promise(resolve => setTimeout(resolve, 40)); await instance.waitUntilRenderFlush(); };
  await flush();
  return { async key(value) { stdin.write(value); await flush(); }, flush, output: () => output, saved: () => saved,
    rerender(location) { instance.rerender(React.createElement(DashboardMigrationPanel, { ...props, location })); } };
}
function planResult(ids = ["one", "two"]) {
  return { ...previewResult("one"), action: "plan", state: "planned", scope: ["store", ...ids], components: Object.fromEntries(ids.map(id => [id, { componentId: id, repository: `repo-${id}`, branch: "main", state: "planned", observedRevisions: { source: "abc" }, findings: [], nextActions: [] }])) };
}
for (const width of [40, 120]) test(`explicit preview and exact unchanged selection confirmation at ${width} columns`, async t => {
  const calls = [];
  const h = await harness(t, width, async (location, request) => { calls.push({ location, request }); return request.action === "plan" ? planResult() : { ...planResult(), action: "import", token: undefined, state: "import_prepared" }; });
  assert.equal(calls.length, 0);
  await h.key("f"); await h.key("selection with spaces.json"); await h.key("\r"); await h.key("p");
  assert.equal(calls.length, 1); assert.deepEqual(calls[0].request, { action: "plan", file: "selection with spaces.json" });
  await h.key("\r"); await h.key("\r");
  assert.equal(calls.length, 2); assert.deepEqual(calls[1].request, { action: "import", file: "selection with spaces.json", confirm: "token" }); assert.equal(h.saved(), 1);
});

test("keyboard verification, review refs, cleanup and pages preserve full membership", async t => {
  const calls = [], ids = Array.from({ length: 12 }, (_, i) => `id${String(i).padStart(2, "0")}`);
  const h = await harness(t, 40, async (_, request) => { calls.push(request); return request.action === "plan" ? planResult(ids) : { ...previewResult(request.component), action: request.action, scope: request.component ? [request.component] : ids, components: request.component ? { [request.component]: planResult(ids).components[request.component] } : {}, token: request.action === "finalize" ? "cleanup-token" : undefined }; });
  await h.key("f"); await h.key("selection.json"); await h.key("\r"); await h.key("p"); await h.key("\u001b");
  await h.key("\u001b[C"); await h.key("\u001b[C");
  assert.match(h.output(), /Selected 12/);
  await h.key("r"); await h.key("refs/heads/review-cleanup"); await h.key("\r"); await h.key("w");
  assert.deepEqual(calls.at(-1), { action: "verify", id: "batch", component: "id08", reviewRef: "refs/heads/review-cleanup" });
  await h.key("v"); assert.deepEqual(calls.at(-1), { action: "verify", id: "batch" });
  await h.key("e"); assert.equal(calls.at(-1).candidate, true);
  await h.key("d"); assert.deepEqual(calls.at(-1), { action: "verify", id: "batch", delivery: true, component: "id08" });
  await h.key("c"); const before = calls.length;
  await h.key("\u001b[B"); await h.key("\r"); assert.equal(calls.length, before);
  await h.key("c"); await h.key("\r"); assert.equal(calls.at(-1).confirm, "cleanup-token"); assert.equal(calls.at(-1).component, "id08");
});

test("late reads are aborted and lost mutation output requires explicit status", async t => {
  const calls = []; let complete, readSignal;
  const h = await harness(t, 40, async (_, request, signal) => {
    calls.push(request);
    if (request.action === "plan" && calls.length === 1) { readSignal = signal; return new Promise(resolve => { complete = resolve; }); }
    if (request.action === "import") throw new Error("lost output");
    if (request.action === "status") return { ...planResult(), action: "status", state: "import_prepared", token: undefined };
    return planResult();
  });
  await h.key("f"); await h.key("selection.json"); await h.key("\r"); await h.key("p");
  await h.key("\u001b"); assert.equal(readSignal.aborted, true); complete(planResult()); await h.flush(); await h.key("\r"); assert.equal(calls.length, 1);
  await h.key("p"); await h.key("\r"); assert.match(h.output(), /Outcome unknown/);
  await h.key("p"); const before = calls.length; await h.key("\r"); assert.equal(calls.length, before);
  await h.key("x"); assert.equal(calls.at(-1).action, "status");
  await h.key("p"); await h.key("\r"); assert.equal(calls.at(-1).action, "import");
});

test("connection changes discard a pending preview", async t => {
  let complete;
  const calls = [];
  const h = await harness(t, 120, async (_, request) => { calls.push(request); return new Promise(resolve => { complete = resolve; }); });
  await h.key("f"); await h.key("selection.json"); await h.key("\r"); await h.key("p");
  h.rerender({ store: "/other", map: "/other-map" }); await h.flush(); complete(planResult()); await h.flush(); await h.key("\r"); assert.equal(calls.length, 1);
});

test("search visibility cannot retarget cleanup and recovery previews remain explicit", async t => {
  const calls = [];
  const h = await harness(t, 40, async (_, request) => {
    calls.push(request);
    if (request.action === "plan") return planResult();
    if (request.action === "recover") return { ...previewResult("one"), action: "recover", operationId: "op-one", state: request.confirm ? "abandoned" : "recovery_preview", token: request.confirm ? undefined : "recovery-token" };
    return previewResult(request.component);
  });
  await h.key("f"); await h.key("selection.json"); await h.key("\r"); await h.key("p"); await h.key("\u001b");
  await h.key("/"); await h.key("two"); await h.key("\r");
  const before = calls.length; await h.key("c"); assert.equal(calls.length, before); // one remains selected but is hidden
  await h.key("\u001b[B"); await h.key("c"); assert.equal(calls.at(-1).component, "two");
  await h.key("o"); await h.key("op-one"); await h.key("\r"); await h.key("b");
  assert.deepEqual(calls.at(-1), { action: "recover", id: "batch", operation: "op-one", dryRun: true, abandon: true });
  await h.key("\r"); assert.deepEqual(calls.at(-1), { action: "recover", id: "batch", operation: "op-one", abandon: true, confirm: "recovery-token" });
});

test("Store g entry suspends parent settings keys and requires explicit connection", async t => {
  const React = await import("react"), { render } = await import("ink"), { PassThrough, Writable } = await import("node:stream");
  const { DashboardSettingsPanel } = await import("../dist/dashboard-settings.js");
  const stdin = new PassThrough(); stdin.isTTY = true; stdin.setRawMode = () => stdin;
  let output = "", parentCalls = 0, planning = 0;
  const stdout = new Writable({ write(chunk, _, done) { output += chunk; done(); } }); stdout.columns = 40; stdout.rows = 10; stdout.isTTY = true;
  const snapshot = { version: 1, repository: { root: process.cwd() }, settings: { targets: [], errors: [], stale: false }, features: [], tasks: [], sessions: [], assignments: [], sources: {}, attention: [], errors: [] };
  const lifetime = new AbortController();
  const instance = render(React.createElement(DashboardSettingsPanel, { snapshot, signal: lifetime.signal, onClose() {}, onSaved() {}, onPlanning() { planning++; }, runAction: async () => { parentCalls++; return {}; } }), { stdin, stdout, stderr: stdout, interactive: true, exitOnCtrlC: false, patchConsole: false });
  t.after(() => { lifetime.abort(); instance.unmount(); instance.cleanup(); stdin.destroy(); });
  const key = async value => { stdin.write(value); await new Promise(resolve => setTimeout(resolve, 40)); await instance.waitUntilRenderFlush(); };
  await key("g"); assert.match(output, /Migrate projects/);
  await key("f"); await key("selection.json"); await key("\r"); await key("p");
  assert.match(output, /explicit --store/); assert.equal(planning, 0); assert.equal(parentCalls, 0);
});

test("candidate verification cannot be displayed as delivered cleanup", async t => {
  const h = await harness(t, 120, async (_, request) => ({ ...planResult(), action: request.action, state: "import_prepared", components: {}, verifiedComponentIds: ["one", "two"], token: undefined }));
  await h.key("i"); await h.key("batch"); await h.key("\r"); await h.key("e");
  assert.match(h.output(), /delivered cleanup IDs: none/); assert.match(h.output(), /Verified IDs \(candidate\): one, two/);
});

test("a same-generation mismatched scope cannot replace the selected migration", () => {
  const pending = migrationView({ ...initialPanel(["one", "two"]), id: "batch" }, { type: "preview", request: { action: "finalize", id: "batch", component: "one", dryRun: true } });
  const rejected = migrationView(pending, { type: "result", generation: pending.generation, result: { ...previewResult("two"), migrationId: "other" } });
  assert.equal(rejected.id, "batch"); assert.equal(rejected.confirmation, undefined); assert.equal(rejected.component, "one");
});

test("cancelled mutation holds the panel until output settles before status", async t => {
  const calls = []; let complete;
  const h = await harness(t, 40, async (_, request) => {
    calls.push(request);
    if (request.action === "import") return new Promise(resolve => { complete = resolve; });
    return planResult();
  });
  await h.key("f"); await h.key("selection.json"); await h.key("\r"); await h.key("p"); await h.key("\r");
  await h.key("\u001b"); await h.key("x"); assert.equal(calls.length, 2);
  complete({ ...planResult(), action: "import", token: undefined }); await h.flush();
  await h.key("x"); assert.equal(calls.at(-1).action, "status");
});
