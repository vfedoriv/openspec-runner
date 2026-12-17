import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { render } from "ink";
import { PassThrough, Writable } from "node:stream";
import { DashboardPlanningPage } from "../dist/dashboard-planning.js";
import { DashboardUi } from "../dist/dashboard-ui.js";
import { emptyPlanningHarness } from "../dist/dashboard-planning-forms.js";

const snapshot = () => ({ version: 1, collectedAt: "one", repository: { root: process.cwd() }, features: [], tasks: [], sessions: [], assignments: [], sources: {}, attention: [], errors: [] });
async function terminal(t, Component, props, columns = 140) {
  const stdin = new PassThrough(); stdin.isTTY = true; stdin.setRawMode = () => stdin;
  let output = ""; const stdout = new Writable({ write(chunk, _, done) { output += chunk; done(); } }); stdout.columns = columns; stdout.rows = 24; stdout.isTTY = true;
  const app = render(React.createElement(Component, props), { stdin, stdout, stderr: stdout, exitOnCtrlC: false, patchConsole: false });
  t.after(() => { app.unmount(); app.cleanup(); stdin.destroy(); });
  const flush = async () => { await new Promise(resolve => setTimeout(resolve, 25)); await app.waitUntilRenderFlush(); };
  const key = async value => { stdin.write(value); await flush(); };
  const frame = () => { const clean = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ""); return clean.slice(clean.lastIndexOf("┌")); };
  const choose = async pattern => { await key("g"); for (let i = 0; i < 180; i++) { const selected = frame().split("\n").find(line => /│> |│ > /.test(line)); if (selected && pattern.test(selected)) { await key("\r"); return; } await key("\x1b[B"); } assert.fail(`Cannot choose ${pattern}: ${frame()}`); };
  await flush();
  return { app, key, frame, choose, flush, output: () => output, rerender: async next => { app.rerender(React.createElement(Component, next)); await flush(); } };
}
function service() {
  const calls = [], harness = emptyPlanningHarness(); harness.models = [{ selector: "offline", allowDefaultEffort: true }]; harness.profiles = [{ id: "small", model: "offline" }];
  let policy = { version: 1, harnesses: { codex: structuredClone(harness), claude: structuredClone(harness), copilot: structuredClone(harness) } }, token = 0;
  const runPlanning = async (root, scope, agent, request) => {
    calls.push({ root, scope: structuredClone(scope), agent, request: structuredClone(request) });
    const target = { kind: "model-policy", path: "/project/openspec/model-policy.yaml", editable: !scope.pinned, selection: scope.selection };
    if (request.operation === "preview" || request.operation === "apply") {
      if (request.operation === "apply" && request.resource === "policy") for (const change of request.patch.changes) { let parent = policy; for (const key of change.path.slice(0, -1)) parent = parent[key] ??= {}; parent[change.path.at(-1)] = structuredClone(change.value); }
      return { target, token: request.token ?? `fresh-${++token}`, diff: "Concrete before/after", changes: request.patch?.changes ?? [{ path: ["content"], value: request.create ?? request.pointer }], impacts: [], nextSteps: [], applied: request.operation === "apply" };
    }
    if (request.resource === "policy") return { scope: scope.pinned ? "pinned" : "current", policy: structuredClone(policy), document: scope.pinned ? null : { target, explicit: structuredClone(policy), sourceDigest: "digest", errors: [] } };
    if (request.resource === "guidance") return { guidance: { documents: [{ source: "bundled", version: "v", hash: "hash", content: "Bundled rules" }] } };
    if (request.resource === "supplement") return { target: { ...target, editable: false }, explicit: "Retained guidance" };
    if (request.resource === "assignments") return { harness: agent, tasks: [{ task: { id: "1.1", description: "unfinished", completed: false }, assignment: { model: "offline", effort: "high", ...(agent === "copilot" ? { contextTier: "long_context" } : { contextWindowTokens: 123 }), taskType: "code" } }, { task: { id: "1.2", description: "completed", completed: true }, assignment: { model: "offline" } }] };
    if (request.resource === "catalog") return { capabilities: { contextWindow: { status: "unsupported", reason: "No runtime context override" } }, catalog: { harness: agent, entries: [{ selector: "offline", provenance: ["configured"], effortSupport: "unknown" }], fetchedAt: "now" } };
    return { tasks: [], roles: [], planning: undefined };
  };
  return { calls, runPlanning };
}

