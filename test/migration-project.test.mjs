import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "yaml";
import { resolveScope } from "../dist/migration-selection.js";
import { inventorySource } from "../dist/migration-inventory.js";
import { projectComponent, sharedSettings } from "../dist/migration-project.js";
import { configFrom } from "../dist/plan.js";
import { migrationFixture } from "./helpers/migration-fixture.mjs";

const project = (f, id = "pkg") => {
  const scope = resolveScope(f.input);
  return { scope, projection: projectComponent(scope, id, inventorySource(scope.components[id])) };
};

test("convert live runner defaults but preserve archived assignments", t => {
  const f = migrationFixture(t, ["pkg"]);
  const old = "version: 1\nreasoningEffort: high\n";
  f.commit(f.roots.pkg, {
    "openspec/runner.yaml": "version: 1\ndefaultModel: session\nmaxParallel: 2\nsetup:\n  - [npm, ci]\n",
    "openspec/changes/archive/old/execution.yaml": old,
  });
  const { projection } = project(f);
  const body = name => projection.edits.find(edit => edit.path.endsWith(name)).after.bytes.toString();
  const runner = parse(body("runner.yaml"));
  assert.doesNotThrow(() => configFrom(runner));
  assert.equal(runner.version, 2);
  assert.equal(runner.defaultAgent, "codex");
  assert.equal(runner.agents.codex.defaultModel, "session");
  assert.equal(runner.maxParallel, 2);
  assert.deepEqual(runner.setup, [["npm", "ci"]]);
  assert.equal(body("old/execution.yaml"), old);
  assert.ok(projection.inventory.entries.some(entry => entry.sourcePath === "openspec/runner.yaml" && entry.disposition === "convert"));
});

test("copy valid v2 settings and rename a solitary config.yml without changing bytes", t => {
  const f = migrationFixture(t, ["pkg"]);
  const config = "schema: spec-driven\n";
  const runner = "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: o4-mini\n";
  f.commit(f.roots.pkg, { "openspec/config.yml": config, "openspec/runner.yaml": runner });
  const { projection } = project(f);
  const target = name => projection.edits.find(edit => edit.path.endsWith(name)).after.bytes.toString();
  assert.equal(target("config.yaml"), config);
  assert.equal(target("runner.yaml"), runner);
  assert.ok(projection.inventory.entries.some(entry => entry.sourcePath === "openspec/config.yml" && entry.targetPath.endsWith("/config.yaml") && entry.disposition === "rename"));
  assert.ok(!projection.findings.some(item => item.severity === "blocker"));
});

test("generate equivalent shared and component defaults from the setup template", t => {
  const f = migrationFixture(t, ["pkg"]);
  const { scope, projection } = project(f);
  const componentRunner = projection.edits.find(edit => edit.path.endsWith("runner.yaml")).after.bytes.toString();
  const shared = sharedSettings(scope);
  assert.equal(shared.length, 1);
  assert.equal(shared[0].path, "openspec/runner.yaml");
  assert.equal(parse(componentRunner).defaultAgent, "codex");
  assert.deepEqual(parse(componentRunner), parse(shared[0].after.bytes.toString()));
  assert.equal(projection.inventory.entries.find(entry => entry.sourcePath === null && entry.targetPath.endsWith("runner.yaml")).disposition, "generate");
});

test("reuse an equivalent preinitialized component runner byte-for-byte", t => {
  const f = migrationFixture(t, ["pkg"]);
  const retained = "# owner comment\nversion: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\n";
  f.commit(f.store, { "components/pkg/openspec/runner.yaml": retained });
  const { projection } = project(f);
  const entry = projection.inventory.entries.find(item => item.targetPath === "components/pkg/openspec/runner.yaml");
  assert.equal(entry.disposition, "reuse");
  assert.notEqual(entry.targetDigest, entry.sourceDigest);
  const edit = projection.edits.find(item => item.path === entry.targetPath);
  assert.equal(edit.before.bytes.toString(), retained);
  assert.equal(edit.after.bytes.toString(), retained);
  assert.ok(!projection.findings.some(item => item.code === "incompatible_runner_target"));
});

test("reject ambiguous YAML, aliases and a conflicting preinitialized target", t => {
  const f = migrationFixture(t, ["pkg"]);
  f.commit(f.roots.pkg, {
    "openspec/config.yaml": "schema: one\n",
    "openspec/config.yml": "schema: two\n",
    "openspec/runner.yaml": "version: 1\ndefaultModel: &model session\nmaxParallel: *model\n",
  });
  const { projection } = project(f);
  assert.ok(projection.findings.some(item => item.code === "config_ambiguous" && item.severity === "blocker"));
  assert.ok(projection.findings.some(item => item.code === "runner_settings_invalid" && item.severity === "blocker"));

  const g = migrationFixture(t, ["pkg"]);
  g.commit(g.roots.pkg, { "openspec/runner.yaml": "version: 1\nmaxParallel: 2\n" });
  g.commit(g.store, { "components/pkg/openspec/runner.yaml": "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: other\n" });
  const result = project(g).projection;
  assert.ok(result.findings.some(item => item.code === "incompatible_runner_target" && item.severity === "blocker"));
});

