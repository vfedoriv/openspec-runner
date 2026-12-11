import test from "node:test";
import assert from "node:assert/strict";
import { parseModelPolicy, evaluateModelPolicy, materializeProfile } from "../dist/model-policy.js";
import { modelPolicySettingsPatch } from "../dist/model-policy-settings.js";
const parse = (scope, harness = "copilot") => parseModelPolicy(JSON.stringify({ version: 1, harnesses: { [harness]: scope } }));
const decide = (choice, extra = {}) => evaluateModelPolicy({ subject: "task", role: "implementation", harness: "copilot", choice, ...extra });
const scope = {
  access: { mode: "allowlist", allow: ["ModelX", "denied"], deny: ["denied"] }, profiles: [
    { id: "careful", model: "ModelX", effort: "high", contextTier: "long_context" }, { id: "plain", model: "ModelX" }
  ], taskTypes: [{ id: "state" }], rules: [
    { id: "role", role: "implementation", allowedProfiles: ["careful", "plain"] }, { id: "typed", role: "implementation", taskType: "state", allowedProfiles: ["careful"] }
  ]
};
test("Copilot intersects exact selectors, deny and complete typed profile tuples", () => {
  const policy = parse(scope);
  assert.equal(materializeProfile(policy, "copilot", "careful").contextTier, "long_context");
  assert.equal(Object.hasOwn(materializeProfile(policy, "copilot", "plain"), "contextTier"), false);
  for (const [choice, allowed] of [
    [{ model: "ModelX", effort: "high", contextTier: "long_context" }, true], [{ model: "ModelX", effort: "high" }, false], [{ model: "modelx", effort: "high", contextTier: "long_context" }, false], [{ model: "denied" }, false]
  ])
    assert.equal(decide(choice, { policy, taskType: "state" }).allowed, allowed);
  assert.equal(decide({ model: "ModelX" }, { policy }).allowed, false);
});
test("Copilot rejects reserved routing and invalid dimensions without discovery", () => {
  for (const model of ["auto", "fusion"]) {
    assert.equal(decide({ model }).allowed, false);
    assert.throws(() => parse({ profiles: [{ id: "x", model }] }));
  }
  for (const model of ["AUTO", "Fusion", "ModelX", "modelx"])
    assert.equal(decide({ model }).allowed, true);
  for (const choice of [
    { model: "ModelX", contextWindowTokens: 100 }, { model: "ModelX", contextTier: "bad" }, { model: "ModelX", contextTier: null }, { model: "ModelX", effort: "extreme" }, { model: "ModelX", contextTier: "default", contextWindowTokens: 100 }
  ])
    assert.equal(decide(choice).allowed, false);
  for (const harness of ["codex", "claude", "copilot-vscode"]) {
    assert.throws(() => parse({ profiles: [{ id: "x", model: "ModelX", contextTier: "default" }] }, harness));
    assert.equal(decide({ model: "ModelX", contextTier: "default" }, { harness }).allowed, false);
  }
  for (const field of ["model", "effort", "contextTier", "contextWindowTokens"])
    assert.throws(() => parse({ profiles: [{ id: "x", model: "ModelX", [field]: null }] }));
  assert.throws(() => parse({ profiles: [{ id: "x", model: "ModelX", contextWindowTokens: 100 }] }));
});
test("fresh capability incompatibility blocks, unknown metadata and manual capacity never certify", () => {
  const choice = { model: "ModelX", effort: "high", contextTier: "long_context" };
  assert.equal(decide(choice, { capabilities: { status: "unavailable", exhaustive: false, models: [] } }).verification, "unverified");
  const policy = parse({ models: [{ selector: "ModelX", label: "auto", declaredContextWindowTokens: 999999 }] });
  assert.equal(decide(choice, {
    policy, capabilities: { status: "available", exhaustive: false, models: [{ selector: "ModelX" }] }
  }).verification, "unverified");
  const capabilities = {
    status: "available", exhaustive: false, contextTierOverrideSupported: true, models: [{ selector: "ModelX", allowedEfforts: ["high"], contextTiers: ["long_context"] }]
  };
  assert.equal(decide(choice, { capabilities }).verification, "verified");
  for (const patch of [{ allowedEfforts: [] }, { contextTiers: [] }]) {
    const cap = { ...capabilities, models: [{ ...capabilities.models[0], ...patch }] };
    assert.equal(decide(choice, { capabilities: cap }).allowed, false);
    assert.equal(decide(choice, { capabilities: { ...cap, fresh: false } }).allowed, true);
    assert.equal(decide(choice, { capabilities: { ...cap, fresh: false } }).verification, "unverified");
  }
  assert.equal(decide(choice, { capabilities: { ...capabilities, contextTierOverrideSupported: false } }).allowed, false);
  assert.equal(decide({ model: "ModelX", contextTier: "default" }, { capabilities }).allowed, false);
  assert.equal(decide({ model: "ModelX" }, { capabilities }).allowed, true);
  assert.equal(decide(choice).fieldSources.contextTier, "explicit-choice");
});
test("typed policy patches allow Copilot tiers and preserve omission/default distinction", () => {
  const bytes = Buffer.from(JSON.stringify({ version: 1, harnesses: { copilot: { profiles: [{ id: "plain", model: "ModelX" }] } } }));
  const result = modelPolicySettingsPatch(bytes, {
    changes: [{ path: ["harnesses", "copilot", "profiles", "plain", "contextTier"], value: "default" }]
  });
  assert.equal(materializeProfile(result.effective, "copilot", "plain").contextTier, "default");
});
import { getHarness } from "../dist/harnesses/registry.js";
import { modelCatalog } from "../dist/model-catalog.js";
test("Copilot catalog preserves offline selectors and only verified metadata fields", async () => {
  const adapter = getHarness("copilot"), original = adapter.models;
  const options = {
    models: [
      {
        selector: "ModelX", label: "Manual", declaredContextWindowTokens: 999999, allowDefaultEffort: true
      }
    ], savedSelectors: ["saved"]
  };
  try {
    adapter.models = async () => ({ status: "unavailable", exhaustive: false, models: [] });
    const offline = await modelCatalog("copilot", "scope", undefined, false, options);
    assert.deepEqual(offline.entries.map(row => row.selector), ["ModelX", "saved"]);
    assert.equal(offline.entries[0].effortSupport, undefined);
    adapter.models = async () => ({
      status: "available", exhaustive: false, models: [
        {
          id: "ModelX", name: "Provider", supportedReasoningEfforts: ["high"], defaultReasoningEffort: "high", supportedContextTiers: ["long_context"], capabilities: { supports: { reasoningEffort: true }, limits: { max_context_window_tokens: 200000 } }
        }, {
          id: "empty", supportedReasoningEfforts: [], supportedContextTiers: [], capabilities: { supports: { reasoningEffort: false } }
        }, {
          id: "malformed", supportedReasoningEfforts: ["high", null], supportedContextTiers: ["default", "unknown"]
        }
      ]
    });
    const catalog = await modelCatalog("copilot", "scope", undefined, false, options);
    const row = catalog.entries.find(row => row.selector === "ModelX");
    assert.equal(row.label, "Manual");
    assert.equal(row.providerLabel, "Provider");
    assert.equal(row.selector, "ModelX");
    assert.deepEqual(row.provenance, ["configured", "discovered"]);
    assert.equal(row.declaredContextWindowTokens, 999999);
    assert.equal(row.discoveredContextWindowTokens, 200000);
    assert.deepEqual(row.efforts, ["high"]);
    assert.equal(row.defaultEffort, "high");
    assert.deepEqual(row.contextTiers, ["long_context"]);
    assert.equal(row.effortSupport, "supported");
    const empty = catalog.entries.find(row => row.selector === "empty");
    assert.deepEqual(empty.efforts, []);
    assert.deepEqual(empty.contextTiers, []);
    assert.equal(empty.effortSupport, "unsupported");
    const malformed = catalog.entries.find(row => row.selector === "malformed");
    assert.equal(malformed.efforts, undefined);
    assert.equal(malformed.contextTiers, undefined);
    assert.equal(malformed.effortSupport, "unknown");
  }
  finally {
    adapter.models = original;
  }
});

test("README Copilot example parses tiers and distinguishes omission from explicit default", async () => {
  const { readFile } = await import("node:fs/promises");
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  const example = [...readme.matchAll(/```json\r?\n([\s\S]*?)```/g)]
    .map(match => { try { return JSON.parse(match[1]); } catch { return undefined; } })
    .find(value => value?.harnesses?.copilot?.profiles?.some(profile => profile.id === "careful"));
  assert.ok(example, "README includes the Copilot policy example");
  const policy = parseModelPolicy(JSON.stringify(example));
  assert.equal(materializeProfile(policy, "copilot", "careful").contextTier, "long_context");
  assert.equal(Object.hasOwn(materializeProfile(policy, "copilot", "plain"), "contextTier"), false);
  assert.equal(materializeProfile(policy, "copilot", "explicit-default").contextTier, "default");
  const invalid = structuredClone(example);
  invalid.harnesses.copilot.profiles[0].contextWindowTokens = 200000;
  assert.throws(() => parseModelPolicy(JSON.stringify(invalid)), /Invalid Copilot profile tuple/);
  delete invalid.harnesses.copilot.profiles[0].contextTier;
  assert.throws(() => parseModelPolicy(JSON.stringify(invalid)), /Invalid Copilot profile tuple/);
});