for (const columns of [40, 80, 140]) test(`main navigation opens Planning without Store/change at ${columns} columns; all sections remain reachable`, async t => {
  const mock = service(), signal = new AbortController().signal;
  const ui = await terminal(t, DashboardUi, { snapshot: snapshot(), collector: { refresh() {} }, quit() {}, lifetime: signal, runPlanning: mock.runPlanning }, columns);
  for (let i = 0; i < 5; i++) await ui.key("\x1b[C");
  assert.match(ui.frame(), /Planning.*Models/);
  for (const [shortcut, title] of [["1", "Rules"], ["2", "Models"], ["3", "Access"], ["4", "Profiles & mappings"], ["5", "Task & role assignments"]]) { await ui.key(shortcut); assert.match(ui.frame(), new RegExp(title.replace("&", "&"))); }
  assert.equal(mock.calls.some(c => c.request.operation === "apply"), false);
});

for (const harness of ["codex", "claude", "copilot"]) test(`${harness} typed edits retain drafts across refresh, cancel preview and save exact fresh token`, async t => {
  const mock = service(), props = { snapshot: snapshot(), signal: new AbortController().signal, onClose() {}, onSaved() {}, runPlanning: mock.runPlanning };
  const ui = await terminal(t, DashboardPlanningPage, props);
  if (harness !== "codex") await ui.key("h");
  if (harness === "copilot") await ui.key("h");
  await ui.key("2"); await ui.choose(/Add offline model/); await ui.key("qrgpd;$literal"); await ui.key("\r");
  if (harness === "copilot") {
    await ui.choose(/offline · label/); await ui.key("Offline label"); await ui.key("\r");
    await ui.choose(/offline · declared capacity/); await ui.key("200000"); await ui.key("\r");
    await ui.key("3"); await ui.choose(/Deny exact selectors/); await ui.key("blocked"); await ui.key("\x13");
    await ui.key("4"); await ui.choose(/Add profile/); await ui.key("careful"); await ui.key("\r");
    await ui.choose(/Add task type/); await ui.key("code"); await ui.key("\r");
    await ui.choose(/Add mapping rule/); await ui.key("implementation"); await ui.key("\r");
  }
  await ui.rerender({ ...props, snapshot: { ...snapshot(), collectedAt: "two" } });
  await ui.choose(/Preview policy draft/); const first = mock.calls.at(-1); assert.equal(first.request.operation, "preview"); assert.equal(first.agent, harness); assert.ok(first.request.patch.changes[0].value.some(m => m.selector === "qrgpd;$literal"));
  await ui.key("\x1b"); assert.equal(mock.calls.filter(c => c.request.operation === "apply").length, 0);
  await ui.choose(/Preview policy draft/); await ui.key("\r");
  const apply = mock.calls.findLast(c => c.request.operation === "apply"); assert.equal(apply.request.token, "fresh-2"); assert.deepEqual(apply.request.patch, first.request.patch);
  assert.equal(mock.calls.some(c => /approve|launch/.test(c.request.resource)), false);
});

test("task profile bulk apply materializes default effort/context; completed tasks excluded and local role choices remain unsaved", async t => {
  const mock = service(), snap = snapshot(); snap.features.push({ id: "local:change", origin: "local", change: "change", state: { approval: null }, total: 2, completed: 1 });
  const approval = [];
  const ui = await terminal(t, DashboardPlanningPage, { snapshot: snap, signal: new AbortController().signal, onClose() {}, onSaved() {}, onReviewApproval: (...args) => approval.push(args), runPlanning: mock.runPlanning });
  await ui.key("5"); await ui.choose(/Change: none/); await ui.key("change"); await ui.key("\r");
  await ui.choose(/Select all unfinished/); await ui.choose(/Bulk apply complete/); await ui.key("small"); await ui.key("\r");
  await ui.choose(/Preview task assignment/);
  const request = mock.calls.at(-1).request; assert.deepEqual(request.patch.changes, [{ path: ["tasks", "1.1", "model"], value: "offline" }, { path: ["tasks", "1.1", "effort"], value: null }, { path: ["tasks", "1.1", "contextWindowTokens"], value: null }]);
  await ui.key("\x1b"); assert.equal(approval.length, 0);
  await ui.choose(/review · model:/); await ui.key("offline"); await ui.key("\r"); assert.equal(approval.length, 0);
  await ui.choose(/Review plan approval separately/); assert.equal(approval.length, 1); assert.equal(approval[0][1].review.model, "offline");
});

