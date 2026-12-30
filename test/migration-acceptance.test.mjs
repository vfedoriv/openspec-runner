import { standardSessionTest } from "./helpers/native-support.mjs";
import { readComponentBinding } from "../dist/component-state.js";
import { restoreWindowsContext, windowsContextRequest } from "../dist/windows-context.js";
import { execFileSync } from "node:child_process";
import { resolveBoundExecutionContext } from "../dist/execution-context.js";
import { prepareImport } from "../dist/migration-plan.js";
import { Feature } from "../dist/feature.js";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { installDiscoveryProviders } from "./helpers/provider-discovery.mjs";
import { migrationFixture } from "./helpers/migration-fixture.mjs";

test("component membership survives onboarding in any order", t => {
  const ids = ["pkg03", "pkg01", "pkg02"];
  const f = migrationFixture(t, ids);
  const result = f.onboardByCli([...ids].reverse());
  assert.deepEqual([...result.verifiedComponentIds].sort(), [...ids].sort());
  assert.equal(result.state, "transitioned");
});

for (const count of [1, 2]) test(`CLI onboarding accepts ${count} same-purpose repositories`, t => {
  const ids = Array.from({ length: count }, (_, i) => `library${i}`);
  const f = migrationFixture(t, ids);
  assert.equal(f.onboardByCli(ids.reverse()).state, "transitioned");
});

for (const count of [1, 20]) test(`planning preserves 1300 files across ${count} arbitrary repositories`, t => {
  const ids = Array.from({ length: count }, (_, i) => `pkg${String(i).padStart(2, "0")}`);
  const f = migrationFixture(t, ids);
  for (let i = 0; i < ids.length; i++) {
    const changes = {};
    for (let n = i; n < 1300; n += count) changes[`openspec/specs/file-${n}.md`] = `Raw ${n}\n`;
    f.commit(f.roots[ids[i]], changes);
  }
  const before = f.git(f.store, "rev-parse", "HEAD");
  const plan = f.cli("store", "migrate", "plan", "--file", f.file, "--store", f.store, "--map", f.mapPath, "--json");
  assert.equal(plan.exit, 0, plan.stderr || plan.stdout);
  assert.ok(plan.json.token);
  const projection = prepareImport(f.input);
  const files = projection.candidate.edits.filter(edit => /specs\/file-\d+\.md$/.test(edit.path));
  assert.equal(files.length, 1300);
  for (const edit of files) {
    const [, id, ...source] = edit.path.split("/");
    assert.deepEqual(edit.after.bytes, execFileSync("git", ["show", `HEAD:${source.join("/")}`], { cwd: f.roots[id] }));
  }
  assert.equal(f.git(f.store, "rev-parse", "HEAD"), before);
  assert.equal(f.git(f.store, "status", "--porcelain"), "");
});

