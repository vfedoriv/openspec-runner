import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModelPolicySnapshot } from "../dist/model-policy.js";
import { readExecutionProfiles, proposeExecutionProfile } from "../dist/execution-profiles.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "templates-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "openspec"));
  assert.deepEqual(readExecutionProfiles(root).profiles, []);
  return yaml => {
    writeFileSync(join(root, "openspec/execution-profiles.yaml"), yaml);
    return readExecutionProfiles(root);
  };
}

test("model policy and complete explicit tuples override profile suggestions", t => {
  const read = fixture(t);
  const catalog = read(`version: 1
profiles:
  careful:
    requireIndependentReview: true
    roles:
      implementation: { harness: codex, modelProfile: careful }
      review: { harness: codex, modelProfile: careful }
      repair: { harness: copilot, modelProfile: careful }`);
  const plan = { agent: "codex", assignments: { a: { model: "blocked", dependsOn: [], parallel: false } },
    tasks: [{ id: "a" }], config: { agents: {}, verifyIntegration: [] },
    modelPolicy: createModelPolicySnapshot({ version: 1, harnesses: {
      codex: { profiles: [{ id: "careful", model: "worker", effort: "high" }], access: { deny: ["blocked"] } },
      copilot: { profiles: [{ id: "careful", model: "fix", contextTier: "long_context" }] },
    } }) };
  const input = { catalog, plan, id: "careful", managed: true, settings: { review: { harness: "claude", model: "approved-reviewer" } } };
  const denied = proposeExecutionProfile(input);
  assert.equal(denied.canApply, false);
  assert.match(denied.diagnostics.join(), /denied/i);
  delete plan.assignments.a.model;
  const draft = proposeExecutionProfile(input);
  assert.equal(draft.canApply, true, draft.diagnostics.join());
  assert.equal(draft.roles.review.model, "approved-reviewer");
  assert.equal(draft.roles.review.effort, undefined);
  assert.equal(draft.roles.repair.contextTier, "long_context");
  assert.equal(proposeExecutionProfile({ ...input, managed: false }).canApply, false);
});

test("catalog is closed and rejects aliases, duplicates and unsafe values", t => {
  const read = fixture(t);
  for (const value of ["{}", "{maxParallel: 0}", "{maxFixRounds: -1}", "{setup: []}", "{requireIndependentReview: false}",
    "{maxParallel: 1, maxParallel: 2}", "{requiredChecks: [&cmd [test], *cmd]}", "{requiredChecks: [test]}",
    "{roles: {review: {harness: copilot-vscode, modelProfile: x}}}"]) {
    assert.throws(() => read("version: 1\nprofiles:\n  careful: " + value));
  }
});

test("model changes retain narrower Copilot tool permissions and expose effective task options", t => {
  const read = fixture(t);
  const ref = { harness: "copilot", modelProfile: "next" };
  const catalog = read(JSON.stringify({ version: 1, profiles: { next: { roles: { implementation: ref, review: ref, repair: ref } } } }));
  const plan = { agent: "copilot", tasks: [{ id: "a" }], assignments: { a: {} },
    config: { agents: { copilot: { defaultModel: "old", allowedTools: ["read", "write"] } }, verifyIntegration: [] },
    modelPolicy: createModelPolicySnapshot({ version: 1, harnesses: { copilot: { profiles: [{ id: "next", model: "new" }] } } }) };
  const previous = { harness: "copilot", model: "old", effort: "high", options: { allowedTools: ["read"] } };
  const input = { plan, id: "next", managed: true, settings: {}, catalog };
  const draft = proposeExecutionProfile({ ...input, defaults: { implementation: previous } });
  assert.equal(draft.canApply, true, draft.diagnostics.join());
  assert.equal(draft.roles.implementation.effort, undefined);
  assert.deepEqual(draft.roles.implementation.options.allowedTools, ["read"]);
  assert.deepEqual(draft.tasks.a.options.allowedTools, ["read"]);
  assert.deepEqual(proposeExecutionProfile(input).tasks.a.options.allowedTools, ["read", "write"]);
});

test("unsupported Claude context blocks offline profile preview", t => {
  const read = fixture(t);
  const ref = { harness: "claude", modelProfile: "big" };
  const catalog = read(JSON.stringify({ version: 1, profiles: { big: { roles: { implementation: ref, review: ref, repair: ref } } } }));
  const plan = { agent: "claude", tasks: [], config: { agents: {}, verifyIntegration: [] },
    modelPolicy: createModelPolicySnapshot({ version: 1, harnesses: { claude: { profiles: [{ id: "big", model: "a", contextWindowTokens: 100 }] } } }) };
  const draft = proposeExecutionProfile({ catalog, plan, id: "big", settings: {}, managed: true });
  assert.equal(draft.canApply, false);
  assert.match(draft.diagnostics.join(), /context override/i);
});
