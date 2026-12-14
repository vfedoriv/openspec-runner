import test from "node:test";
import assert from "node:assert/strict";
import { DashboardPlanningPage } from "../dist/dashboard-planning.js";
import { emptyPlanningHarness } from "../dist/dashboard-planning-forms.js";
import { planningTerminal } from "./helpers/planning-terminal.mjs";
function fixture(store = false) {
  const codex = emptyPlanningHarness(), claude = emptyPlanningHarness();
  codex.access.deny = ["claude-only"]; codex.profiles = [{ id: "codex-profile", model: "codex-ok" }]; codex.taskTypes = [{ id: "code" }];
  claude.profiles = [{ id: "claude-profile", model: "claude-only", contextWindowTokens: 8000 }]; claude.taskTypes = [{ id: "prose" }];
  const policy = { version: 1, harnesses: { codex, claude } }, calls = [];
  const approval = { implementation: { harness: "codex", model: "codex-ok" }, review: { harness: "claude", model: "saved-claude", contextWindowTokens: 2048 }, repair: { harness: "codex", model: "codex-ok" }, tasks: { "1.1": { model: "LOCAL-APPROVED" } } };
  const snapshot = { version: 1, collectedAt: "one", repository: { root: "/code" }, features: [{ id: "local:change", origin: "local", change: "change", total: 1, completed: 0, state: { planningRoot: "/code", approval, jobs: [] } }], tasks: [], sessions: [], assignments: [], sources: {}, attention: [], errors: [] };
  const selection = store ? { kind: "store", storeRoot: "/store", componentId: "api" } : { kind: "local", root: "/code" };
  if (store) { snapshot.planningProjects = [selection]; snapshot.settings = { targets: [{ kind: "execution", selection: { storeRoot: "/store", componentId: "api", change: "change" } }] }; }
  const runPlanning = async (root, scope, harness, request) => {
    calls.push({ harness, request }); const target = { editable: true, selection: scope.selection };
    if (request.resource === "policy") return { policy, document: { target, explicit: policy, sourceDigest: "digest", errors: [] } };
    if (request.resource === "guidance") return { guidance: { documents: [] } };
    if (request.resource === "supplement") return { target, explicit: "advice" };
    if (request.resource === "assignments") return { harness: "codex", tasks: [{ task: { id: "1.1", description: "canonical task", completed: false }, assignment: { model: "claude-only", effort: "high", contextWindowTokens: 1234, taskType: "code" } }] };
    if (request.resource === "catalog") return { catalog: { harness, entries: [{ selector: harness === "codex" ? "codex-ok" : "claude-only", provenance: ["discovered"] }], fetchedAt: "now" }, capabilities: { contextWindow: harness === "claude" ? { status: "unsupported", reason: "Claude context override unavailable" } : { status: "supported", reason: "Codex context supported" } } };
    return { target, token: "fresh", changes: request.patch?.changes ?? [], impacts: [], nextSteps: [], diff: "review" };
  };
  return { snapshot, selection, calls, runPlanning };
}
async function open(t, f) { return planningTerminal(t, DashboardPlanningPage, { snapshot: f.snapshot, selection: f.selection, runPlanning: f.runPlanning, signal: new AbortController().signal, onClose() {}, onSaved() {} }); }
async function change(ui) { await ui.key("5"); await ui.choose(/Change: none/); await ui.key("change"); await ui.key("\r"); }

