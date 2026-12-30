import test from "node:test";
import assert from "node:assert/strict";
import { linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inventorySelection, inventorySource, inspectDestination } from "../dist/migration-inventory.js";
import { resolveScope } from "../dist/migration-selection.js";
import { migrationFixture } from "./helpers/migration-fixture.mjs";

test("ignored material underneath planning blocks removal", t => {
  const f = migrationFixture(t, ["a"]);
  f.commit(f.roots.a, { ".gitignore": "openspec/.local/\n" });
  mkdirSync(join(f.roots.a, "openspec/.local/.git"), { recursive: true });
  const result = inventorySource(resolveScope(f.input).components.a);
  assert.ok(result.findings.some(x => x.code === "nested_checkout" && x.severity === "blocker"));
});

test("inventory keeps bytewise files, separates counts, and ignores unrelated dirt", t => {
  const f = migrationFixture(t, ["a"]);
  f.commit(f.roots.a, {
    "openspec/specs/z.md": "# z\n",
    "openspec/specs/a.md": "# a\n",
    "openspec/changes/archive/old/tasks.md": "- [x] historical\n",
    "outside.txt": "unrelated local edit\n",
  });
  f.chmod(f.roots.a, "openspec/specs/z.md", 0o755);
  f.git(f.roots.a, "add", "--chmod=+x", "openspec/specs/z.md");
  f.git(f.roots.a, "commit", "-m", "Set executable mode");
  writeFileSync(join(f.roots.a, "outside.txt"), "unrelated unstaged dirt\n");
  const result = inventorySource(resolveScope(f.input).components.a);
  assert.equal(result.tree, f.git(f.roots.a, "rev-parse", "HEAD:openspec"));
  assert.deepEqual(result.blobs.map(blob => blob.path), [...result.blobs.map(blob => blob.path)].sort());
  assert.equal(result.blobs.find(blob => blob.path === "openspec/specs/a.md").mode, "100644");
  assert.equal(result.blobs.find(blob => blob.path === "openspec/specs/z.md").mode, "100755");
  assert.equal(result.blobs.find(blob => blob.path === "openspec/specs/a.md").digest.length, 64);
  assert.deepEqual(result.findings.filter(x => x.severity === "blocker"), []);
  assert.deepEqual(result.counts, { specs: 2, active: 0, archived: 1, trackedFiles: result.blobs.length });
});

test("smaller injected budgets block the complete inventory without truncation", t => {
  const f = migrationFixture(t, ["a"]);
  f.commit(f.roots.a, { "openspec/specs/second.md": "# second\n" });
  const result = inventorySource(resolveScope(f.input).components.a, { maxBlobBytes: 2, maxTotalBytes: 4, maxEntries: 1 });
  assert.equal(result.blobs.length, 2);
  assert.ok(result.findings.some(x => x.code === "inventory_blob_limit"));
  assert.ok(result.findings.some(x => x.code === "inventory_size_limit"));
  assert.ok(result.findings.some(x => x.code === "inventory_entry_limit"));
});

test("dirty index, working files, and empty change directories are reported", t => {
  const f = migrationFixture(t, ["a"]);
  writeFileSync(join(f.roots.a, "openspec/specs/a.md"), "# staged\n");
  f.git(f.roots.a, "add", "openspec/specs/a.md");
  writeFileSync(join(f.roots.a, "openspec/specs/a.md"), "# unstaged\n");
  mkdirSync(join(f.roots.a, "openspec/changes/empty-change"), { recursive: true });
  const result = inventorySource(resolveScope(f.input).components.a);
  assert.ok(result.findings.some(x => x.code === "index_changed"));
  assert.ok(result.findings.some(x => x.code === "working_changed"));
  assert.ok(result.findings.some(x => x.code === "untracked_directory" && x.path?.includes("empty-change")));
});

