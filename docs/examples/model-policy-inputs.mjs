// Illustrative selectors are placeholders, never provider defaults or entitlements.
// Supply exact selectors and supported effort from the selected project's catalog.
// Numeric capacities below illustrate project metadata and are not provider claims.
export function policyInputs({ codexModel, codexEffort, claudeModel }) {
  for (const value of [codexModel, codexEffort, claudeModel])
    if (typeof value !== "string" || !value.trim() || /[\x00-\x1f\x7f]/.test(value)) throw Error("Supply catalog-checked selectors and effort");
  const codex = {
    access: { mode: "allowlist", allow: [codexModel], deny: [] },
    models: [{ selector: codexModel, declaredContextWindowTokens: 200000, allowedEfforts: [codexEffort], allowDefaultEffort: false }],
    profiles: [{ id: "routine", model: codexModel, effort: codexEffort },
      { id: "bounded-context", model: codexModel, effort: codexEffort, contextWindowTokens: 100000 }],
    taskTypes: [{ id: "routine", label: "Bounded routine change" }],
    defaults: { implementation: "routine", review: "routine", repair: "routine", planning: "routine" },
    rules: [{ id: "routine-implementation", role: "implementation", taskType: "routine", allowedProfiles: ["routine", "bounded-context"], recommendedProfile: "routine", reason: "Clear acceptance checks and bounded scope" }],
  };
  const claude = { access: { mode: "open", deny: [] },
    profiles: [{ id: "intentional-default", model: claudeModel }],
    defaults: { implementation: "intentional-default", review: "intentional-default", repair: "intentional-default" } };
  return {
    policy: { version: 1, harnesses: { codex, claude } },
    policyPatch: { changes: [{ path: ["harnesses", "codex"], value: codex }, { path: ["harnesses", "claude"], value: claude }] },
    execution: { version: 2, agent: "codex", tasks: { "1.1": { model: codexModel, effort: codexEffort, taskType: "routine", dependsOn: [], parallel: false } } },
    roles: Object.fromEntries(["implementation", "review", "repair"].map(role => [role, { harness: "codex", model: codexModel, effort: codexEffort }])),
    // Full profile application clears prior runtime overrides intentionally.
    clearContextPatch: { changes: [{ path: ["tasks", "1.1", "model"], value: codexModel },
      { path: ["tasks", "1.1", "effort"], value: codexEffort }, { path: ["tasks", "1.1", "contextWindowTokens"], value: null }] },
  };
}
