import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("bundled planning rule separators are valid UTF-8", () => {
  for (const harness of ["codex", "claude"]) {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(new URL(`../harnesses/${harness}/planning-rules.md`, import.meta.url)));
    assert.equal(text.includes("\ufffd"), false);
  }
});

test("Planning is a top-level destination without a selected change or Store", async () => {
  const { dashboardViews } = await import("../dist/dashboard-view.js");
  assert.ok(dashboardViews.includes("Planning"));
});

test("deny protects saved catalog fallback and empty allowlist; decision caches isolate source and policy digest", async () => {
  const { catalogEntries, catalogSelectorAllowed, planningCatalogKey } = await import("../dist/dashboard-catalog.js");
  const { planningDecisionKey } = await import("../dist/dashboard-planning-forms.js");
  const catalog = { harness: "codex", entries: [], policy: { version: 1, harnesses: { codex: { access: { mode: "open", allow: ["blocked"], deny: ["blocked"] } } } } };
  const entries = catalogEntries(catalog, { tasks: [{ harness: "codex", assignment: { model: "blocked" } }] }, "codex");
  assert.equal(entries[0].selector, "blocked"); assert.equal(catalogSelectorAllowed(catalog, entries[0].selector), false);
  catalog.policy.harnesses.codex.access = { mode: "allowlist", allow: [], deny: [] };
  assert.equal(catalogSelectorAllowed(catalog, "offline"), false);
  assert.notEqual(planningCatalogKey("root", "codex", "shared", "a"), planningCatalogKey("root", "codex", "shared", "b"));
  assert.notEqual(planningDecisionKey("scope", "codex", "digest", { featureId: "one" }, "review"), planningDecisionKey("scope", "codex", "digest", { featureId: "two" }, "review"));
});

test("typed planning forms expose every policy collection and complete profile tuples", async () => {
  const forms = await import("../dist/dashboard-planning-forms.js");
  const policy = forms.emptyPlanningHarness();
  policy.models.push({ selector: "offline", allowDefaultEffort: true });
  policy.profiles.push({ id: "small", model: "offline" });
  assert.ok(forms.planningPolicyFields(policy, "Models").some(f => f.path.at(-1) === "declaredContextWindowTokens"));
  assert.ok(forms.planningPolicyFields(policy, "Access").some(f => f.path.at(-1) === "deny"));
  assert.ok(forms.planningPolicyFields(policy, "Profiles & mappings").some(f => f.path.at(-1) === "contextWindowTokens"));
  assert.deepEqual(forms.planningProfilePatch(["1.1"], policy.profiles[0]).changes, [
    { path: ["tasks", "1.1", "model"], value: "offline" },
    { path: ["tasks", "1.1", "effort"], value: null },
    { path: ["tasks", "1.1", "contextWindowTokens"], value: null },
  ]);
});


test("Copilot complete profiles clear omitted task tier and selector inputs ignore runtime dimensions", async () => {
  const forms = await import("../dist/dashboard-planning-forms.js");
  const patch = forms.planningProfilePatch(["1.1"], { id: "plain", model: "offline" }, "copilot");
  assert.deepEqual(patch.changes.at(-1), { path: ["tasks", "1.1", "contextTier"], value: null });
  const first = { defaults: { copilot: "one" }, tasks: [{ task: { id: "1.1" }, assignment: { model: "one", effort: "low", contextTier: "default" } }] };
  assert.notEqual(forms.planningCatalogInputs(first), forms.planningCatalogInputs({ ...first, defaults: { copilot: "two" } }));
  assert.equal(forms.planningCatalogInputs(first), forms.planningCatalogInputs({ ...first, tasks: [{ task: { id: "1.1" }, assignment: { model: "one", effort: "high", contextTier: "long_context" } }] }));
});

test("Copilot task resolution distinguishes explicit, inherited and harness-default tier provenance", async () => {
  const { resolvePlanningTaskChoice } = await import("../dist/planning-choice.js");
  const base = { harness: "copilot", implementation: { harness: "copilot", model: "offline", contextTier: "long_context" }, implementationSource: "role-draft" };
  assert.equal(resolvePlanningTaskChoice({ ...base, assignment: {} }).fieldSources.contextTier, "role-draft");
  assert.equal(resolvePlanningTaskChoice({ ...base, assignment: { contextTier: null } }).fieldSources.contextTier, "harness-default");
  assert.equal(resolvePlanningTaskChoice({ ...base, assignment: { contextTier: "default" } }).fieldSources.contextTier, "task-setting");
});


