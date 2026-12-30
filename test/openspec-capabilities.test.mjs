import { test } from "node:test";
import assert from "node:assert/strict";
const api = await import("../dist/openspec-capabilities.js").catch(() => ({}));
const help = "--json --id --yes --path --init-git --no-init-git --remote --string";
function fixture(version, missing = false) {
  let mutationCalls = 0;
  const execute = ({ args }) => {
    if (args[0] === "--version") return version;
    if (args.includes("--help")) return missing && args[1] === "setup" ? "--json --path" : `Usage: openspec ${args.slice(0, -1).join(" ")} [options]\n${help}`;
    mutationCalls++;
    throw new Error("Discovery must not mutate");
  };
  return { result: api.probeOpenSpec(process.cwd(), ["stores"], execute), get mutationCalls() { return mutationCalls; } };
}
test("only verified Store operations are enabled", () => {
  assert.equal(typeof api.probeOpenSpec, "function");
  for (const version of ["2.1.1", "2.3.0", "2.3.8", "2.4.0", "2.4.1", "2.4.2", "2.5.0", "2.10.7+build.3"]) {
    assert.equal(fixture(version).result.features.stores.available, true, version);
    assert.equal(api.supportsLifecycle(version), version !== "2.1.1", version);
    assert.equal(api.supportsPresetsAndDedicated(version), !/^2\.[13]\./.test(version), version);
  }
  for (const version of ["2.0.0", "2.1.2", "2.2.9", "2.5.0-rc.1", "2.05.0", "2.5", "2.5.0 extra", "3.0.0"]) {
    const rejected = fixture(version);
    assert.equal(rejected.result.features.stores.available, false, version);
    assert.equal(rejected.mutationCalls, 0);
    assert.equal(api.supportsLifecycle(version), false);
    assert.equal(api.supportsPresetsAndDedicated(version), false);
  }
  assert.equal(fixture("2.10.0", true).result.features.stores.available, false);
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
  const result = api.probeOpenSpec(process.cwd(), ["presets", "lifecycle", "updateAsks"], request => { calls.push(request.args); return "2.4.0"; });
  assert.ok(Object.values(result.features).every(support => !support.available && /unsupported/.test(support.reason)));
  assert.deepEqual(calls, [["--version"]]);
});


test("no-flag commands require their own successful usage evidence", () => {
  for (const command of ["unset", "path"]) for (const output of ["", "Usage: openspec config list [options]", `Usage: openspec config ${command}-other [options]`]) {
    const result = api.probeOpenSpec(process.cwd(), ["stores"], ({ args }) => args[0] === "--version" ? "2.1.1" : args[0] === "config" && args[1] === command ? output : `Usage: openspec ${args.slice(0, -1).join(" ")} [options]\n${help}`);
    assert.equal(result.features.stores.available, false, `${command}: ${JSON.stringify(output)}`);
  }
});

test("no-flag usage matching accepts native forms and whitespace without prefix matches", () => {
  assert.equal(api.supportsOpenSpecCommand("Usage: openspec config unset [options] <key>\r\n", ["config", "unset"]), true);
  assert.equal(api.supportsOpenSpecCommand("  Usage:  openspec  config path [options]\r\n", ["config", "path"]), true);
  assert.equal(api.supportsOpenSpecCommand("Usage: openspec config unset-other [options] <key>", ["config", "unset"]), false);
  assert.equal(api.supportsOpenSpecCommand("Usage: openspec config unset other [options]", ["config", "unset"]), false);
  assert.equal(api.supportsOpenSpecCommand("", ["config", "unset"]), false);
});

test("dedicated capability needs both command-specific 2.4 contracts", () => {
  const probe = (version, unbind = "unbind") => api.probeOpenSpec(process.cwd(), ["dedicated"], ({ args }) =>
    args[0] === "--version" ? version : "Usage: openspec store " +
      (args[1] === "bind" ? "bind [options] <path>" : unbind + " [options]") + "\n--json").features.dedicated.available;
  assert.equal(probe("2.4.0"), true);
  assert.equal(probe("2.4.0", "list"), false);
  assert.equal(probe("2.3.0"), false);
});