test("unchanged collector polls retain Models and task/role picker choices during pending reads", async t => {
  const f = fixture(), original = f.runPlanning;
  let delay = false, release;
  f.runPlanning = async (...args) => {
    if (args[3].resource === "assignments" && delay) await new Promise(resolve => { release = resolve; });
    if (args[3].resource === "catalog") { f.calls.push({ harness: args[2], request: args[3] }); return { catalog: { harness: args[2], status: "unavailable", entries: [{ selector: "unique-saved-selector", provenance: ["saved"] }] }, capabilities: { contextWindow: { status: "supported" } } }; }
    return original(...args);
  };
  const props = { snapshot: f.snapshot, runPlanning: f.runPlanning, signal: new AbortController().signal, onClose() {}, onSaved() {} };
  t.after(() => release?.());
  const ui = await planningTerminal(t, DashboardPlanningPage, props); await change(ui);
  await ui.choose(/1.1 · effort:/); await ui.key("\x15"); await ui.key("low"); await ui.key("\r");
  await ui.key("2"); await ui.choose(/Refresh discovered/); assert.match(ui.frame(), /unique-saved-selector/);
  delay = true; await ui.rerender({ ...props, snapshot: { ...f.snapshot, collectedAt: "two" } });
  assert.match(ui.frame(), /unique-saved-selector/); assert.equal(typeof release, "function"); release(); delay = false; await ui.flush();
  assert.match(ui.frame(), /unique-saved-selector/); assert.equal(f.calls.filter(call => call.request.resource === "catalog").length, 1);
  await ui.key("5"); await ui.choose(/1.1 · effort:/); assert.match(ui.frame(), /low/); await ui.key("\x1b");
  await ui.choose(/1.1 · model:/); await ui.key("\x1b[B"); assert.match(ui.frame(), /unique-saved-selector/); await ui.key("\x1b");
  await ui.choose(/implementation · model:/); await ui.key("\x1b[B"); assert.match(ui.frame(), /unique-saved-selector/);
});

test("collector observations invalidate genuinely changed selector and policy inputs without discovery", async t => {
  for (const field of ["task", "role", "other canonical role", "default", "harness", "source", "policy"]) await t.test(field, async t => {
    const f = fixture(true), original = f.runPlanning;
    let digest = "digest";
    const input = { harness: "codex", defaults: { codex: "default-codex", claude: "default-claude" }, tasks: [{ task: { id: "1.1", description: "saved task", completed: false }, assignment: { model: "saved-task" } }], roleScopes: ["first", "second"].map(featureId => ({ source: { kind: "coordination-manifest", featureId, componentId: "api" }, settings: { implementation: { harness: "codex", model: featureId }, review: { harness: "claude", model: `review-${featureId}` }, repair: { harness: "codex", model: featureId } } })) };
    f.runPlanning = async (...args) => {
      const request = args[3];
      if (request.resource === "assignments") return structuredClone(input);
      if (request.resource === "policy") { const result = await original(...args); result.document.sourceDigest = digest; return result; }
      if (request.resource === "catalog") { f.calls.push({ harness: args[2], request }); return { catalog: { harness: args[2], status: "unavailable", entries: [{ selector: "previous-saved-selector", provenance: ["saved"] }] }, capabilities: { contextWindow: { status: "unsupported", reason: "retained capability" } } }; }
      return original(...args);
    };
    const props = { snapshot: f.snapshot, selection: f.selection, runPlanning: f.runPlanning, signal: new AbortController().signal, onClose() {}, onSaved() {} };
    const ui = await planningTerminal(t, DashboardPlanningPage, props); await change(ui); await ui.key("2"); await ui.choose(/Refresh discovered/); assert.match(ui.frame(), /previous-saved-selector/);
    if (field === "task") input.tasks[0].assignment.model = "task-next";
    if (field === "role") input.roleScopes[0].settings.review.model = "review-next";
    if (field === "other canonical role") input.roleScopes[1].settings.implementation.model = "other-next";
    if (field === "default") input.defaults.codex = "default-next";
    if (field === "harness") input.harness = "claude";
    if (field === "source") input.roleScopes[0].source.featureId = "third";
    if (field === "policy") { digest = "changed-policy"; const result = await original("/code", { selection: f.selection }, "codex", { resource: "policy" }); result.policy.harnesses.codex.models.push({ selector: "new-selector", allowDefaultEffort: true }); }
    await ui.rerender({ ...props, snapshot: { ...f.snapshot, collectedAt: "two" } });
    assert.doesNotMatch(ui.frame(), /previous-saved-selector/); assert.equal(f.calls.filter(call => call.request.resource === "catalog").length, 1);
    await ui.key("5"); await ui.choose(/1.1 · model:/); await ui.key("\x1b[B"); assert.doesNotMatch(ui.frame(), /previous-saved-selector/); await ui.key("\x1b");
    if (field !== "harness") { await ui.choose(/1.1 · contextWindowTokens:/); await ui.key("100"); await ui.key("\r"); assert.match(ui.frame(), /retained capability/); }
  });
});

