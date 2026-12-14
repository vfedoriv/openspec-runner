import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "./helpers/store-planning-fixture.mjs";
import { createPlanningSupplement, editPlanningRulesPointer, readPlanningSupplement, editPlanningSupplement } from "../dist/planning-rules-settings.js";
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "guidance-settings-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-b", "main"); git(root, "config", "user.name", "Test"); git(root, "config", "user.email", "test@example.test");
  mkdirSync(join(root, "openspec")); writeFileSync(join(root, "openspec/runner.yaml"), "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\n  claude:\n    defaultModel: sonnet\n");
  return { root, selection: { kind: "local", root } };
}
test("supplement creation and pointer publication are independent; failed pointer retains inactive content", t => {
  const f = fixture(t), options = { selection: f.selection, harness: "codex", content: "Project advice\n" };
  const preview = createPlanningSupplement(options), path = join(f.root, "openspec/planning-rules/codex.md");
  assert.equal(existsSync(path), false); createPlanningSupplement({ ...options, confirm: preview.token });
  assert.equal(readPlanningSupplement(options).target.editable, false);
  assert.equal(readPlanningSupplement(options).explicit, options.content);
  assert.equal(readPlanningSupplement(options).effective, null);
  assert.throws(() => createPlanningSupplement(options), /already exists.*inspect/);
  const pointer = { selection: f.selection, harness: "codex", path: "openspec/planning-rules/codex.md" };
  const p = editPlanningRulesPointer(pointer);
  writeFileSync(join(f.root, "openspec/runner.yaml"), readFileSync(join(f.root, "openspec/runner.yaml"), "utf8") + "maxParallel: 2\n");
  assert.throws(() => editPlanningRulesPointer({ ...pointer, confirm: p.token }), /stale/);
  assert.equal(readFileSync(path, "utf8"), options.content);
  assert.equal(readPlanningSupplement(options).target.editable, false);
  const retry = editPlanningRulesPointer(pointer); editPlanningRulesPointer({ ...pointer, confirm: retry.token });
  assert.equal(readPlanningSupplement(options).effective, options.content);
  const remove = { ...pointer, path: null }, removed = editPlanningRulesPointer(remove); editPlanningRulesPointer({ ...remove, confirm: removed.token });
  assert.equal(readFileSync(path, "utf8"), options.content);
});
test("configured local supplement edits bind content and pointer and never edit bundled documents", t => {
  const f = fixture(t), base = { selection: f.selection, harness: "claude" };
  const create = { ...base, content: "Advice" }, c = createPlanningSupplement(create); createPlanningSupplement({ ...create, confirm: c.token });
  const pointer = { ...base, path: "openspec/planning-rules/claude.md" }, p = editPlanningRulesPointer(pointer); editPlanningRulesPointer({ ...pointer, confirm: p.token });
  const edit = { ...base, patch: { changes: [{ path: ["content"], value: "New advice\n" }] } }, e = editPlanningSupplement(edit);
  editPlanningSupplement({ ...edit, confirm: e.token }); assert.equal(readPlanningSupplement(base).effective, "New advice\n");
  const stale = editPlanningSupplement({ ...base, patch: { changes: [{ path: ["content"], value: "Another" }] } });
  const r = editPlanningRulesPointer({ ...base, path: null }); editPlanningRulesPointer({ ...base, path: null, confirm: r.token });
  assert.throws(() => editPlanningSupplement({ ...base, patch: { changes: [{ path: ["content"], value: "Another" }] }, confirm: stale.token }), /No configured/);
  assert.throws(() => editPlanningRulesPointer({ ...base, path: "harnesses/claude/planning-rules.md" }), /protected/);
});
test("pointer token rejects supplement source changes and concurrent Create never overwrites", t => {
  const f = fixture(t), base = { selection: f.selection, harness: "codex", content: "First" };
  const c = createPlanningSupplement(base), path = join(f.root, "openspec/planning-rules/codex.md");
  mkdirSync(join(f.root, "openspec/planning-rules")); writeFileSync(path, "External");
  assert.throws(() => createPlanningSupplement({ ...base, confirm: c.token }), /exists/); assert.equal(readFileSync(path, "utf8"), "External");
  const pointer = { selection: f.selection, harness: "codex", path: "openspec/planning-rules/codex.md" }, p = editPlanningRulesPointer(pointer);
  writeFileSync(path, "Changed"); assert.throws(() => editPlanningRulesPointer({ ...pointer, confirm: p.token }), /stale/);
});
test("Store component guidance creates edits and pointer saves through canonical guarded scopes", t => {
  const f = fixture(t);
  mkdirSync(join(f.root, "components/api/openspec"), { recursive: true }); writeFileSync(join(f.root, "components/api/openspec/runner.yaml"), readFileSync(join(f.root, "openspec/runner.yaml")));
  const selection = { kind: "store", storeRoot: f.root, componentId: "api" }, base = { selection, harness: "claude" };
  const create = { ...base, content: "Component advice" }, c = createPlanningSupplement(create); createPlanningSupplement({ ...create, confirm: c.token });
  const pointer = { ...base, path: "openspec/planning-rules/claude.md" }, p = editPlanningRulesPointer(pointer);
  const path = join(f.root, "components/api/openspec/planning-rules/claude.md"); writeFileSync(path, "Changed advice");
  assert.throws(() => editPlanningRulesPointer({ ...pointer, confirm: p.token }), /stale/);
  const retry = editPlanningRulesPointer(pointer); editPlanningRulesPointer({ ...pointer, confirm: retry.token });
  const edit = { ...base, patch: { changes: [{ path: ["content"], value: "Reviewed component advice" }] } }, e = editPlanningSupplement(edit); editPlanningSupplement({ ...edit, confirm: e.token });
  assert.equal(readPlanningSupplement(base).effective, "Reviewed component advice");
  assert.equal(existsSync(join(f.root, "openspec/planning-rules/claude.md")), false);
  assert.equal(readFileSync(join(f.root, "openspec/runner.yaml"), "utf8").includes("planningRules"), false);
});