test("links, hard links, and portable path aliases block inventory", t => {
  const f = migrationFixture(t, ["a"]);
  const root = f.roots.a;
  if (process.platform !== "win32") writeFileSync(join(root, "openspec/specs/Readme.md"), "one\n");
  writeFileSync(join(root, "openspec/specs/README.md"), "two\n");
  const external = join(f.dir, "external.txt");
  writeFileSync(external, "linked\n");
  linkSync(external, join(root, "openspec/specs/hard-link.md"));
  if (process.platform !== "win32") symlinkSync(external, join(root, "openspec/specs/symbolic-link.md"));
  f.git(root, "add", "openspec");
  if (process.platform === "win32") {
    // NTFS normally folds case and creating file symlinks can require elevation.
    const blob = f.git(root, "hash-object", "-w", external);
    f.git(root, "-c", "core.ignorecase=false", "update-index", "--add", "--cacheinfo", "100644", blob, "openspec/specs/Readme.md");
    f.git(root, "update-index", "--add", "--cacheinfo", "120000", blob, "openspec/specs/symbolic-link.md");
  }
  f.git(root, "commit", "-m", "Add aliased and linked paths");
  const result = inventorySource(resolveScope(f.input).components.a);
  assert.ok(result.findings.some(x => x.code === "path_alias"));
  assert.ok(result.findings.some(x => x.code === "hard_link"));
  assert.ok(result.findings.some(x => x.code === "unsupported_file_mode" && x.path?.endsWith("symbolic-link.md")));
});

test("directory links and junctions are never traversed", t => {
  const f = migrationFixture(t, ["a"]);
  const target = join(f.roots.a, "openspec/external");
  try { symlinkSync(f.dir, target, process.platform === "win32" ? "junction" : "dir"); }
  catch (error) { t.skip(`directory links are unavailable: ${error.message}`); return; }
  const result = inventorySource(resolveScope(f.input).components.a);
  assert.ok(result.findings.some(x => x.code === "unsafe_working_redirect" && x.path?.endsWith("external")));
  assert.ok(!result.blobs.some(blob => blob.path.includes("external/")));
});

test("gitlinks block inventory and an empty project cannot be imported", t => {
  const f = migrationFixture(t, ["a"]);
  const root = f.roots.a;
  f.git(root, "update-index", "--add", "--cacheinfo", "160000", "0123456789012345678901234567890123456789", "openspec/submodule");
  f.git(root, "commit", "-m", "Add gitlink");
  const result = inventorySource(resolveScope(f.input).components.a);
  assert.ok(result.findings.some(x => x.severity === "blocker" && /submodule|tree/i.test(x.code)));

  const empty = migrationFixture(t, ["empty"]);
  empty.commit(empty.roots.empty, { "openspec/specs/empty.md": null });
  const emptyResult = inventorySource(resolveScope(empty.input).components.empty);
  assert.ok(emptyResult.findings.some(x => x.code === "empty_project" && x.severity === "blocker"));
});

test("tracked runtime data and Store pointers require remediation", t => {
  const f = migrationFixture(t, ["a"]);
  f.commit(f.roots.a, {
    "openspec/.local/store-checkout.yaml": "store: ../shared-store\n",
    "openspec/.local/cache/state.json": "{}\n",
  });
  const result = inventorySource(resolveScope(f.input).components.a);
  assert.ok(result.findings.some(x => x.code === "store_pointer"));
  assert.ok(result.findings.some(x => x.code === "runtime_data"));
});

test("destination rejects populated targets and permits a sole runner candidate", t => {
  const f = migrationFixture(t, ["a"]);
  let scope = resolveScope(f.input);
  f.commit(f.store, { "components/a/openspec/runner.yaml": "version: 2\n" });
  scope = resolveScope(f.input);
  assert.equal(inspectDestination(scope, "a").some(x => x.severity === "blocker"), false);
  f.commit(f.store, { "components/a/openspec/specs/existing.md": "# existing\n" });
  scope = resolveScope(f.input);
  assert.ok(inspectDestination(scope, "a").some(x => x.code === "destination_occupied" && x.severity === "blocker"));
});

test("destination rejects a file that blocks the component directory path", t => {
  const f = migrationFixture(t, ["a"]);
  f.commit(f.store, { components: "not a directory\n" });
  const findings = inspectDestination(resolveScope(f.input), "a");
  assert.ok(findings.some(x => x.code === "destination_occupied"));
});