test("catalog selector fingerprint ignores ordering and non-selector observation fields", async () => {
  const { planningCatalogInputs } = await import("../dist/dashboard-planning-forms.js");
  const first = { harness: "codex", defaults: { codex: "default" }, tasks: [{ task: { id: "b" }, assignment: { model: "b" } }, { task: { id: "a" }, assignment: { model: "a" } }], roleScopes: [{ source: { kind: "coordination-manifest", featureId: "one" }, settings: { implementation: { model: "one" } } }, { source: { kind: "coordination-manifest", featureId: "two" }, settings: { implementation: { model: "two" } } }] };
  const second = structuredClone(first); second.tasks.reverse(); second.roleScopes.reverse(); second.roleScopes[0].source = { featureId: "two", kind: "coordination-manifest" }; second.roleScopes[0].settings.implementation.effort = "high";
  assert.equal(planningCatalogInputs(first), planningCatalogInputs(second));
});

test("canonical source remains selected when unchanged observations reorder role scopes", async t => {
  const f = fixture(true), original = f.runPlanning;
  const roleScopes = ["first", "second"].map(featureId => ({ source: { kind: "coordination-manifest", featureId, componentId: "api" }, settings: { implementation: { harness: "codex", model: featureId } } }));
  let catalogReads = 0;
  f.runPlanning = async (...args) => {
    if (args[3].resource === "assignments") return { harness: "codex", roleScopes: structuredClone(roleScopes), tasks: [{ task: { id: "1.1", description: "canonical", completed: false }, assignment: {} }] };
    if (args[3].resource === "catalog") { catalogReads++; return { catalog: { harness: "codex", status: "unavailable", entries: [{ selector: "retained-canonical-selector", provenance: ["saved"] }] }, capabilities: {} }; }
    return original(...args);
  };
  const props = { snapshot: f.snapshot, selection: f.selection, runPlanning: f.runPlanning, signal: new AbortController().signal, onClose() {}, onSaved() {} };
  const ui = await planningTerminal(t, DashboardPlanningPage, props); await change(ui); await ui.key("2"); await ui.choose(/Refresh discovered/); assert.match(ui.frame(), /retained-canonical-selector/);
  roleScopes.reverse(); await ui.rerender({ ...props, snapshot: { ...f.snapshot, collectedAt: "two" } });
  assert.match(ui.frame(), /retained-canonical-selector/); assert.equal(catalogReads, 1);
  await ui.key("5"); await ui.choose(/Canonical role source:/); assert.match(ui.frame(), /first\/api/);
});