test("pinned source is inspectable and cannot preview publication", async t => {
  const mock = service(), snap = snapshot(); snap.executionSelection = { store: "/store", feature: "f", component: "c", assignment: "a", change: "change" };
  const ui = await terminal(t, DashboardPlanningPage, { snapshot: snap, source: "pinned", signal: new AbortController().signal, onClose() {}, onSaved() {}, runPlanning: mock.runPlanning });
  assert.match(ui.frame(), /PINNED inspect-only/); await ui.key("2"); await ui.choose(/Add offline model/); assert.match(ui.frame(), /inspect-only/); assert.equal(mock.calls.some(c => c.request.operation === "preview"), false);
});

test("baseline satisfied tasks cannot enter bulk selection even when their source checkbox is unfinished", async t => {
  const mock = service(), snap = snapshot(); snap.features.push({ id: "local:change", origin: "local", change: "change", total: 2, completed: 2 });
  snap.tasks.push({ id: "baseline", featureId: "local:change", satisfied: true, task: { id: "1.1", completed: false }, attempts: [], assignment: { model: "offline" } });
  const ui = await terminal(t, DashboardPlanningPage, { snapshot: snap, signal: new AbortController().signal, onClose() {}, onSaved() {}, runPlanning: mock.runPlanning });
  await ui.key("5"); await ui.choose(/Change: none/); await ui.key("change"); await ui.key("\r"); await ui.choose(/Select all unfinished/); await ui.choose(/Bulk apply complete/);
  assert.match(ui.frame(), /Select unfinished tasks first/);
});

test("stale save retains the draft, requires a fresh token, and busy publication blocks double-save", async t => {
  const mock = service(); let fail = true, release, applying = 0;
  const runPlanning = async (...args) => {
    if (args[3].operation === "apply") { applying++; if (fail) { fail = false; throw new Error("stale-preview: source changed"); } await new Promise(resolve => { release = resolve; }); }
    return mock.runPlanning(...args);
  };
  const ui = await terminal(t, DashboardPlanningPage, { snapshot: snapshot(), signal: new AbortController().signal, onClose() {}, onSaved() {}, runPlanning });
  await ui.key("2"); await ui.choose(/Add offline model/); await ui.key("retained"); await ui.key("\r"); await ui.choose(/Preview policy draft/); await ui.key("\r"); assert.match(ui.frame(), /stale-preview/);
  await ui.choose(/Preview policy draft/); assert.ok(mock.calls.at(-1).request.patch.changes[0].value.some(row => row.selector === "retained"));
  await ui.key("\r"); await ui.key("\r"); assert.equal(applying, 2); assert.ok(release); release(); await ui.flush();
  assert.equal(mock.calls.filter(c => c.request.operation === "apply").length, 1); assert.equal(mock.calls.at(-4)?.request.operation === "apply" || mock.calls.some(c => c.request.token === "fresh-2"), true);
});

test("scope round trips isolate policy drafts and typed shortcut letters never switch scope/harness", async t => {
  const mock = service(), snap = snapshot(); snap.planningProjects = [{ kind: "store", storeRoot: "/store", componentId: "api" }];
  const ui = await terminal(t, DashboardPlanningPage, { snapshot: snap, signal: new AbortController().signal, onClose() {}, onSaved() {}, runPlanning: mock.runPlanning });
  await ui.key("2"); await ui.choose(/Add offline model/); await ui.key("shrpgq"); await ui.key("\r"); await ui.key("s"); await ui.key("2"); await ui.choose(/Preview policy draft/); assert.match(ui.frame(), /Set up|read-only/);
  assert.equal(mock.calls.some(c => c.request.operation === "preview"), false);
  await ui.key("s"); await ui.key("2"); await ui.choose(/Preview policy draft/); const call = mock.calls.at(-1); assert.equal(call.scope.selection.kind, "local"); assert.equal(call.agent, "codex"); assert.ok(call.request.patch.changes[0].value.some(m => m.selector === "shrpgq"));
});

