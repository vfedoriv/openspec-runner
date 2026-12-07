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