test("task explanation inherits approved tuple and staged role independently of browser harness", async t => {
  const f = fixture();
  Object.assign(f.snapshot.features[0].state.approval.implementation, { effort: "low", contextWindowTokens: 100000 });
  const original = f.runPlanning;
  f.runPlanning = async (...args) => args[3].resource === "assignments" ? { harness: "codex", tasks: [{ task: { id: "1.1", description: "inherits", completed: false }, assignment: { dependsOn: [], parallel: false } }] } : original(...args);
  const ui = await open(t, f); await ui.key("h"); await change(ui);
  await ui.choose(/1.1 · explain selection/);
  assert.match(ui.frame(), /Effective: codex-ok · effort low · runtime context 100000/);
  assert.match(ui.frame(), /model: feature-approval/); await ui.key("\x1b");
  await ui.choose(/1.1 · model:/); await ui.key("\x15"); await ui.key("codex-ok"); await ui.key("\r");
  await ui.choose(/1.1 · explain selection/); assert.match(ui.frame(), /Effective: codex-ok · effort low · runtime context 100000/); assert.match(ui.frame(), /model: task-setting/); await ui.key("\x1b");
  await ui.choose(/implementation · effort:/); await ui.key("\x15"); await ui.key("high"); await ui.key("\r");
  await ui.choose(/1.1 · explain selection/); assert.match(ui.frame(), /Effective: codex-ok · effort high/); assert.match(ui.frame(), /role-draft/);
  await ui.key("\x1b"); await ui.choose(/1.1 · effort:/); await ui.key("\x15"); await ui.key(":default"); await ui.key("\r");
  await ui.choose(/1.1 · contextWindowTokens:/); await ui.key("\x15"); await ui.key(":default"); await ui.key("\r");
  await ui.choose(/1.1 · explain selection/); assert.match(ui.frame(), /Effective: codex-ok · effort Inherit \/ unset · runtime context Inherit \/ unset/); assert.match(ui.frame(), /effort: harness-default/);
  await ui.key("\x1b"); await ui.choose(/1.1 · model:/); await ui.key("\x15"); await ui.key("codex-ok"); await ui.key("\r");
  await ui.choose(/1.1 · explain selection/); assert.match(ui.frame(), /Effective: codex-ok · effort Inherit \/ unset · runtime context Inherit \/ unset/);
  await ui.key("\x1b");
  for (const field of ["effort", "contextWindowTokens"]) { await ui.choose(new RegExp(`1.1 · ${field}:`)); await ui.key("\x15"); await ui.key(":inherit"); await ui.key("\r"); }
  await ui.choose(/1.1 · explain selection/); assert.match(ui.frame(), /Effective: codex-ok · effort high · runtime context 100000/);
  await ui.key("\x1b"); await ui.choose(/1.1 · model:/); await ui.key("\x15"); await ui.key("other-model"); await ui.key("\r");
  await ui.choose(/1.1 · explain selection/); assert.match(ui.frame(), /Effective: other-model · effort Inherit \/ unset · runtime context Inherit \/ unset/);
});

test("task explanation uses both project harness defaults and leaves missing choice unresolved", async t => {
  const f = fixture(); delete f.snapshot.features[0].state.approval;
  const original = f.runPlanning;
  f.runPlanning = async (...args) => args[3].resource === "assignments" ? { harness: "codex", defaults: { codex: "project-codex", claude: "project-claude" }, tasks: [{ task: { id: "1.1", description: "inherits", completed: false }, assignment: {} }] } : original(...args);
  const ui = await open(t, f); await change(ui); await ui.choose(/1.1 · explain selection/);
  assert.match(ui.frame(), /Effective: project-codex/); assert.match(ui.frame(), /model: project-default/); await ui.key("\x1b");
  await ui.choose(/Implementation harness \(change-wide\)/); await ui.key("\x15"); await ui.key("claude"); await ui.key("\r");
  await ui.choose(/1.1 · explain selection/); assert.match(ui.frame(), /Effective: project-claude/); await ui.key("\x1b");
  await ui.choose(/implementation · model:/); await ui.key("\x15"); await ui.key("session"); await ui.key("\r");
  // An unconfigured assignment without project defaults is unresolved, never an empty explicit choice.
  const { resolvePlanningTaskChoice } = await import("../dist/planning-choice.js");
  const result = resolvePlanningTaskChoice({ harness: "codex", assignment: {}, implementationSource: "unconfigured" });
  assert.equal(result.choice, undefined); assert.equal(result.requestedSource, "unresolved");
});

