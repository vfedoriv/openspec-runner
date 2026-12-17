import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { featureFixture, featureSettings, git } from "./helpers/feature-fixture.mjs";
import { storePlanningFixture } from "./helpers/store-planning-fixture.mjs";

const cli = (cwd, ...args) => JSON.parse(execFileSync(process.execPath, [resolve("bin/openspec-runner.js"), ...args, "--json"], { cwd, encoding: "utf8", stdio: "pipe" }));
const preview = (root, ...args) => cli(root, "execution-profile", "preview", "demo", "--profile", "careful", "--dry-run", ...args);
const catalog = "version: 1\nprofiles:\n  careful:\n    maxParallel: 7\n    maxFixRounds: 3\n    requireIndependentReview: true\n";

test("profile preview discloses project-wide effects and preserves imported settings", async t => {
  const { root, dir, f, r } = featureFixture(t, { unchecked: true });
  const path = join(root, "openspec/execution-profiles.yaml"), file = join(dir, "settings.json");
  mkdirSync(join(root, "openspec/changes/other-feature"));
  writeFileSync(path, catalog);
  writeFileSync(file, JSON.stringify({ ...featureSettings, maxFixRounds: undefined }));
  f.start("demo");
  const originalHead = git(root, "rev-parse", "HEAD");
  const draft = preview(root, "--file", file);
  assert.ok(draft.projectImpact.includes("other-feature"));
  assert.equal(draft.gitHead, originalHead);
  assert.equal(draft.canApply, false);
  const patch = join(dir, "project.json");
  writeFileSync(patch, JSON.stringify(draft.projectPatch));
  const edit = (...args) => cli(root, "runner-settings", "--file", patch, ...args);
  const token = edit("--dry-run").token;
  writeFileSync(path, catalog + "# changed");
  assert.throws(() => edit("--confirm", token));
  assert.equal(git(root, "diff"), "");
  writeFileSync(path, catalog);
  assert.ok(edit("--confirm", token).applied);
  git(root, "add", "openspec"); git(root, "commit", "-m", "Project");
  const ready = preview(root, "--file", file);
  assert.equal(ready.canApply, true, ready.diagnostics.join());
  const approved = f.planPreview("demo", ready.settings);
  assert.equal(approved.maxFixRounds, 3);
  writeFileSync(path, catalog + "# changed");
  assert.throws(() => f.planPreview("demo", ready.settings), /stale/);
  writeFileSync(path, catalog);
  await f.approve("demo", ready.settings, approved.token);
  const original = r.preview("demo", ["1.1"]).tasks[0].settings;
  writeFileSync(path, "invalid");
  const resumed = new (r.constructor)(root).preview("demo", ["1.1"]).tasks[0].settings;
  assert.deepEqual(resumed, original);
  assert.equal(f.read("demo").approval.maxFixRounds, 3);
  assert.equal(f.read("demo").approval.review.model, featureSettings.review.model);
});

test("Store preview selects component project and emits scoped manifest edits", t => {
  const { storeRoot, write } = storePlanningFixture(t);
  write("components/api/openspec/execution-profiles.yaml", catalog.replace("    maxParallel: 7\n", ""));
  write("runner/features/product/manifest.yaml", JSON.stringify({
    version: 2, featureId: "product", storeId: "team", sharedChange: "shared", coordinationBranch: "main",
    components: { api: { repository: "api", change: "demo", deliveryBranch: "main", dependencies: [],
      planning: { repository: "contracts", openspecRoot: "components/api/openspec" },
      settings: { ...featureSettings, tasks: {}, verifyIntegration: [] } } },
    taskMapping: { "1.1": [{ type: "merged", componentId: "api" }] }, verification: [], completion: { requireAllMerged: true },
  }));
  git(storeRoot, "add", "."); git(storeRoot, "commit", "-m", "Manifest");
  const draft = preview(storeRoot, "--store", storeRoot, "--feature", "product", "--component", "api");
  assert.equal(draft.selection.componentId, "api");
  assert.deepEqual(draft.manifestPatch.changes, [{ path: ["components", "api", "settings", "maxFixRounds"], value: 3 }]);
  assert.equal(git(storeRoot, "status", "--porcelain"), "");
});
