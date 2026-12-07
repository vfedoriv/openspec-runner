import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
const root = new URL("../", import.meta.url);
test("policy workflow and checked guide assets are included by package file roots", () => {
  const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
  for (const path of ["skills/openspec-runner-plan/SKILL.md", "harnesses/codex/planning-rules.md", "harnesses/claude/planning-rules.md", "docs/model-policy-guide.md", "docs/examples/model-policy-inputs.mjs", "docs/verification/2026-12-07-model-policy.md"]) {
    assert.ok(pkg.files.includes(path.split("/")[0]), path); assert.ok(existsSync(new URL(path, root)), path);
  }
  const skill = readFileSync(new URL("skills/openspec-runner-plan/SKILL.md", root), "utf8");
  assert.match(skill, /taskType/); assert.match(skill, /recommend-models/); assert.doesNotMatch(skill, /Version-1 Codex plans remain supported/);
});
