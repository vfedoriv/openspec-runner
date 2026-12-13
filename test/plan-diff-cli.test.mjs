import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, writeFileSync, renameSync, readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { featureFixture, git } from "./helpers/feature-fixture.mjs";
import { storeFeatureFixture } from "./helpers/store-feature-fixture.mjs";
import { readPlanDiff } from "../dist/plan-diff-cli.js";

function history(root) {
  return readdirSync(root, { recursive: true }).sort().filter(path => statSync(join(root, path)).isFile())
    .map(path => [path, readFileSync(join(root, path), "hex")]);
}
function cli(cwd, exit) {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("../bin/openspec-runner.js", import.meta.url)), "plan", "diff", "demo", "--json"], { cwd, encoding: "utf8" });
  assert.equal(result.status, exit, result.stderr + result.stdout);
  assert.ok(!result.stdout.includes(cwd));
  return JSON.parse(result.stdout);
}

test("invalid current files and missing history still permit diagnosis", async t => {
  const { root, approve, r } = featureFixture(t);
  assert.equal(cli(root, 1).baseline, "unavailable");
  await approve();
  const before = history(r.repo.stateDir);
  assert.equal(cli(root, 0).external, "unknown");
  const file = join(root, "openspec/changes/demo/execution.yaml");
  writeFileSync(file, 'version: 2\ntasks:\n  "1.1": { model: edited }\n');
  const changed = cli(root, 0);
  assert.equal(changed.next, "renew-approval");
  assert.deepEqual(changed.affected, ["1.1"]);
  writeFileSync(file, "bad: [secret-value");
  const invalid = cli(root, 1);
  assert.equal(invalid.baseline, "verified");
  assert.match(invalid.errors.join(" "), /invalid/i);
  assert.doesNotMatch(JSON.stringify(invalid), /secret-value/);
  renameSync(file, join(root, "archived.yaml"));
  assert.match(cli(root, 1).errors.join(" "), /missing.*execution.yaml/i);
  assert.deepEqual(history(r.repo.stateDir), before);
  writeFileSync(join(r.repo.stateDir, "inventories", r.read("demo").inventoryDigest + ".json"), "{}");
  assert.equal(cli(root, 1).baseline, "unavailable");
});

test("Store compares the imported plan with the committed coordinator branch only", async t => {
  const f = await storeFeatureFixture(t);
  await f.component.import({ ...f.selection, token: f.preview.token });
  const input = { cwd: f.code, execution: f.execution, change: "demo", refresh: false };
  const before = history(f.execution.runtimeDir);
  f.write("components/api/openspec/changes/demo/tasks.md", "- [ ] 1.1 New scope\n");
  assert.deepEqual(readPlanDiff(input).entries, []);
  git(f.storeRoot, "add", "components/api"); git(f.storeRoot, "commit", "-m", "New scope");
  const delegated = readPlanDiff(input);
  assert.equal(delegated.next, "renew-coordinator-approval");
  assert.deepEqual(delegated.affected, ["1.1"]);
  const stale = structuredClone(f.execution);
  stale.store.assignmentId = "replaced";
  assert.equal(readPlanDiff({ ...input, execution: stale }).baseline, "unavailable");
  git(f.storeRoot, "rm", "components/api/openspec/specs/contract/spec.md");
  git(f.storeRoot, "commit", "-m", "Remove spec");
  assert.ok(readPlanDiff(input).entries.some(e => e.kind === "removed" && e.path.endsWith("spec.md")));
  assert.deepEqual(history(f.execution.runtimeDir), before);
});

test("legacy history requires the recorded fingerprint and leaves active attempts untouched", t => {
  const { root, r } = featureFixture(t, { unchecked: true });
  const original = r.plan("demo"), base = git(root, "rev-parse", "HEAD");
  const state = { version: 2, change: "demo", fingerprint: original.fingerprint,
    integration: { path: root, branch: "main", base }, head: base, baseline: [],
    attempts: [{ id: "active", task: "1.1", modelPolicy: null, phase: "running", settings: { model: "session", effort: "high" } }],
    batches: [{ id: "batch", harness: "codex", attempts: ["active"] }] };
  r.save(state);
  const file = join(root, "openspec/changes/demo/tasks.md");
  writeFileSync(file, "- [ ] 1.1 Edited\n");
  git(root, "commit", "-am", "Edit task");
  const before = history(r.repo.stateDir);
  const diff = cli(root, 0);
  assert.equal(diff.next, "reconcile");
  assert.deepEqual(diff.affected, ["1.1"]);
  assert.equal(diff.entries.length, 1);
  assert.equal(diff.entries[0].path, "openspec/changes/demo/tasks.md");
  assert.deepEqual(history(r.repo.stateDir), before);
  state.integration.base = git(root, "rev-parse", "HEAD");
  r.save(state);
  assert.equal(cli(root, 1).baseline, "unavailable");
});