test("delivered evidence survives clone remapping and later independent groups", t => {
  const f = migrationFixture(t, ["alpha", "beta"]);
  const components = { ...f.selection.components };
  const original = f.git(f.roots.alpha, "rev-parse", "HEAD");
  const bytes = execFileSync("git", ["show", "HEAD:openspec/specs/alpha.md"], { cwd: f.roots.alpha });
  writeFileSync(join(f.roots.alpha, "unrelated.txt"), "Keep local dirt\n");
  f.selection.components = { alpha: components.alpha };
  writeFileSync(f.file, JSON.stringify(f.selection));
  f.onboardByCli(["alpha"]);
  const receipt = readFileSync(join(f.store, "runner/migrations/initial-import/import.json"));
  assert.equal(f.git(f.roots.alpha, "merge-base", "--is-ancestor", original, "HEAD"), "");
  assert.deepEqual(execFileSync("git", ["show", "HEAD:components/alpha/openspec/specs/alpha.md"], { cwd: f.store }), bytes);
  assert.equal(readFileSync(join(f.roots.alpha, "unrelated.txt"), "utf8"), "Keep local dirt\n");
  assert.equal(f.git(f.roots.alpha, "ls-tree", "--name-only", "HEAD", "openspec", ".openspec-runner"), "");
  f.selection.id = "later-group"; f.selection.components = { beta: components.beta };
  writeFileSync(f.file, JSON.stringify(f.selection));
  assert.equal(f.onboardByCli(["beta"]).state, "transitioned");
  assert.deepEqual(readFileSync(join(f.store, "runner/migrations/initial-import/import.json")), receipt);
  const clone = join(f.dir, "fresh store");
  f.git(f.dir, "clone", "--quiet", f.store, clone);
  f.git(clone, "config", "openspec-runner.repository", "store-repo");
  const map = JSON.parse(readFileSync(f.mapPath)); map["store-repo"] = clone;
  writeFileSync(f.mapPath, JSON.stringify(map));
  const verified = f.cli("store", "migrate", "verify", "initial-import", "--store", clone, "--map", f.mapPath, "--delivery", "--json");
  assert.equal(verified.exit, 0, verified.stdout || verified.stderr);
  assert.deepEqual(verified.json.verifiedComponentIds, ["alpha"]);
});


