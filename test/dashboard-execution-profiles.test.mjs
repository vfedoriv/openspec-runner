import test from "node:test";
import assert from "node:assert/strict";
import { planningCommand } from "../dist/dashboard-planning-transport.js";
import { executionTemplateView } from "../dist/dashboard-planning-forms.js";

test("selection previews source and conflicts without saving or running checks", () => {
  const selection = { kind: "store", storeRoot: "/store", componentId: "api" };
  const request = { resource: "template", profile: "careful", featureId: "product", change: "demo", settings: { review: { harness: "claude", model: "r" } } };
  const command = planningCommand({ selection }, "codex", request);
  assert.deepEqual(command.argv, ["execution-profile", "preview", "demo", "--profile", "careful", "--store", "/store", "--component", "api", "--feature", "product", "--file", "-", "--dry-run", "--json"]);
  assert.deepEqual(JSON.parse(command.stdin), request.settings);
  assert.equal(command.mutation, false);
  assert.throws(() => planningCommand({ selection, pinned: {} }, "codex", request));
  const view = executionTemplateView({ id: "careful", sourceDigest: "abc", canApply: false, roles: {}, sources: {}, tasks: {},
    diagnostics: ["Missing required check"], projectImpact: ["other-feature"], projectPatch: { changes: [] } });
  assert.equal(view.selectedExecutionProfile, "careful");
  assert.equal(view.canApprove, false);
  assert.match(view.lines.join(), /abc.*other-feature.*Missing required check/);
});