test("canonical repeated role names retain Feature context and independent cross-harness settings", async t => {
  const { evaluateModelPolicy } = await import("../dist/model-policy.js");
  const mock = service(), snap = snapshot(), selection = { kind: "store", storeRoot: "/store", componentId: "api" };
  snap.planningProjects = [selection]; snap.settings = { targets: [{ kind: "execution", selection: { storeRoot: "/store", componentId: "api", change: "change" } }] };
  const roles = ["first", "second"].flatMap(featureId => ["implementation", "review", "repair"].map(role => ({ role, source: { kind: "coordination-manifest", featureId, componentId: "api", coordinationBranch: `coord/${featureId}`, path: `runner/features/${featureId}/manifest.yaml` }, ...evaluateModelPolicy({ harness: role === "review" ? "claude" : "codex", subject: "role", role, choice: { model: `${featureId}-${role}` } }) })));
  const runPlanning = async (...args) => {
    const request = args[3];
    if (request.resource === "recommendations") { mock.calls.push({ request }); return { harness: "codex", tasks: [], roles }; }
    if (request.resource === "coordination" && !request.operation) return { target: { editable: true }, explicit: { components: { api: { settings: { implementation: { harness: "codex", model: `${request.featureId}-implementation` }, review: { harness: "claude", model: `${request.featureId}-review` }, repair: { harness: "codex", model: `${request.featureId}-repair` } } } } } };
    return mock.runPlanning(...args);
  };
  const ui = await terminal(t, DashboardPlanningPage, { snapshot: snap, selection, signal: new AbortController().signal, onClose() {}, onSaved() {}, runPlanning });
  await ui.key("5"); await ui.choose(/Change: none/); await ui.key("change"); await ui.key("\r"); await ui.choose(/Check policy to discover/); await ui.key("\x1b");
  await ui.choose(/Canonical role source:/); await ui.key("\x1b[B"); await ui.key("\r");
  await ui.choose(/review · harness:/); assert.match(ui.frame(), /claude/); await ui.key("\x1b");
  await ui.choose(/review · model:/); assert.match(ui.frame(), /second-review/); await ui.key("\x15"); await ui.key("new-review"); await ui.key("\r");
  await ui.choose(/Save role draft to canonical second/);
  const request = mock.calls.at(-1).request; assert.equal(request.featureId, "second"); assert.equal(request.resource, "coordination"); assert.equal(request.operation, "preview");
  assert.equal(request.patch.changes.find(c => c.path.join("/") === "components/api/settings/review/harness").value, "claude");
  assert.equal(request.patch.changes.find(c => c.path.join("/") === "components/api/settings/review/model").value, "new-review");
  assert.equal(request.patch.changes.find(c => c.path.join("/") === "components/api/settings/implementation/model").value, "second-implementation");
});

test("Project action and Store policy links open the same Planning page with explicit component scope", async t => {
  const { actionsFor } = await import("../dist/dashboard-actions.js");
  const mock = service(), snap = snapshot(), target = { id: "policy:api", kind: "model-policy", path: "/store/components/api/openspec/model-policy.yaml", selection: { storeRoot: "/store", componentId: "api" }, editable: true };
  const props = { snapshot: snap, lifetime: new AbortController().signal, collector: { refresh() {} }, quit() {}, runPlanning: mock.runPlanning };
  const ui = await terminal(t, DashboardUi, props);
  await ui.key("g"); const actions = actionsFor(snap, "project"); const index = actions.findIndex(a => a.id === "project:planning"); assert.ok(index >= 0);
  for (let i = 0; i < index; i++) await ui.key("\x1b[B"); await ui.key("\r"); assert.match(ui.frame(), /Planning.*Models/);
  ui.app.unmount();
  const store = await terminal(t, DashboardUi, { ...props, initialView: "Store", snapshot: { ...snap, settings: { targets: [target], errors: [], stale: false } } });
  await store.key("p"); assert.match(store.frame(), /Planning.*Models/); assert.match(store.frame(), /Component api/);
  assert.equal(mock.calls.at(-1).scope.selection.componentId, "api");
});


