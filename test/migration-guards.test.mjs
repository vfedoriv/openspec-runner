import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { migrationFixture } from "./helpers/migration-fixture.mjs";
import { prepareImport } from "../dist/migration-plan.js";
import { observeMigration, withMigrationGuards } from "../dist/migration-guards.js";
import { resolveScope } from "../dist/migration-selection.js";
import { repository } from "../dist/system.js";

function put(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
}

test("a missing runner file cannot hide pending work", t => {
  const f = migrationFixture(t, ["a"]);
  const dir = repository(f.roots.a).stateDir;
  mkdirSync(dir, { recursive: true });
  put(join(dir, "demo.json"), { transaction: { stage: "merge" } });
  const preview = prepareImport(f.input);
  assert.equal(preview.token, undefined);
  assert.ok(preview.findings.some(x => x.code === "active_work"));
});

test("migration observes unresolved jobs, delegated v1 work, and active bindings", t => {
  const f = migrationFixture(t, ["a"]);
  const dir = repository(f.roots.a).stateDir;

  put(join(dir, "features", "legacy.json"), { jobs: [{ phase: "running" }] });
  assert.ok(prepareImport(f.input).findings.some(x => x.code === "active_work"));

  put(join(dir, "demo.json"), { attempts: [{ phase: "running" }] });
  assert.ok(prepareImport(f.input).findings.some(x => x.code === "active_work"));

  put(join(dir, "features", "legacy.json"), { delegated: { featureId: "legacy", assignmentId: "assigned" } });
  assert.ok(prepareImport(f.input).findings.some(x => x.code === "active_work"));

  put(join(dir, "components", "demo.json"), { version: 1, phase: "ready", assignmentId: "assigned" });
  assert.ok(prepareImport(f.input).findings.some(x => x.code === "active_work"));
});

test("operation leases block until their owner releases them", t => {
  const f = migrationFixture(t, ["a"]);
  const lease = join(repository(f.roots.a).stateDir, "operation-leases", "pending", "lock.json");
  put(lease, { pid: process.pid, host: hostname(), token: "active-lease" });
  const preview = prepareImport(f.input);
  assert.equal(preview.token, undefined);
  assert.ok(preview.findings.some(x => x.code === "active_work"));
});

test("retired bindings remain local without blocking migration", t => {
  const f = migrationFixture(t, ["a"]);
  const dir = repository(f.roots.a).stateDir;
  put(join(dir, "components", "demo.json"), { version: 1, phase: "retired", assignmentId: "old-assignment" });
  const preview = prepareImport(f.input);
  assert.ok(preview.token);
  assert.ok(!preview.findings.some(x => x.code === "active_work"));
});

test("stale execution locks block and remain untouched", t => {
  const f = migrationFixture(t, ["a"]);
  const lock = join(repository(f.roots.a).stateDir, "lock.json");
  put(lock, { pid: 99999999, host: "gone", token: "stale" });
  const preview = prepareImport(f.input);
  assert.equal(preview.token, undefined);
  assert.ok(preview.findings.some(x => x.code === "stale_lock"));
  assert.equal(existsSync(lock), true);
});

test("active Store manifests that reference a selected repository block the import", t => {
  const f = migrationFixture(t, ["a"]);
  const path = join(f.store, "runner", "features", "product", "manifest.yaml");
  const role = { harness: "codex", model: "session" };
  put(path, {
    version: 2,
    featureId: "product",
    storeId: "team",
    sharedChange: "shared",
    coordinationBranch: "main",
    components: {
      a: {
        repository: "source-a",
        change: "demo",
        deliveryBranch: "delivery-a",
        dependencies: [],
        planning: { repository: "source-a", openspecRoot: "components/a/openspec" },
        settings: { implementation: role, tasks: {}, review: role, repair: role, maxFixRounds: 2, setup: [], verifyIntegration: [] },
      },
    },
    taskMapping: { "1.1": [{ type: "merged", componentId: "a" }] },
    verification: [],
    completion: { requireAllMerged: true },
  });
  f.git(f.store, "add", "runner/features/product/manifest.yaml");
  f.git(f.store, "commit", "-m", "Add active feature manifest");
  const preview = prepareImport(f.input);
  assert.equal(preview.token, undefined);
  assert.ok(preview.findings.some(x => x.code === "active_manifest_reference"), JSON.stringify(preview.findings));
});

test("peer worktree activity and owner-scoped runtime are observed", t => {
  const f = migrationFixture(t, ["a"]);
  const peer = join(f.dir, "source peer");
  f.git(f.roots.a, "worktree", "add", "-b", "peer", peer);
  put(join(peer, ".openspec-runner", "owner", "runtime", "demo.json"), { transaction: { stage: "merge" } });
  const preview = prepareImport(f.input);
  assert.equal(preview.token, undefined);
  assert.ok(preview.findings.some(x => x.code === "active_work"));
});

test("unrelated user files do not block an otherwise safe preview", t => {
  const f = migrationFixture(t, ["a"]);
  put(join(f.roots.a, "notes.txt"), "Unrelated local work\n");
  const preview = prepareImport(f.input);
  assert.ok(preview.token);
  assert.ok(!preview.findings.some(x => x.code === "active_work"));
});

test("confirmation rechecks map identity under locks and does not run stale work", t => {
  const f = migrationFixture(t, ["a"]);
  const preview = prepareImport(f.input);
  const scope = preview.candidate?.guardScope ?? resolveScope(f.input);
  assert.ok(scope);
  put(f.mapPath, { ...JSON.parse(readFileSync(f.mapPath, "utf8")), "source-a": "changed" });
  let ran = false;
  assert.throws(() => withMigrationGuards(scope, () => { ran = true; return "published"; }), /changed|stale|identity/i);
  assert.equal(ran, false);
});

test("matching confirmation runs only after fresh locked observations", t => {
  const f = migrationFixture(t, ["a"]);
  const preview = prepareImport(f.input);
  const scope = preview.candidate?.guardScope;
  assert.ok(scope);
  assert.deepEqual(observeMigration(scope), []);
  const executionLock = join(repository(f.roots.a).stateDir, "lock.json");
  let observedLock = false;
  const result = withMigrationGuards(scope, () => {
    observedLock = existsSync(executionLock);
    return "published";
  });
  assert.equal(result, "published");
  assert.equal(observedLock, true);
  assert.equal(existsSync(executionLock), false);
});

