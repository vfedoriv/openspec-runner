import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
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

import { previewExecutionProfile } from "../dist/execution-profile-cli.js";
import { Runner } from "../dist/runner.js";

test("launch and resume stay pinned when a template changes", async t => {
  const { root, r, f } = featureFixture(t, { unchecked: true });
  const path = join(root, "openspec/execution-profiles.yaml");
  const ref = { harness: "codex", modelProfile: "careful" };
  writeFileSync(path, JSON.stringify({ version: 1, profiles: { careful: { roles: { implementation: ref, review: ref, repair: ref } } } }));
  writeFileSync(join(root, "openspec/model-policy.yaml"), JSON.stringify({ version: 1, harnesses: { codex: {
    profiles: [{ id: "careful", model: "test-model", effort: "high" }] } } }));
  git(root, "add", "."); git(root, "commit", "-m", "Profiles");
  f.start("demo");
  const draft = previewExecutionProfile({ id: "careful", change: "demo", settings: {} }, root);
  assert.equal(draft.canApply, true, draft.diagnostics.join());
  await f.approve("demo", draft.settings, f.planPreview("demo", draft.settings).token);
  writeFileSync(path, "invalid");
  const [attempt] = await r.launch("demo", ["1.1"]);
  assert.equal(attempt.settings.model, "test-model");
  new Runner(attempt.path).begin("demo", attempt.task, attempt.id, "test-task");
  const original = r.attach("demo", attempt.task).command;
  assert.match(JSON.stringify(original), /test-model/);
  writeFileSync(path, "version: 1\nprofiles: {careful: {maxFixRounds: 0}}");
  assert.deepEqual(new Runner(root).attach("demo", attempt.task).command, original);
});

test("mapped v1 component retains checks", t => {
  const { storeRoot, write, dir } = storePlanningFixture(t);
  const { root } = featureFixture(t, { unchecked: true, checks: [["node","--test"]] });
  git(root, "config", "openspec-runner.repository", "api");
  writeFileSync(join(root,"openspec/execution-profiles.yaml"), JSON.stringify({ version: 1, profiles: { careful: { maxFixRounds: 3 } } }));
  const map = join(dir, "map.json");
  writeFileSync(map, JSON.stringify({api: root}));
  write("runner/features/product/manifest.yaml", JSON.stringify({
    version: 1, featureId: "product", storeId: "team", sharedChange: "shared", coordinationBranch: "main",
    components: { api: { repository: "api", change: "demo", deliveryBranch: "main", dependencies: [],
      settings: { ...featureSettings, tasks: {}, verifyIntegration: [["pnpm", "test"]] } } },
    taskMapping: { "1.1": [{ type: "merged", componentId: "api" }] }, verification: [], completion: { requireAllMerged: true },
  }));
  git(storeRoot, "add", "."); git(storeRoot, "commit", "-m", "Manifest");
  const draft = previewExecutionProfile({ change: "demo", id: "careful", store: storeRoot, component: "api", feature: "product", settings: {}, map }, root);
  assert.equal(draft.selection.root, root);
  assert.equal(draft.canApply, false);
  assert.match(draft.diagnostics.join(), /Preserve existing manifest checks/);
  assert.equal(draft.manifestPatch, undefined);
});

test("linked concurrency review includes peer features and survives a change of working directory", t => {
  const { storeRoot, write, dir } = storePlanningFixture(t);
  const { root } = featureFixture(t);
  git(root, "config", "openspec-runner.repository", "api");
  writeFileSync(join(root, "openspec/execution-profiles.yaml"), catalog);
  writeFileSync(join(dir, "map.json"), JSON.stringify({ api: root }));
  for (const featureId of ["product", "other-feature"]) {
    write("runner/features/" + featureId + "/manifest.yaml", JSON.stringify({
      version: 1, featureId, storeId: "team", sharedChange: "shared", coordinationBranch: "main",
      components: { api: { repository: "api", change: "demo", deliveryBranch: "main", dependencies: [],
        settings: { ...featureSettings, tasks: {}, verifyIntegration: [] } } },
      taskMapping: { "1.1": [{ type: "merged", componentId: "api" }] }, verification: [], completion: { requireAllMerged: true },
    }));
  }
  git(storeRoot, "add", "."); git(storeRoot, "commit", "-m", "Shared project");
  const result = preview(dir, "--store", "store", "--feature", "product", "--component", "api", "--map", "map.json");
  assert.ok(result.projectImpact.includes("other-feature"));
  const patch = join(dir, "project.json");
  writeFileSync(patch, JSON.stringify(result.projectPatch));
  const edit = (...args) => cli(root, "runner-settings", "--file", patch, ...args);
  const review = edit("--dry-run");
  assert.ok(review.impacts.some(i => i.featureId === "other-feature"));
  assert.ok(edit("--confirm", review.token).applied);
});

test("review and commit missing checks without running them", t => {
  const original = ["echo", "baseline"];
  const {root, dir, f} = featureFixture(t, { checks: [original] });
  f.start("demo");
  const path = join(root, "openspec/execution-profiles.yaml");
  const marker = join(dir, "executed");
  const extra = [process.execPath, "-e", "require('node:fs').writeFileSync(process.argv[1], 'ran')", marker];
  writeFileSync(path, JSON.stringify({ version: 1, profiles: { careful: { requiredChecks: [original, extra] } } }));
  const file = join(dir, "settings.json");
  writeFileSync(file, JSON.stringify(featureSettings));
  const select = () => preview(root, "--file", file);
  const first = select();
  assert.equal(first.canApply, false);
  assert.deepEqual(first.projectPatch.changes, [{path: ["verifyIntegration"], value: [original, extra]}]);
  const patch = join(dir, "patch.json");
  writeFileSync(patch, JSON.stringify(first.projectPatch));
  const edit = (...args) => cli(root, "runner-settings", "--file", patch, ...args);
  assert.ok(edit("--confirm", edit("--dry-run").token).applied);
  assert.equal(select().canApply, false);
  git(root, "add", "."); git(root, "commit", "-m", "Checks");
  const ready = select();
  assert.equal(ready.canApply, true);
  assert.deepEqual(f.planPreview("demo", ready.settings).verifyIntegration, [original, extra]);
  assert.equal(existsSync(marker), false);
});