test("Copilot deployment tier evidence survives unavailable catalog and conditional metadata narrows choices", async () => {
  const { planningCapabilitySnapshot, planningExplain } = await import("../dist/dashboard-planning-forms.js");
  const catalog = { harness: "copilot", status: "unavailable", entries: [] };
  const unsupported = planningCapabilitySnapshot({ catalog, capabilities: { contextTier: { status: "unsupported" } } });
  assert.equal(unsupported.status, "available");
  assert.equal(unsupported.contextTierOverrideSupported, false);
  assert.equal(planningExplain(undefined, "copilot", "implementation", { model: "offline", contextTier: "default" }, undefined, "task", unsupported).allowed, false);
  const conditional = planningCapabilitySnapshot({ catalog: { ...catalog, status: "available", entries: [{ selector: "offline", provenance: ["discovered"], efforts: ["high"], contextTiers: ["default"] }] }, capabilities: { contextTier: { status: "conditional" } } });
  assert.equal(conditional.contextTierOverrideSupported, true);
  assert.equal(planningExplain(undefined, "copilot", "implementation", { model: "offline", effort: "high", contextTier: "default" }, undefined, "task", conditional).verification, "verified");
});

test("conflict scans require explicit read-only planning scope", async () => {
  const { planningCommand } = await import("../dist/dashboard-planning-transport.js");
  const scan = (selection, request) => planningCommand({ selection }, "codex", { resource: "conflicts", ...request }).argv;
  assert.deepEqual(scan({ kind: "local", root: "." }, { change: "demo" }), ["conflicts", "demo", "--json"]);
  const store = { kind: "store", storeRoot: "/store" };
  assert.throws(() => scan(store, { featureId: "demo" }));
  assert.deepEqual(scan(store, { featureId: "demo", map: "/map" }), ["conflicts", "--feature", "demo", "--store", "/store", "--map", "/map", "--json"]);
});

test("conflict evidence survives unchanged polls and expires on map or plan revision", async t => {
  const { conflictRevision } = await import("../dist/dashboard-planning-reader.js");
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const store = mkdtempSync(join(tmpdir(), "revision-"));
  t.after(() => rmSync(store, { recursive: true, force: true }));
  const map = join(store, "map.json");
  writeFileSync(map, '{"api":"first"}');
  const snapshot = { storeContext: { store, map }, collectedAt: "a", features: [{ id: "f", coordination: { head: "1" } }] };
  const key = () => conflictRevision(snapshot, { kind: "store", storeRoot: store }, "");
  const first = key();
  snapshot.collectedAt = "b";
  assert.equal(first, key());
  writeFileSync(map, '{"api":"other"}');
  const second = key();
  assert.notEqual(first, second);
  snapshot.features[0].coordination.head = "2";
  assert.notEqual(second, key());
});

test("unregistered sibling edits and mapped checkout commits expire scan evidence", async t => {
  const { conflictRevision } = await import("../dist/dashboard-planning-reader.js");
  const { mkdirSync, mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { git } = await import("./helpers/feature-fixture.mjs");
  const root = mkdtempSync(join(tmpdir(), "scan-key-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "openspec/changes/peer");
  mkdirSync(dir, { recursive: true });
  const map = join(root, "map.json");
  writeFileSync(map, JSON.stringify({ api: root }));
  const snapshot = { features: [], storeContext: { store: root, map } };
  const local = () => conflictRevision(snapshot, { kind: "local", root }, "demo");
  const shared = () => conflictRevision(snapshot, { kind: "store", storeRoot: root }, "");
  writeFileSync(join(dir, "proposal.md"), "first");
  const key = local();
  writeFileSync(join(dir, "proposal.md"), "second");
  assert.notEqual(local(), key);
  git(root, "init", "-q");
  const before = shared();
  git(root, "-c", "user.email=test@example.test", "-c", "user.name=Test", "commit", "--allow-empty", "-m", "base");
  assert.notEqual(shared(), before);
});