test("destination reports a checkout that no longer matches selected ownership", t => {
  const f = migrationFixture(t, ["a"]);
  const scope = resolveScope(f.input);
  scope.selection.components.a.repository = "different-repository";
  assert.ok(inspectDestination(scope, "a").some(x => x.code === "disconnected_ownership"));
});

test("destination checks shared outputs and Store metadata", t => {
  const f = migrationFixture(t, ["a"]);
  const scope = resolveScope(f.input);
  mkdirSync(join(f.store, "openspec"), { recursive: true });
  mkdirSync(join(f.store, ".openspec-store"), { recursive: true });
  writeFileSync(join(f.store, "openspec/runner.yaml"), "version: 2\n");
  writeFileSync(join(f.store, ".openspec-store/store.yaml"), "id: team\n");
  const findings = inspectDestination(scope, "a");
  assert.ok(findings.some(x => x.path === "openspec/runner.yaml" && x.code === "untracked_path"));
  assert.ok(findings.some(x => x.path === ".openspec-store/store.yaml" && x.code === "untracked_path"));
});

test("destination detects an existing manifest that claims the target for another repository", t => {
  const f = migrationFixture(t, ["a"]);
  const role = { harness: "codex", model: "session", effort: "low" };
  f.commit(f.store, { "runner/features/existing/manifest.yaml": JSON.stringify({
    version: 2,
    featureId: "existing",
    storeId: "team",
    sharedChange: "shared",
    coordinationBranch: "main",
    components: { a: {
      repository: "unrelated-repository",
      change: "demo",
      deliveryBranch: "main",
      dependencies: [],
      planning: { repository: "contracts", openspecRoot: "components/a/openspec" },
      settings: { implementation: role, tasks: {}, review: role, repair: role, maxFixRounds: 2, verifyIntegration: [], setup: [] },
    } },
    taskMapping: {},
    verification: [],
    completion: { requireAllMerged: true },
  }) });
  const findings = inspectDestination(resolveScope(f.input), "a");
  assert.ok(findings.some(x => x.code === "disconnected_ownership" && x.path?.endsWith("manifest.yaml")));
});

test("selected inventory enforces cumulative source and Store budgets", t => {
  const sourceFixture = migrationFixture(t, ["a", "b"]);
  sourceFixture.commit(sourceFixture.roots.a, { "openspec/specs/a.md": "#\n" });
  sourceFixture.commit(sourceFixture.roots.b, { "openspec/specs/b.md": "#\n" });
  const sourceLimited = inventorySelection(resolveScope(sourceFixture.input), { maxBlobBytes: 10, maxTotalBytes: 3, maxEntries: 1 });
  assert.deepEqual(Object.keys(sourceLimited.sources), ["a"]);
  assert.ok(sourceLimited.findings.some(x => x.code === "inventory_group_size_limit"));
  assert.ok(sourceLimited.findings.some(x => x.code === "inventory_group_entry_limit"));
  assert.deepEqual(sourceLimited.unscannedScopes, [
    { component: "b", scope: "destination" },
    { component: "b", scope: "source" },
  ]);

  const f = migrationFixture(t, ["a", "b"]);
  f.commit(f.roots.a, { "openspec/specs/a.md": "#\n" });
  f.commit(f.roots.b, { "openspec/specs/b.md": "#\n" });
  f.commit(f.store, { "components/other/openspec/runner.yaml": "x\n" });
  const result = inventorySelection(resolveScope(f.input), { maxBlobBytes: 10, maxTotalBytes: 7, maxEntries: 3 });
  assert.ok(result.findings.some(x => x.code === "inventory_group_size_limit"));
  assert.ok(result.findings.some(x => x.code === "inventory_group_entry_limit"));
  assert.deepEqual(Object.keys(result.sources), ["a", "b"]);
  assert.ok(result.destinations.b.some(x => x.code === "inventory_group_size_limit"));
  assert.ok(result.destinations.b.some(x => x.code === "inventory_group_entry_limit"));
  assert.ok(result.unscannedScopes.some(x => x.component === "b" && x.scope === "destination"));
  assert.equal(result.sources.a.blobs.length, 1);
  assert.equal(result.sources.b.blobs.length, 1);
});
