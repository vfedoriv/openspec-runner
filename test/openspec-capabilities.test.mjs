import { test } from "node:test";
import assert from "node:assert/strict";
const api = await import("../dist/openspec-capabilities.js").catch(() => ({}));
const help = "--json --id --yes --path --init-git --no-init-git --remote --string";
function fixture(version, missing = false) {
  let mutationCalls = 0;
  const execute = ({ args }) => {
    if (args[0] === "--version") return version;
    if (args.includes("--help")) return missing && args[1] === "setup" ? "--json --path" : help;
    mutationCalls++;
    throw new Error("Discovery must not mutate");
  };
  return { result: api.probeOpenSpec(process.cwd(), ["stores"], execute), get mutationCalls() { return mutationCalls; } };
}
test("only verified Store operations are enabled", () => {
  assert.equal(typeof api.probeOpenSpec, "function");
  const acceptedVersions = ["2.1.1", "2.3.0", "2.4.0", "2.0.0", "3.0.0"].filter(version => fixture(version).result.features.stores.available);
  const missingSetupFlag = fixture("2.4.0", true).result;
  const unknownVersion = fixture("3.0.0");
  assert.deepEqual(acceptedVersions, ["2.1.1", "2.3.0", "2.4.0"]);
  assert.equal(missingSetupFlag.features.stores.available, false);
  assert.equal(unknownVersion.mutationCalls, 0);
});

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("declarations inspect both config spellings and only selected metadata", t => {
  const root = mkdtempSync(join(tmpdir(), "capabilities-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "openspec", "changes", "other"), { recursive: true });
  writeFileSync(join(root, "openspec", "changes", "other", ".openspec.yaml"), "preset: ignored-by-old-cli\n");
  assert.doesNotThrow(() => api.assertSupportedOpenSpecDeclarations(root));
  assert.throws(() => api.assertSupportedOpenSpecDeclarations(root, "other"), /preset/i);
  writeFileSync(join(root, "openspec", "config.yml"), "schema: spec-driven\n");
  assert.doesNotThrow(() => api.assertSupportedOpenSpecDeclarations(root));
  writeFileSync(join(root, "openspec", "config.yaml"), "schema: spec-driven\n");
  assert.throws(() => api.assertSupportedOpenSpecDeclarations(root), /ambiguous/i);
});
test("unsupported active declarations have explicit diagnostics and legacy guidance survives", () => {
  for (const [value, reason] of [[{ preset: "team" }, /preset/i], [{ lifecycle: {} }, /lifecycle/i], [{ operations: { apply: { before: ["check"] } } }, /lifecycle/i], [{ store: { id: "team" } }, /map-form/i], [{ references: { team: {} } }, /map-form/i]]) {
    assert.throws(() => api.assertSupportedOpenSpecConfiguration(value), reason);
  }
  assert.doesNotThrow(() => api.assertSupportedOpenSpecConfiguration({ schema: "spec-driven", references: [{ id: "team", remote: "local" }], operations: { apply: { guidance: ["review"] } } }));
});
test("non-Store capabilities remain explicitly unsupported without upstream calls", () => {
  const calls = [];
  const result = api.probeOpenSpec(process.cwd(), ["presets", "lifecycle", "dedicated", "updateAsks"], request => { calls.push(request.args); return "2.4.0"; });
  assert.ok(Object.values(result.features).every(support => !support.available && /unsupported/.test(support.reason)));
  assert.deepEqual(calls, [["--version"]]);
});
