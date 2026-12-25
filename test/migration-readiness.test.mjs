import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { migrationFixture } from "./helpers/migration-fixture.mjs";
import { installDiscoveryProviders } from "./helpers/provider-discovery.mjs";
import { Coordination } from "../dist/coordination.js";
import { assertMigrationReady } from "../dist/migration-readiness.js";

function seedDemoPlans(f) {
  for (const root of Object.values(f.roots)) {
    for (const [path, text] of Object.entries({
      "openspec/runner.yaml": JSON.stringify({ version: 2, defaultAgent: "codex", agents: { codex: { defaultModel: "demo" } } }),
      "openspec/config.yaml": "schema: spec-driven\n",
      "openspec/changes/demo/tasks.md": "- [ ] 1.1 Deliver change\n",
      "openspec/changes/demo/execution.yaml": 'version: 2\ntasks:\n  "1.1": {}\n',
    })) {
      mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text);
    }
    f.git(root, "add", "."); f.git(root, "commit", "-m", "Demo plans");
  }
}
let serial = 0;
async function coordinatorFor(f, ids) {
  const featureId = `feature-${++serial}`, change = `shared-${serial}`;
  const path = join(f.store, "openspec/changes", change, "tasks.md");
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, "- [ ] 1.1 Deliver components\n");
  f.git(f.store, "add", "."); f.git(f.store, "commit", "-m", "Shared change");
  const contract = { repository: "store-repo", context: { implementationRoot: f.roots[ids[0]], planningRoot: f.store,
    changeRoot: dirname(path), change, source: "store", storeId: "team", artifactPaths: [], references: [] } };
  const role = { harness: "codex", model: "demo", effort: "low" };
  const execute = ({ args, cwd }) => {
    if (args[0] === "status") return JSON.stringify({ root: { source: "nearest", path: cwd }, planningHome: { root: cwd }, changeRoot: "openspec/changes/demo", artifactPaths: {} });
    if (args[0] === "doctor") return '{"references":[]}';
    if (args[0] === "instructions") return '{"state":"ready"}';
    if (args[0] === "validate") return '{"items":[]}';
    throw new Error(`Unexpected ${args}`);
  };
  const coordinator = new Coordination({ root: f.store, featureId, execute, repositories: { "store-repo": f.store,
    ...Object.fromEntries(ids.map(id => [`source-${id}`, f.roots[id]])), offline: join(f.dir, "missing") } });
  const manifest = { version: 2, featureId, storeId: "team", sharedChange: change, coordinationBranch: "main",
    components: Object.fromEntries(ids.map(id => [id, { repository: `source-${id}`, change: "demo", deliveryBranch: `delivery-${id}`, dependencies: [],
      planning: { repository: "store-repo", openspecRoot: `components/${id}/openspec` },
      settings: { implementation: role, tasks: {}, review: role, repair: role, maxFixRounds: 2, setup: [], verifyIntegration: [] } }])),
    taskMapping: { "1.1": ids.map(componentId => ({ type: "merged", componentId })) }, verification: [], completion: { requireAllMerged: true } };
  coordinator.init({ contract, manifest, expectedHead: f.git(f.store, "rev-parse", "HEAD"), operationId: `init-${serial}` });
  return { coordinator, inputs: { contract } };
}

test("approval requires only participating transitions", async t => {
  const f = migrationFixture(t, ["aa", "bb", "cc"]);
  installDiscoveryProviders(t, f.dir);
  seedDemoPlans(f);
  f.importAndDeliver();
  f.transition("aa", "merge");
  const { coordinator, inputs } = await coordinatorFor(f, ["aa"]);
  assert.ok(coordinator.approvalPreview(inputs).token);
  const pending = await coordinatorFor(f, ["bb"]);
  assert.throws(() => pending.coordinator.approvalPreview(pending.inputs), /migration/i);
});

