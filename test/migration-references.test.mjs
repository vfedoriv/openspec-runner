import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { migrationFixture } from "./helpers/migration-fixture.mjs";
import { resolveScope } from "../dist/migration-selection.js";
import { inventorySource } from "../dist/migration-inventory.js";
import { scanReferences, reviewEdits } from "../dist/migration-references.js";

const text = value => Buffer.from(value, "utf8");
const blob = (path, value, mode = "100644") => {
  const bytes = Buffer.isBuffer(value) ? value : text(value);
  return { path, mode, bytes, digest: createHash("sha256").update(bytes).digest("hex") };
};

test("reference reports include inbound and outbound paths", t => {
  const f = migrationFixture(t, ["a", "b"]);
  f.commit(f.roots.a, {
    "openspec/changes/demo/proposal.md": "[guide](../../../docs/start.md)\n",
    "openspec/changes/archive/old/proposal.md": "[old guide](../../../../legacy/start.md)\n",
    "openspec/config.yaml": "schema: spec-driven\npresets:\n  - path: ../preset-library\n    use: [shared]\n  - path: ./presets\n    use: [local]\n",
    "openspec/assets/tracked.bin": Buffer.from([0xff, 0x00, 0x10]),
  });
  f.commit(f.roots.b, { "check.txt": "../a/openspec/specs/shared/spec.md\n" });
  const scope = resolveScope(f.input);
  const sources = Object.fromEntries(Object.entries(scope.components).map(([id, checkout]) => [id, inventorySource(checkout)]));
  sources.a.findings.push({
    code: "unreadable_file",
    severity: "blocker",
    phase: "inventory",
    scope: "source",
    component: "a",
    path: "openspec/private/unreadable.yaml",
    remediation: "Restore the tracked input before migration.",
  });

  const findings = scanReferences(scope, sources);
  const codes = findings.map(item => item.code);
  assert.ok(codes.includes("link_leaves_project"));
  assert.ok(codes.includes("inbound_reference"));
  assert.ok(codes.includes("archived_reference"));
  assert.ok(codes.includes("external_preset"));
  assert.ok(codes.includes("reference_scan_gap"));
  assert.ok(codes.includes("reference_scan_opaque"));

  const outbound = findings.find(item => item.code === "link_leaves_project");
  assert.equal(outbound.component, "a");
  assert.equal(outbound.path, "openspec/changes/demo/proposal.md");
  assert.equal(outbound.destination, "docs/start.md");
  assert.equal(outbound.originRevision, sources.a.checkout.head);
  assert.match(outbound.remediation, /review/i);

  const inbound = findings.find(item => item.code === "inbound_reference");
  assert.equal(inbound.component, "b");
  assert.equal(inbound.path, "check.txt");
  assert.match(inbound.destination, /a.*openspec\/specs\/shared\/spec\.md/);
  assert.equal(inbound.originRevision, sources.b.checkout.head);

  const archived = findings.find(item => item.code === "archived_reference");
  assert.equal(archived.component, "a");
  assert.equal(archived.originRevision, sources.a.checkout.head);

  const preset = findings.find(item => item.code === "external_preset");
  assert.equal(preset.component, "a");
  assert.equal(preset.path, "openspec/config.yaml");
  assert.equal(preset.destination, "../preset-library");
  assert.ok(!JSON.stringify(findings).includes("/source a/"));
});