test("canonical source selects independent staged implementation tuples and saved catalog caches", async t => {
  const f = fixture(true), original = f.runPlanning;
  const scopes = ["first", "second"].map(featureId => ({ source: { kind: "coordination-manifest", featureId, componentId: "api" }, settings: { implementation: { harness: "codex", model: featureId, effort: "low" }, review: { harness: "claude", model: `review-${featureId}` }, repair: { harness: "codex", model: featureId } } }));
  f.runPlanning = async (...args) => {
    const request = args[3];
    if (request.resource === "assignments") return { harness: "codex", roleScopes: scopes, tasks: [{ task: { id: "1.1", description: "inherits", completed: false }, assignment: {} }] };
    if (request.resource === "catalog") { f.calls.push({ harness: args[2], request }); return { catalog: { harness: args[2], status: "unavailable", entries: [{ selector: `saved-${request.change}-${args[2]}`, provenance: ["saved"] }] }, capabilities: {} }; }
    return original(...args);
  };
  const ui = await open(t, f); await change(ui); await ui.choose(/1.1 · explain selection/); assert.match(ui.frame(), /Effective: first · effort low/); await ui.key("\x1b");
  await ui.choose(/implementation · effort:/); await ui.key("\x15"); await ui.key("high"); await ui.key("\r");
  await ui.key("2"); await ui.choose(/Refresh discovered/); assert.equal(f.calls.at(-1).request.change, "change"); assert.match(ui.frame(), /saved-change-codex/);
  await ui.key("5"); await ui.choose(/Canonical role source:/); await ui.key("\x1b[B"); await ui.key("\r");
  await ui.choose(/1.1 · explain selection/); assert.match(ui.frame(), /Effective: second · effort low/); await ui.key("\x1b");
  await ui.key("2"); assert.doesNotMatch(ui.frame(), /saved-change-codex/);
  await ui.key("5"); await ui.choose(/Canonical role source:/); await ui.key("\x1b[B"); await ui.key("\r");
  await ui.choose(/1.1 · explain selection/); assert.match(ui.frame(), /Effective: first · effort high/); assert.match(ui.frame(), /role-draft/);
});

test("catalog transport forwards selected current change and preserves one pinned change", async () => {
  const { planningCommand } = await import("../dist/dashboard-planning-transport.js");
  const selection = { kind: "local", root: "/code" };
  assert.deepEqual(planningCommand({ selection }, "codex", { resource: "catalog", change: "demo" }).argv, ["models", "--agent", "codex", "--catalog", "--change", "demo", "--json"]);
  const pinned = { feature: "f", component: "api", assignment: "a", change: "pinned" };
  const argv = planningCommand({ selection, pinned }, "claude", { resource: "catalog", change: "other" }).argv;
  assert.equal(argv.filter(value => value === "--change").length, 1); assert.equal(argv[argv.indexOf("--change") + 1], "pinned");
});

test("missing task and inherited model explain as unresolved without an invalid empty tuple", async t => {
  const f = fixture(); delete f.snapshot.features[0].state.approval;
  const original = f.runPlanning;
  f.runPlanning = async (...args) => args[3].resource === "assignments" ? { harness: "codex", tasks: [{ task: { id: "1.1", description: "unresolved", completed: false }, assignment: {} }] } : original(...args);
  const ui = await open(t, f); await change(ui); await ui.choose(/1.1 · explain selection/);
  assert.match(ui.frame(), /unresolved/); assert.doesNotMatch(ui.frame(), /invalid-choice|explicit-choice/);
});

test("pinned task explanation retains exact saved tuple rather than current role defaults", async t => {
  const f = fixture(), executionSelection = { store: "/store", feature: "product", component: "api", assignment: "assigned", change: "change" };
  f.snapshot.executionSelection = executionSelection; f.snapshot.features[0].executionScope = executionSelection;
  f.snapshot.features[0].state.approval.tasks["1.1"] = { harness: "codex", model: "PINNED-TASK", effort: "low", contextWindowTokens: 500 };
  f.snapshot.tasks = [{ id: "pinned-task", featureId: "local:change", harness: "codex", task: { id: "1.1", description: "pinned", completed: false }, assignment: { model: "CURRENT-DRIFT" }, attempts: [] }];
  const ui = await planningTerminal(t, DashboardPlanningPage, { snapshot: f.snapshot, source: "pinned", runPlanning: f.runPlanning, signal: new AbortController().signal, onClose() {}, onSaved() {} });
  await ui.key("5"); await ui.choose(/1.1 · explain selection/);
  assert.match(ui.frame(), /Effective: PINNED-TASK · effort low · runtime context 500/); assert.match(ui.frame(), /assignment-snapshot/); assert.doesNotMatch(ui.frame(), /CURRENT-DRIFT/);
});