standardSessionTest(import.meta.url, "verified migration hands off to fresh v2 CLI approval assignment and import", async t => {
  // Restore the protected import before the fixture removes its temporary tree.
  let context;
  if (process.platform === "win32") t.after(() => {
    if (!context) return;
    const binding = readComponentBinding({ stateDir: context.runtimeDir, change: "demo" });
    if (binding) restoreWindowsContext(windowsContextRequest(context.runtimeDir, binding));
  });
  const f = migrationFixture(t, ["library"]);
  installDiscoveryProviders(t, f.dir);
  f.commit(f.roots.library, {
    "openspec/config.yaml": "schema: spec-driven\n",
    "openspec/runner.yaml": JSON.stringify({ version: 2, defaultAgent: "codex", agents: { codex: { defaultModel: "demo" } }, worktrees: "git", terminal: "manual", cleanup: "manual" }),
    "openspec/changes/demo/tasks.md": "- [ ] 1.1 Fresh implementation\n",
    "openspec/changes/demo/execution.yaml": 'version: 2\ntasks:\n  "1.1": {}\n',
  });
  const oldRuntime = join(f.roots.library, ".git/openspec-runner");
  mkdirSync(join(oldRuntime, "features"), { recursive: true });
  const historical = { approval: { id: "historical-approval", approvedBy: "old-owner" }, attempts: [{ id: "historical-task", session: "historical-session", phase: "completed", task: "1.1" }], jobs: [{ id: "historical-review", phase: "completed" }] };
  writeFileSync(join(oldRuntime, "demo.json"), JSON.stringify(historical));
  writeFileSync(join(oldRuntime, "features/demo.json"), JSON.stringify(historical));
  f.onboardByCli(["library"]);
  const bin = join(f.dir, "openspec-bin"); mkdirSync(bin);
  const executable = join(bin, "openspec");
  writeFileSync(executable, `#!/usr/bin/env node
const a=process.argv.slice(2),cwd=process.cwd();
if(a[0]==='--version')console.log('fixture');
else if(a[0]==='status')console.log(JSON.stringify({root:{source:'store',path:cwd,store_id:'team'},planningHome:{root:cwd},changeRoot:'openspec/changes/'+a[a.indexOf('--change')+1],artifactPaths:{}}));
else if(a[0]==='doctor')console.log('{"references":[]}');
else console.log('{"state":"ready","items":[]}');
`); chmodSync(executable, 0o755);
  const previous = process.env.PATH; process.env.PATH = `${bin}${delimiter}${previous}`;
  t.after(() => { process.env.PATH = previous; });
  f.commit(f.store, { "openspec/config.yaml": "schema: spec-driven\n", "openspec/changes/shared/tasks.md": "- [ ] 1.1 Deliver library\n" });
  const role = { harness: "codex", model: "demo", effort: "low" };
  const manifest = { version: 2, featureId: "fresh", storeId: "team", sharedChange: "shared", coordinationBranch: "main",
    components: { library: { repository: "source-library", change: "demo", deliveryBranch: "delivery-library", dependencies: [],
      planning: { repository: "store-repo", openspecRoot: "components/library/openspec" },
      settings: { implementation: role, tasks: {}, review: role, repair: role, maxFixRounds: 2, setup: [], verifyIntegration: [] } } },
    taskMapping: { "1.1": [{ type: "merged", componentId: "library" }] }, verification: [], completion: { requireAllMerged: true } };
  const file = join(f.dir, "fresh.json"); writeFileSync(file, JSON.stringify(manifest));
  const run = (...args) => { const r = f.cli(...args, "--json"); assert.equal(r.exit, 0, r.stdout || r.stderr); return r.json; };
  writeFileSync(f.mapPath, JSON.stringify({ "store-repo": f.store, "source-library": f.roots.library }));
  const head = () => f.git(f.store, "rev-parse", "HEAD");
  const command = action => ["coordination", action, "fresh", "--store", f.store, "--map", f.mapPath];
  run(...command("init"), "--file", file, "--expected-head", head(), "--operation", "fresh-init");
  for (const [action, extra] of [["approve", ["--approved-by", "maintainer"]], ["assign", ["--component", "library", "--owner", "owner"]]]) {
    const preview = run(...command(action), ...extra, "--dry-run");
    run(...command(action), ...extra, "--id", action, "--operation", action, "--expected-head", head(), "--confirm", preview.token);
  }
  const component = ["fresh", "--root", f.roots.library, "--store", f.store, "--repository", "source-library", "--component", "library", "--assignment", "assign", "--owner", "owner"];
  const inspected = run("component", "inspect", ...component);
  const imported = run("component", "import", ...component, "--expected-head", head(), "--confirm", inspected.token);
  assert.equal(imported.phase ?? imported.binding?.phase, "ready");
  context = resolveBoundExecutionContext({ implementationRoot: f.roots.library, storeRoot: f.store, featureId: "fresh", componentId: "library", change: "demo" });
  const feature = new Feature(f.roots.library, undefined, context);
  assert.deepEqual(feature.runner.read("demo").attempts, []);
  assert.deepEqual(feature.read("demo").approval.satisfiedTasks, []);
  assert.doesNotMatch(JSON.stringify(feature.read("demo")), /historical-approval|historical-session|historical-task/);
  assert.deepEqual(JSON.parse(readFileSync(join(oldRuntime, "demo.json"))), historical);
  assert.doesNotMatch(JSON.stringify(feature.runner.read("demo")), /historical-approval|historical-session|historical-task/);
  assert.doesNotMatch(JSON.stringify(imported), /historical-approval|historical-session/);
});

test("a prepared component can resume after peers finish", t => {
  const f = migrationFixture(t, ["paused", "peer"]);
  f.importAndDeliver();
  const run = (action, flags = []) => {
    const result = f.cli("store", "migrate", action, f.selection.id, "--store", f.store, "--map", f.mapPath, "--json", ...flags);
    assert.equal(result.exit, 0, result.stdout || result.stderr); return result.json;
  };
  const preview = run("finalize", ["--component", "paused", "--dry-run"]);
  const prepared = run("finalize", ["--component", "paused", "--confirm", preview.token]);
  f.transition("peer");
  assert.equal(run("status").state, "partially_delivered");
  const ref = prepared.effects[0].ref;
  assert.equal(run("verify", ["--component", "paused", "--review-ref", ref]).state, "delivery_ready");
  f.deliver(f.roots.paused, ref);
  assert.equal(run("verify", ["--delivery"]).state, "transitioned");
});