test("validate active assignments and preserve opaque historical execution", t => {
  const f = migrationFixture(t, ["pkg"]);
  const old = "version: 1\nassignments: legacy\n";
  f.commit(f.roots.pkg, {
    "openspec/changes/current/proposal.md": "# Current\n",
    "openspec/changes/current/tasks.md": "- [x] 1.1 Done\n- [ ] 1.2 Next\n",
    "openspec/changes/current/execution.yaml": "version: 2\nagent: codex\ntasks:\n  1.1: {}\n  1.2: {}\n",
    "openspec/changes/archive/old/execution.yaml": old,
  });
  assert.deepEqual(project(f).projection.findings.filter(item => item.severity === "blocker"), []);

  const g = migrationFixture(t, ["pkg"]);
  g.commit(g.roots.pkg, {
    "openspec/changes/current/proposal.md": "# Current\n",
    "openspec/changes/current/tasks.md": "- [x] 1.1 Done\n- [ ] 1.2 Next\n",
    "openspec/changes/current/execution.yaml": "version: 2\ntasks:\n  1.1: {}\n",
  });
  assert.ok(project(g).projection.findings.some(item => item.code === "execution_invalid" && item.severity === "blocker"));
});

test("surface incomplete drafts, unsafe dependencies and unclassified assets", t => {
  const f = migrationFixture(t, ["pkg"]);
  f.commit(f.roots.pkg, {
    "openspec/changes/incomplete/tasks.md": "- [ ] 1.1 Add details\n",
    "openspec/runner.yaml": "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\n    planningRules: ../outside.md\n",
    "openspec/unknown.bin": Buffer.from([0, 1, 2]),
    "openspec/.env": "TOKEN=example-secret-value\n",
  });
  const findings = project(f).projection.findings;
  assert.ok(findings.some(item => item.code === "draft_incomplete" && item.severity === "warning"));
  assert.ok(findings.some(item => item.code === "unresolved_dependency" && item.severity === "blocker"));
  assert.ok(findings.some(item => item.code === "unclassified_file" && item.severity === "blocker"));
  assert.ok(findings.some(item => item.code === "sensitive_file" && item.severity === "blocker"));
});

test("preserve contained presets, schemas and model policy as explicit inventory inputs", t => {
  const f = migrationFixture(t, ["pkg"]);
  f.commit(f.roots.pkg, {
    "openspec/config.yaml": "schema: local\npresets:\n  - path: library\n    use: [shared]\n",
    "openspec/library/presets/shared.yaml": "schema: local\ncontext: Shared guidance\n",
    "openspec/library/schemas/local/schema.yaml": "apply:\n  tracks: tasks.md\n",
    "openspec/model-policy.yaml": "version: 1\nharnesses: {}\n",
    "openspec/templates/notes.md": "Reusable planning notes.\n",
  });
  const { projection } = project(f);
  for (const suffix of ["config.yaml", "presets/shared.yaml", "schemas/local/schema.yaml", "model-policy.yaml", "templates/notes.md"]) {
    assert.ok(projection.edits.some(edit => edit.path.endsWith(suffix)), `${suffix} should be copied`);
  }
  assert.ok(!projection.findings.some(item => item.severity === "blocker"));
});

test("reject a source inventory pinned to a different commit on the selected branch", t => {
  const f = migrationFixture(t, ["pkg"]);
  const scope = resolveScope(f.input);
  const source = inventorySource(scope.components.pkg);
  source.checkout = { ...source.checkout, head: "0".repeat(source.checkout.head.length) };
  const projection = projectComponent(scope, "pkg", source);
  assert.ok(projection.findings.some(item => item.code === "source_mismatch" && item.severity === "blocker"));
});

test("reject a matching but legacy v1 preinitialized component runner", t => {
  const f = migrationFixture(t, ["pkg"]);
  f.commit(f.roots.pkg, { "openspec/runner.yaml": "version: 1\nmaxParallel: 2\n" });
  f.commit(f.store, { "components/pkg/openspec/runner.yaml": "version: 1\nmaxParallel: 2\n" });
  const { projection } = project(f);
  assert.ok(projection.findings.some(item => item.code === "incompatible_runner_target" && item.severity === "blocker"));
  const runner = projection.inventory.entries.find(item => item.sourcePath === "openspec/runner.yaml");
  assert.equal(runner.disposition, "convert");
  assert.equal(runner.targetPath, null);
});

test("reuse equivalent v2 runner settings regardless of YAML mapping order", t => {
  const f = migrationFixture(t, ["pkg"]);
  const source = "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\n  claude:\n    defaultModel: sonnet\n    permissionMode: dontAsk\n    allowedTools: []\n";
  const target = "version: 2\ndefaultAgent: codex\nagents:\n  claude:\n    defaultModel: sonnet\n    permissionMode: dontAsk\n    allowedTools: []\n  codex:\n    defaultModel: session\n";
  f.commit(f.roots.pkg, { "openspec/runner.yaml": source });
  f.commit(f.store, { "components/pkg/openspec/runner.yaml": target });
  const { projection } = project(f);
  assert.equal(projection.inventory.entries.find(item => item.targetPath === "components/pkg/openspec/runner.yaml").disposition, "reuse");
  assert.ok(!projection.findings.some(item => item.code === "incompatible_runner_target"));
});
