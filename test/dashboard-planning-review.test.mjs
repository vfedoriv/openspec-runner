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