for (const columns of [40, 80, 140]) test(`Copilot task and future-role complete tuple journey at ${columns} columns saves without approval`, async t => {
  const mock = service(), snap = snapshot();
  snap.features.push({ id: "local:change", origin: "local", change: "change", state: { approval: null }, total: 2, completed: 1 });
  let approved = 0;
  const ui = await terminal(t, DashboardPlanningPage, { snapshot: snap, signal: new AbortController().signal, onClose() {}, onSaved() {}, onReviewApproval() { approved++; }, runPlanning: mock.runPlanning }, columns);
  await ui.key("h"); await ui.key("h"); await ui.key("5");
  await ui.choose(/Change: none/); await ui.key("change"); await ui.key("\r");
  await ui.choose(/Select all unfinished/); await ui.choose(/Bulk apply complete/); await ui.key("small"); await ui.key("\r");
  await ui.choose(/1.1 · contextTier:/); await ui.key("\x15"); await ui.key("long_context"); await ui.key("\r");
  await ui.choose(/1.1 · effort:/); await ui.key("\x15"); await ui.key("low"); await ui.key("\r");
  await ui.choose(/1.1 · explain selection/); assert.match(ui.output(), /contextTier: task-setting/); await ui.key("\x1b");
  await ui.choose(/Preview task assignment/);
  const preview = mock.calls.at(-1);
  assert.equal(preview.agent, "copilot");
  assert.ok(preview.request.patch.changes.some(edit => edit.path[2] === "contextTier" && edit.value === "long_context"));
  assert.equal(preview.request.patch.changes.some(edit => edit.path[1] === "1.2"), false);
  await ui.key("\r");
  assert.ok(mock.calls.some(call => call.request.operation === "apply" && call.request.token === "fresh-1"));
  await ui.choose(/review · harness:/); await ui.key("\x15"); await ui.key("copilot"); await ui.key("\r");
  await ui.choose(/review · apply complete/); await ui.key("small"); await ui.key("\r");
  await ui.choose(/review · future role/); assert.match(ui.frame().split("\n").map(line => line.replace(/^│ ?| ?│$/g, "").trim()).join(""), /"model":"offline"/);
  assert.equal(approved, 0);
  assert.equal(mock.calls.some(call => /approve|launch/.test(call.request.resource)), false);
});

test("execution template cancellation preserves role edits and never saves", async t => {
  const mock = service(), snap = snapshot(), approvals = [];
  snap.features.push({ id: "local:change", origin: "local", change: "change", state: { approval: null } });
  const runPlanning = async (...args) => {
    const result = await mock.runPlanning(...args);
    if (args[3].resource !== "template") return result;
    return { id: args[3].profile, sourceDigest: "digest123", diagnostics: ["Missing required check"], projectImpact: ["peer"],
      roles: {}, tasks: {}, sources: {}, projectPatch: { changes: [] }, canApply: false };
  };
  const ui = await terminal(t, DashboardPlanningPage, { snapshot: snap, signal: new AbortController().signal,
    onClose() {}, onSaved() { assert.fail(); }, onReviewApproval: (...args) => approvals.push(args), runPlanning });
  await ui.key("5"); await ui.choose(/Change: none/); await ui.key("change"); await ui.key("\r");
  await ui.choose(/review · model:/); await ui.key("offline"); await ui.key("\r");
  await ui.choose(/Select execution template/); await ui.key("careful"); await ui.key("\r");
  assert.match(ui.frame(), /digest123/); assert.match(ui.frame(), /Missing required check/);
  await ui.key("\x1b"); await ui.choose(/Review plan approval separately/);
  assert.equal(approvals[0][1].review.model, "offline");
  assert.equal(mock.calls.some(c => c.request.operation === "apply"), false);
});