test("saved catalog entries refresh offline per change and harness without crossing caches", async t => {
  const f = fixture(), original = f.runPlanning;
  f.snapshot.features.push({ ...f.snapshot.features[0], id: "local:other", change: "other" });
  f.runPlanning = async (...args) => {
    const request = args[3];
    if (request.resource === "catalog") { f.calls.push({ harness: args[2], request }); return { catalog: { harness: args[2], status: "unavailable", entries: [{ selector: `saved-${request.change}-${args[2]}`, provenance: ["saved"] }] }, capabilities: {} }; }
    return original(...args);
  };
  const ui = await open(t, f); await change(ui); await ui.key("2"); await ui.choose(/Refresh discovered/); assert.match(ui.frame(), /saved-change-codex/);
  await ui.key("5"); await ui.choose(/Change: change/); await ui.key("\x15"); await ui.key("other"); await ui.key("\r");
  await ui.key("2"); assert.doesNotMatch(ui.frame(), /saved-change-codex/); await ui.choose(/Refresh discovered/); assert.match(ui.frame(), /saved-other-codex/);
  await ui.key("h"); assert.doesNotMatch(ui.frame(), /saved-other-codex/); await ui.key("2"); await ui.choose(/Refresh discovered/); assert.match(ui.frame(), /saved-other-claude/);
  assert.deepEqual(f.calls.filter(call => call.request.resource === "catalog").map(call => [call.harness, call.request.change]), [["codex", "change"], ["codex", "other"], ["claude", "other"]]);
});

test("task policy follows actual and staged implementation harness while browsing another harness", async t => {
  const f = fixture(), ui = await open(t, f); await ui.key("h"); await change(ui);
  await ui.choose(/1.1 · model:/); await ui.key("\x15"); await ui.key("claude-only"); await ui.key("\r"); assert.match(ui.frame(), /blocked by access policy/); await ui.key("\x1b");
  await ui.choose(/1.1 · apply profile/); await ui.key("claude-profile"); await ui.key("\r"); assert.match(ui.frame(), /Choose a profile ID/); await ui.key("\x1b");
  await ui.choose(/1.1 · explain selection/); assert.match(ui.frame(), /blocked/); await ui.key("\x1b");
  await ui.choose(/Task type filter:/); await ui.key("\x1b[B"); assert.match(ui.frame(), /code/); await ui.key("\x1b");
  await ui.choose(/Implementation harness \(change-wide\)/); await ui.key("\x15"); await ui.key("claude"); await ui.key("\r");
  await ui.choose(/Preview task assignment/); const cleared = f.calls.at(-1).request.patch.changes;
  for (const field of ["model", "effort", "contextWindowTokens", "taskType"]) assert.equal(cleared.find(e => e.path[2] === field).remove, true);
  await ui.key("\x1b"); await ui.choose(/Task type filter:/); await ui.key("\x1b[B"); assert.match(ui.frame(), /prose/); await ui.key("\x1b");
  await ui.choose(/1.1 · apply profile/); await ui.key("claude-profile"); await ui.key("\r"); await ui.choose(/Preview task assignment/);
  const patch = f.calls.at(-1).request.patch.changes; assert.equal(patch.find(e => e.path[0] === "agent").value, "claude"); assert.equal(patch.find(e => e.path[2] === "model").value, "claude-only"); assert.equal(patch.find(e => e.path[2] === "effort").value, null); assert.equal(patch.find(e => e.path[2] === "contextWindowTokens").value, 8000);
});

test("canonical Store task cannot borrow same-name local baseline active session or approved tuple", async t => {
  const f = fixture(true); f.snapshot.tasks.push({ id: "local-task", featureId: "local:change", task: { id: "1.1", completed: false }, satisfied: true, attempts: [{ id: "LOCAL-ATTEMPT", phase: "running", settings: { model: "local" } }] }); f.snapshot.sessions.push({ featureId: "local:change", phase: "running" });
  const ui = await open(t, f); await change(ui); await ui.choose(/1.1 · model:/); assert.match(ui.frame(), /:inherit removes override/); await ui.key("\x1b");
  await ui.choose(/Select all unfinished/); await ui.choose(/Bulk apply complete/); assert.match(ui.frame(), /Apply complete profile tuple/); await ui.key("\x1b");
  await ui.choose(/1.1 · explain selection/); assert.doesNotMatch(ui.frame(), /LOCAL-APPROVED|LOCAL-ATTEMPT/); assert.match(ui.frame(), /Approved: null/);
});