test("migration readiness binds delivery branch, Store identity and effective base", t => {
  const f = migrationFixture(t, ["aa"]);
  f.importAndDeliver();
  const before = f.git(f.roots.aa, "rev-parse", "HEAD");
  f.transition("aa", "merge");
  const input = { storeRoot: f.store, storeRevision: f.git(f.store, "rev-parse", "HEAD"), storeId: "team", component: "aa", repository: "source-aa", deliveryBranch: "delivery-aa", codeRoot: f.roots.aa, base: f.git(f.roots.aa, "rev-parse", "HEAD") };
  assert.doesNotThrow(() => assertMigrationReady(input));
  assert.throws(() => assertMigrationReady({ ...input, base: before }));
  assert.throws(() => assertMigrationReady({ ...input, deliveryBranch: "main" }), /migration/i);
  assert.throws(() => assertMigrationReady({ ...input, storeId: "other" }), /migration/i);
});

test("unrelated migration records do not gate direct components", t => {
  const f = migrationFixture(t, ["aa", "direct"]);
  const path = join(f.store, "runner/migrations/unrelated/import.json");
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, '{"unrelated":"invalid"}\n');
  f.git(f.store, "add", "."); f.git(f.store, "commit", "-m", "Unrelated evidence");
  assert.doesNotThrow(() => assertMigrationReady({ storeRoot: f.store, storeRevision: f.git(f.store, "rev-parse", "HEAD"), storeId: "team", component: "direct", repository: "source-direct", deliveryBranch: "delivery-direct", codeRoot: f.roots.direct, base: f.git(f.roots.direct, "rev-parse", "HEAD") }));
});

test("approval publication rejects delivery evidence changed after preview", async t => {
  const f = migrationFixture(t, ["aa"]);
  installDiscoveryProviders(t, f.dir);
  seedDemoPlans(f); f.importAndDeliver(); f.transition("aa", "merge");
  const { coordinator, inputs } = await coordinatorFor(f, ["aa"]);
  const preview = coordinator.approvalPreview(inputs);
  mkdirSync(join(f.roots.aa, "openspec"), { recursive: true });
  writeFileSync(join(f.roots.aa, "openspec/reintroduced.md"), "Changed planning\n");
  f.git(f.roots.aa, "add", "."); f.git(f.roots.aa, "commit", "-m", "Reintroduce planning");
  await assert.rejects(async () => coordinator.approve({ ...inputs, id: "approval", operationId: "approval", expectedHead: preview.head, token: preview.token, approvedBy: "user" }), /migration|planning|forbidden/i);
  assert.equal(coordinator.snapshot().records.filter(record => record.kind === "approval").length, 0);
});


test("approval combines independently migrated and direct components", async t => {
  const f = migrationFixture(t, ["aa", "bb", "cc"]);
  installDiscoveryProviders(t, dirname(f.store));
  seedDemoPlans(f);
  const original = { ...f.selection.components };
  for (const id of ["aa", "bb"]) {
    f.selection.id = `import-${id}`;
    f.selection.components = { [id]: original[id] };
    writeFileSync(f.input.file, JSON.stringify(f.selection));
    f.importAndDeliver(); f.transition(id, "merge");
  }
  cpSync(join(f.roots.cc, "openspec"), join(f.store, "components/cc/openspec"), { recursive: true });
  f.git(f.store, "add", "."); f.git(f.store, "commit", "-m", "Direct component plan");
  const { coordinator, inputs } = await coordinatorFor(f, ["aa", "bb", "cc"]);
  assert.ok(coordinator.approvalPreview(inputs).token);
});

test("direct readiness accepts a Store identified by its exact origin URL", t => {
  const f = migrationFixture(t, ["direct"]);
  f.git(f.store, "config", "--unset", "openspec-runner.repository");
  f.git(f.store, "remote", "add", "origin", "https://example.invalid/team/store.git");
  assert.doesNotThrow(() => assertMigrationReady({ storeRoot: f.store,
    storeRevision: f.git(f.store, "rev-parse", "HEAD"), storeId: "team", component: "direct",
    repository: "source-direct", deliveryBranch: "delivery-direct", codeRoot: f.roots.direct,
    base: f.git(f.roots.direct, "rev-parse", "HEAD") }));
});
