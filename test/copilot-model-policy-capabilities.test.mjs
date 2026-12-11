import assert from "node:assert/strict";
import test from "node:test";
import { cpSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

function capabilities(t, help) {
  const root = mkdtempSync(join(tmpdir(), "copilot-capabilities-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(fileURLToPath(new URL("../dist", import.meta.url)), join(root, "dist"), { recursive: true });
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  const config = join(root, "settings.json");
  writeFileSync(config, '{"model":"unchanged"}');
  writeFileSync(join(root, "dist/system.js"), `export function run(executable,args){if(executable!=="copilot"||args.length!==1||!["--help","--version"].includes(args[0])) throw Error("Prompt/session forbidden");return args[0]==="--help"?${JSON.stringify(help)}:"fixture-version";}`);
  const script = join(root, "check.mjs");
  writeFileSync(script, `import {copilotCapabilities} from './dist/harnesses/copilot.js'; console.log(JSON.stringify(await copilotCapabilities()));`);
  const result = JSON.parse(execFileSync(process.execPath, [script], { encoding: "utf8" }));
  assert.equal(readFileSync(config, "utf8"), '{"model":"unchanged"}');
  return result;
}
const base = "--model --trust-folder --prompt --add-dir --allow-tool --resume";
test("Copilot CLI advertises conditional context and model-dependent effort", t => {
  const result = capabilities(t, `${base} --context <tier> [possible values: default, long_context] --reasoning-effort <level>`);
  assert.equal(result.contextTier.status, "conditional");
  assert.deepEqual(result.contextTier.tiers, ["default", "long_context"]);
  assert.equal(result.features.effort, true);
  assert.equal(result.supportedEfforts, undefined);
});
test("missing CLI tier flag is unsupported", t => {
  assert.equal(capabilities(t, base).contextTier.status, "unsupported");
});
test("routing control applies to initial and resume or blocks", async () => {
  const { copilotHarness } = await import("../dist/harnesses/copilot.js");
  const initial = copilotHarness.initialInvocation({ model: "Exact-Selector" }, "/cwd", "/common", "fixture", "session");
  const resume = copilotHarness.resumeInvocation({ model: "Exact-Selector" }, "/cwd", "/common", "session");
  for (const invocation of [initial, resume]) {
    assert.equal(invocation.args[invocation.args.indexOf("--model") + 1], "Exact-Selector");
    assert.equal(invocation.args.includes("--auto-tier"), false);
  }
  // No verified routing-disable flag exists: strict all-agent coverage is blocked.
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync(new URL("../docs/verification/2026-12-11-copilot-model-policy-capabilities.md", import.meta.url), "utf8"), /Strict all-agent coverage: blocked/);
});