test("role numeric and profile context reject own-harness unsupported evidence without hiding saved tuple", async t => {
  const f = fixture(), ui = await open(t, f); await ui.key("h"); await ui.key("2"); await ui.choose(/Refresh discovered/); await change(ui);
  await ui.choose(/review · contextWindowTokens:/); await ui.key("\x15"); await ui.key("4096"); await ui.key("\r"); assert.match(ui.frame(), /Claude context override unavailable/); await ui.key("\x1b");
  await ui.key("h"); await ui.key("5");
  await ui.choose(/review · refresh capability evidence/); assert.equal(f.calls.at(-1).harness, "claude");
  await ui.choose(/review · apply complete profile/); await ui.key("claude-profile"); await ui.key("\r"); assert.match(ui.frame(), /Claude context override unavailable/); await ui.key("\x1b");
  await ui.choose(/review · contextWindowTokens:/); assert.match(ui.frame(), /2048/);
  await ui.key("\x1b"); await ui.choose(/review · future role draft/); assert.match(ui.frame(), /Claude context override unavailable/); assert.match(ui.frame(), /2048/);
});

test("task capabilities follow staged harness and never borrow policy-browser discovery", async t => {
  const f = fixture(), ui = await open(t, f); await ui.key("h"); await ui.key("2"); await ui.choose(/Refresh discovered/); await change(ui);
  await ui.choose(/Refresh implementation capability/); assert.equal(f.calls.at(-1).harness, "codex");
  await ui.choose(/1.1 · contextWindowTokens:/); await ui.key("\x15"); await ui.key("5000"); await ui.key("\r"); assert.match(ui.frame(), /Draft staged/);
  await ui.choose(/Implementation harness \(change-wide\)/); await ui.key("\x15"); await ui.key("claude"); await ui.key("\r");
  await ui.choose(/Refresh implementation capability/); assert.equal(f.calls.at(-1).harness, "claude");
  await ui.choose(/1.1 · contextWindowTokens:/); await ui.key("5000"); await ui.key("\r"); assert.match(ui.frame(), /Claude context override unavailable/); await ui.key("\x1b");
  await ui.choose(/1.1 · apply profile/); await ui.key("claude-profile"); await ui.key("\r"); assert.match(ui.frame(), /Claude context override unavailable/);
});

test("capability projection never turns configured metadata or unknown context into provider evidence", async () => {
  const { planningCapabilitySnapshot } = await import("../dist/dashboard-planning-forms.js");
  assert.equal(planningCapabilitySnapshot(undefined), undefined);
  const evidence = planningCapabilitySnapshot({ catalog: { status: "partial", exhaustive: true, entries: [{ selector: "manual", provenance: ["configured"], declaredContextWindowTokens: 64000 }, { selector: "actual", provenance: ["discovered"], discoveredContextWindowTokens: 32000 }] }, capabilities: {} });
  assert.equal(evidence.exhaustive, false); assert.equal(evidence.contextOverrideSupported, undefined); assert.deepEqual(evidence.models.map(m => m.selector), ["actual"]); assert.equal(evidence.models[0].maxContextWindowTokens, 32000);
});