test("runner-resolved inputs are distinct from advisory prose mentions", t => {
  const f = migrationFixture(t, ["a"]);
  f.commit(f.roots.a, {
    "openspec/runner.yaml": JSON.stringify({
      version: 2,
      defaultAgent: "codex",
      agents: { codex: { defaultModel: "session", planningRules: "openspec/planning-rules/team.md" } },
      setup: [["node", "check.mjs", "openspec/specs/a.md"]],
    }),
    "openspec/planning-rules/team.md": "Use the team planning supplement.\n",
    "README.md": "The original files are documented in openspec/runner.yaml and openspec/planning-rules/team.md.\n",
  });
  const scope = resolveScope(f.input);
  const sources = Object.fromEntries(Object.entries(scope.components).map(([id, checkout]) => [id, inventorySource(checkout)]));
  const findings = scanReferences(scope, sources);

  const runnerInput = findings.find(item => item.code === "runner_input_reference");
  assert.ok(runnerInput);
  assert.equal(runnerInput.severity, "blocker");
  assert.equal(runnerInput.path, "openspec/runner.yaml");
  assert.match(runnerInput.destination, /^components\/a\/openspec\/planning-rules\/team\.md @ [a-f0-9]{40,64}$/);

  const prose = findings.find(item => item.code === "old_root_reference" && item.path === "README.md");
  assert.ok(prose);
  assert.equal(prose.severity, "info");
  assert.equal(prose.handling, "Review this visible OpenSpec-root string in context. Embedded code strings are not semantically interpreted.");
  assert.ok(!findings.some(item => item.code === "runner_input_reference" && item.path === "README.md"));

  const command = findings.find(item => item.code === "runner_command_reference");
  assert.ok(command);
  assert.equal(command.severity, "warning");
  assert.equal(command.path, "openspec/runner.yaml");

  f.commit(f.roots.a, {
    "openspec/runner.yaml": JSON.stringify({
      version: 2,
      defaultAgent: "codex",
      agents: { codex: { defaultModel: "session", planningRules: "openspec/planning-rules/missing.md" } },
    }),
  });
  const changedScope = resolveScope(f.input);
  const changedSources = Object.fromEntries(Object.entries(changedScope.components).map(([id, checkout]) => [id, inventorySource(checkout)]));
  const missing = scanReferences(changedScope, changedSources).find(item => item.code === "runner_input_missing");
  assert.ok(missing);
  assert.equal(missing.severity, "blocker");
  assert.equal(missing.destination, "openspec/planning-rules/missing.md");
});

test("review edits retain complete metadata and redact displayed content", () => {
  const before = blob("openspec/runner.yaml", "apiToken: old-secret-value\nOPENAI_API_KEY: old-api-secret\nauthorization: Bearer old-bearer-value\nurl: https://alice:old-pass@example.invalid/team.git\nroot: /home/alice/private/project\nterminal: \u001b[31mred\u001b[0m\n");
  const after = blob("openspec/runner.yaml", `apiToken: new-secret-value\nOPENAI_API_KEY: new-api-secret\nauthorization: Bearer new-bearer-value\nurl: https://alice:new-pass@example.invalid/team.git\nroot: /home/alice/private/project\nterminal: \u001b[31mred\u001b[0m\n${"setting: value\n".repeat(2400)}`);
  const [file] = reviewEdits([{ path: after.path, before, after, reason: "Convert runner settings." }]);

  assert.equal(file.path, "openspec/runner.yaml");
  assert.equal(file.before.path, before.path);
  assert.equal(file.after.path, after.path);
  assert.equal(file.before.mode, "100644");
  assert.equal(file.after.size, after.bytes.length);
  assert.equal(file.before.digest, before.digest);
  assert.equal(file.after.digest, after.digest);
  assert.equal(file.reason, "Convert runner settings.");
  assert.equal(file.truncated, true);
  assert.ok(Buffer.byteLength(file.diff, "utf8") <= 16 * 1024);
  assert.ok(file.diff.includes("[REDACTED]"));
  assert.ok(!file.diff.includes("old-secret-value"));
  assert.ok(!file.diff.includes("new-secret-value"));
  assert.ok(!file.diff.includes("old-api-secret"));
  assert.ok(!file.diff.includes("new-api-secret"));
  assert.ok(!file.diff.includes("old-bearer-value"));
  assert.ok(!file.diff.includes("new-bearer-value"));
  assert.ok(!file.diff.includes("old-pass"));
  assert.ok(!file.diff.includes("new-pass"));
  assert.ok(!file.diff.includes("/home/alice/private/project"));
  assert.ok(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(file.diff));
});

test("preview diff text has a one mebibyte aggregate cap", () => {
  const edits = Array.from({ length: 80 }, (_, index) => ({
    path: `openspec/generated/${String(index).padStart(3, "0")}.txt`,
    before: null,
    after: blob(`openspec/generated/${String(index).padStart(3, "0")}.txt`, "x".repeat(20 * 1024)),
    reason: "Generated fixture.",
  }));
  const files = reviewEdits(edits);
  assert.equal(files.length, edits.length);
  assert.ok(files.reduce((total, file) => total + Buffer.byteLength(file.diff, "utf8"), 0) <= 1024 * 1024);
  assert.ok(files.some(file => file.truncated));
});