test("Copilot persisted tier and effort edits retain catalog rows while selector changes evict them", async t => {
  const f = fixture(), original = f.runPlanning;
  const input = { harness: "copilot", defaults: { copilot: "offline" }, tasks: [{ task: { id: "1.1", description: "copilot", completed: false }, assignment: { model: "offline", contextTier: "default", effort: "low" } }], roleScopes: [] };
  let digest = "first", fetchedAt = "one", allowedEfforts = ["low"];
  f.runPlanning = async (...args) => {
    const request = args[3];
    if (request.resource === "assignments") return structuredClone(input);
    if (request.resource === "policy") { const result = await original(...args); result.document.sourceDigest = digest; return result; }
    if (request.resource === "catalog") return { capabilities: { contextTier: { status: "conditional" } }, catalog: { harness: "copilot", status: "available", exhaustive: false, fetchedAt, entries: [{ selector: "offline", label: "retained-copilot", provenance: ["discovered"], efforts: allowedEfforts, contextTiers: ["default", "long_context"] }] } };
    return original(...args);
  };
  const props = { snapshot: f.snapshot, runPlanning: f.runPlanning, signal: new AbortController().signal, onClose() {}, onSaved() {} };
  const ui = await planningTerminal(t, DashboardPlanningPage, props);
  await ui.key("h"); await ui.key("h"); await change(ui); await ui.key("2"); await ui.choose(/Refresh discovered/);
  assert.match(ui.frame(), /retained-copilot/);
  await ui.key("5"); await ui.choose(/1.1 · explain selection/); assert.match(ui.output(), /provider verified/); await ui.key("\x1b");
  fetchedAt = "timestamp-only"; await ui.key("2"); await ui.choose(/Refresh discovered/);
  await ui.key("5"); await ui.choose(/1.1 · explain selection/); assert.match(ui.frame(), /provider verified/); await ui.key("\x1b");
  allowedEfforts = ["high"]; await ui.key("2"); await ui.choose(/Refresh discovered/);
  await ui.key("5"); await ui.choose(/1.1 · explain selection/); assert.match(ui.output(), /unsupported-effort/); await ui.key("\x1b"); await ui.key("2");
  input.tasks[0].assignment.contextTier = "long_context"; input.tasks[0].assignment.effort = "high"; digest = "runtime-only";
  await ui.rerender({ ...props, snapshot: { ...f.snapshot, collectedAt: "two" } });
  assert.match(ui.frame(), /retained-copilot/);
  fetchedAt = "two"; await ui.choose(/Refresh discovered/); assert.match(ui.frame(), /retained-copilot/);
  input.defaults.copilot = "new-selector";
  await ui.rerender({ ...props, snapshot: { ...f.snapshot, collectedAt: "three" } });
  assert.doesNotMatch(ui.frame(), /retained-copilot/);
});


for (const source of ["role", "project default"]) test(`inherited task model effort controls use ${source} evidence and current explicit model`, async t => {
  const f = fixture(), original = f.runPlanning;
  if (source === "role") f.snapshot.features[0].state.approval.implementation = { harness: "copilot", model: "inherited", effort: "high" };
  else delete f.snapshot.features[0].state.approval;
  f.runPlanning = async (...args) => {
    const request = args[3];
    if (request.resource === "assignments") return { harness: "copilot", defaults: { copilot: "inherited" }, tasks: [{ task: { id: "1.1", description: "inherits model", completed: false }, assignment: {} }] };
    if (request.resource === "catalog") return { capabilities: {}, catalog: { harness: "copilot", status: "available", entries: [{ selector: "inherited", provenance: ["discovered"], efforts: ["high"] }, { selector: "different", provenance: ["discovered"], efforts: ["low"] }] } };
    return original(...args);
  };
  const ui = await open(t, f); await change(ui); await ui.choose(/Refresh implementation capability/);
  await ui.choose(/1.1 · effort:/); assert.match(ui.frame(), /model support: high/);
  for (let i = 0; i < 3; i++) await ui.key("\x1b[B");
  assert.match(ui.frame(), /high▌/); await ui.key("\x1b");
  await ui.choose(/1.1 · model:/); await ui.key("different"); await ui.key("\r");
  await ui.choose(/1.1 · effort:/); assert.match(ui.frame(), /model support: low/);
  for (let i = 0; i < 3; i++) await ui.key("\x1b[B");
  assert.match(ui.frame(), /low▌/); await ui.key("\x1b");
  await ui.choose(/1.1 · model:/); await ui.key("\x15"); await ui.key(":inherit"); await ui.key("\r");
  await ui.choose(/1.1 · effort:/); assert.match(ui.frame(), /model support: high/);
});
