import test from "node:test";
import assert from "node:assert/strict";
import fs, { existsSync, symlinkSync, renameSync, readFileSync, readdirSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, relative, sep } from "node:path";
import { git, storePlanningFixture } from "./helpers/store-planning-fixture.mjs";
import { loadPlan } from "../dist/plan.js";
import { loadSourcePlan, pinStorePlan } from "../dist/planning-source.js";
import * as planning from "../dist/planning-source.js";

test("local planning source preserves the complete existing plan", t => {
  const f = storePlanningFixture(t), root = join(f.storeRoot, "components/api");
  assert.deepEqual(loadSourcePlan({ kind: "local", root, change: "demo" }), loadPlan(root, "demo"));
});

test("Store sources load each component's approved configuration, tasks, specs and guidance from Git", t => {
  const f = storePlanningFixture(t);
  f.write("components/api/openspec/runner.yaml", "invalid: tree\n");
  f.write("components/api/guidance.md", "dirty checkout\n");
  for (const component of ["api", "web"]) {
    const source = pinStorePlan(f.input(component));
    const plan = loadSourcePlan(JSON.parse(JSON.stringify(source)));
    assert.equal(plan.config.defaultModel, component);
    assert.equal(plan.tasks[0].description, "Deliver change");
    assert.equal(plan.fingerprint, source.fingerprint);
    assert.ok(source.files.every(file => file.path.startsWith(`components/${component}/`)));
    assert.ok(source.files.some(file => file.path.endsWith("/specs/contract/spec.md")));
    assert.equal(source.files.find(file => file.path.endsWith("/guidance.md")).content, "\ufeffRules\r\n");
    assert.equal(JSON.stringify(source).includes(f.storeRoot.replaceAll("\\", "\\\\")), false);
    const tampered = structuredClone(source);
    tampered.files.find(file => file.path.endsWith("/runner.yaml")).content += "\n";
    assert.throws(() => loadSourcePlan(tampered), /fingerprint/i);
    assert.throws(() => loadSourcePlan({ ...source, checkout: f.code }), /field/i);
    const extendedFile = structuredClone(source);
    extendedFile.files[0].absolutePath = f.code;
    assert.throws(() => loadSourcePlan(extendedFile), /field/i);
  }
  assert.equal(existsSync(join(f.code, "openspec")), false);
});

test("only approved numbered task completion and unrelated Store commits are excluded from plan drift", t => {
  const f = storePlanningFixture(t);
  const pin = () => pinStorePlan({ ...f.input(), revision: git(f.storeRoot, "rev-parse", "HEAD") });
  const original = pin();
  f.write("components/web/guidance.md", "new web guidance\n");
  f.write("components/api/openspec/changes/demo/tasks.md", "- [x] 1.1 Deliver change\n");
  git(f.storeRoot, "commit", "-am", "Accept API progress");
  assert.equal(pin().fingerprint, original.fingerprint);
  assert.equal(loadSourcePlan(pin()).tasks[0].completed, true);
  f.write("components/api/guidance.md", "new api guidance\n");
  git(f.storeRoot, "commit", "-am", "Change API rules");
  assert.notEqual(pin().fingerprint, original.fingerprint);
});

test("readiness validates the component at its pinned revision and rejects dirty approval inputs", t => {
  const f = storePlanningFixture(t), input = f.input(), source = pinStorePlan(input);
  const validate = (execute = input.execute) => planning.validateStorePlanReadiness({ storeRoot: f.storeRoot, source, execute });
  assert.doesNotThrow(() => validate());
  assert.throws(() => validate(request => request.args[0] === "instructions" ? '{"state":"blocked"}' : input.execute(request)), /not ready/i);
  f.write("components/web/guidance.md", "unrelated dirty plan\n");
  assert.doesNotThrow(() => validate());
  f.write("components/api/openspec/changes/demo/untracked.md", "unapproved artifact\n");
  assert.throws(() => validate(), /committed|dirty|revision/i);
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Later plan");
  assert.throws(() => validate(), /committed|dirty|revision/i);
});

test("Store source rejects unsafe roots, mismatched identity, missing capabilities, and redirected planning projects", t => {
  const f = storePlanningFixture(t), input = f.input();
  for (const openspecRoot of ["../openspec", "components/api/../web/openspec", "openspec", "components/.git/openspec"])
    assert.throws(() => pinStorePlan({ ...input, openspecRoot }), /root|path/i);
  assert.throws(() => pinStorePlan({ ...input, repository: "other" }), /identity/i);
  assert.throws(() => pinStorePlan({ ...input, revision: "HEAD" }), /revision/i);
  assert.throws(() => pinStorePlan({ ...input, execute: () => "{}" }), /capability/i);
  assert.throws(() => pinStorePlan({ ...input, execute: request => {
    const result = JSON.parse(input.execute(request));
    if (request.args[0] === "status") result.root.path = f.code;
    return JSON.stringify(result);
  } }), /root/i);
  assert.throws(() => pinStorePlan({ ...input, execute: request => {
    const result = JSON.parse(input.execute(request));
    if (request.args[0] === "status") result.changeRoot = "openspec/changes/other";
    return JSON.stringify(result);
  } }), /root/i);
  const actual = join(f.storeRoot, "components/api"), moved = join(f.dir, "outside");
  renameSync(actual, moved); symlinkSync(moved, actual, "junction");
  assert.throws(() => pinStorePlan(input), /redirect|symlink/i);
});

test("Store configuration cannot reference escaping, missing or committed symlink supplements", t => {
  const f = storePlanningFixture(t);
  const root = "components/api";
  const pin = () => pinStorePlan({ ...f.input(), revision: git(f.storeRoot, "rev-parse", "HEAD") });
  for (const path of ["../web/guidance.md", "missing.md", "link.md"]) {
    f.write(`${root}/openspec/runner.yaml`, JSON.stringify({ version: 2, defaultAgent: "codex", agents: { codex: { defaultModel: "session", planningRules: path } } }));
    git(f.storeRoot, "add", ".");
    if (path === "link.md") git(f.storeRoot, "update-index", "--add", "--cacheinfo", "120000", git(f.storeRoot, "hash-object", "-w", `${root}/guidance.md`), `${root}/link.md`);
    git(f.storeRoot, "commit", "-m", "Configure supplement");
    assert.throws(pin, /path|missing|symlink|supplement/i);
  }
});

test("discovery and validation read the approved component even during transient edits to the Store checkout", t => {
  const f = storePlanningFixture(t), input = f.input();
  const path = "openspec/changes/demo/tasks.md", live = "components/api/" + path;
  const original = readFileSync(join(f.storeRoot, live), "utf8");
  const observed = new Set();
  const execute = request => {
    f.write(live, "- [x] 1.1 Transient change\n");
    try {
      assert.equal(readFileSync(join(request.cwd, path), "utf8"), original);
      assert.equal(relative(f.storeRoot, request.cwd).split(sep)[0], ".openspec-runner");
      observed.add(request.args[0]);
      return input.execute(request);
    } finally { f.write(live, original); }
  };
  const source = pinStorePlan({ ...input, execute });
  assert.equal(existsSync(join(f.storeRoot, ".openspec-runner")), false);
  planning.validateStorePlanReadiness({ source, storeRoot: f.storeRoot, execute });
  assert.deepEqual([...observed].sort(), ["doctor", "instructions", "status", "validate"]);
  assert.equal(existsSync(join(f.storeRoot, ".openspec-runner")), false);
  assert.throws(() => pinStorePlan({ ...input, execute: () => "{}" }), /capability/i);
  assert.equal(existsSync(join(f.storeRoot, ".openspec-runner")), false);
  const blocked = request => request.args[0] === "instructions" ? '{"state":"blocked"}' : input.execute(request);
  assert.throws(() => planning.validateStorePlanReadiness({ source, storeRoot: f.storeRoot, execute: blocked }), /not ready/i);
  assert.equal(existsSync(join(f.storeRoot, ".openspec-runner")), false);
  f.write(".openspec-runner/keep", "existing state");
  pinStorePlan(input);
  assert.throws(() => planning.validateStorePlanReadiness({ source, storeRoot: f.storeRoot, execute: blocked }), /not ready/i);
  assert.deepEqual(readdirSync(join(f.storeRoot, ".openspec-runner")), ["keep"]);
  assert.equal(readFileSync(join(f.storeRoot, ".openspec-runner/keep"), "utf8"), "existing state");
});

test("portable plans reject case aliases and file/directory conflicts in Git and in received inventories", t => {
  const f = storePlanningFixture(t), input = f.input(), original = pinStorePlan(input);
  const prefix = "components/api/openspec/changes/demo/";
  const object = git(f.storeRoot, "hash-object", "-w", prefix + "tasks.md");
  for (const pair of [["Spec.md", "spec.md"], ["Rules", "rules/guide.md"]]) {
    const files = pair.map(name => ({ path: prefix + name, content: "guide\n" }));
    assert.throws(() => loadSourcePlan({ ...original, files: [...original.files, ...files] }), /conflict|case|collision/i);
    for (const file of files)
      git(f.storeRoot, "-c", "core.ignorecase=false", "update-index", "--add", "--cacheinfo", "100644", object, file.path);
    git(f.storeRoot, "commit", "-m", "Add conflicting files");
    assert.throws(() => pinStorePlan({ ...input, revision: git(f.storeRoot, "rev-parse", "HEAD") }), /conflict|case|collision/i);
    for (const file of files)
      git(f.storeRoot, "-c", "core.ignorecase=false", "update-index", "--force-remove", "--", file.path);
  }
});

test("Store-only readiness rejects a local source before reading its supplied root", () => {
  const source = { kind: "local", root: "does-not-exist", change: "demo" };
  assert.throws(() => planning.validateStorePlanReadiness({ storeRoot: "absent", source,
    execute: () => assert.fail("unexpected OpenSpec invocation") }), /Store planning source/i);
});

test("a committed component can be pinned after its live directory has moved", t => {
  const f = storePlanningFixture(t);
  renameSync(join(f.storeRoot, "components/api"), join(f.storeRoot, "components/renamed"));
  const source = pinStorePlan(f.input());
  assert.equal(loadSourcePlan(source).config.defaultModel, "api");
  assert.equal(existsSync(join(f.storeRoot, "components/api")), false);
});

test("pinning retries when a finishing preview removes the runtime before scratch acquisition", t => {
  const f = storePlanningFixture(t), runtime = join(f.storeRoot, ".openspec-runner");
  fs.mkdirSync(runtime);
  const originalMkdtemp = fs.mkdtempSync;
  let peerFinished = false;
  const hook = t.mock.method(fs, "mkdtempSync", (prefix, ...args) => {
    if (!peerFinished && prefix === join(runtime, "validate-")) {
      fs.rmdirSync(runtime);
      peerFinished = true;
    }
    return originalMkdtemp(prefix, ...args);
  });
  syncBuiltinESMExports();
  try {
    const source = pinStorePlan(f.input());
    assert.equal(loadSourcePlan(source).config.defaultModel, "api");
    assert.equal(peerFinished, true);
    assert.equal(existsSync(runtime), false);
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

 test("policy pins use committed bytes and retain presence and absence independently of live files", t => {
  const f = storePlanningFixture(t), relativePolicy = "components/api/openspec/model-policy.yaml";
  const pin = () => pinStorePlan({ ...f.input(), revision: git(f.storeRoot, "rev-parse", "HEAD") });
  const absent = pin();
  assert.equal(loadSourcePlan(absent).modelPolicy, null);
  f.write(relativePolicy, "version: 1\nharnesses: {}\n");
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Add policy");
  const present = pin(), snapshot = loadSourcePlan(present).modelPolicy;
  assert.ok(snapshot.digest);
  assert.notEqual(present.fingerprint, absent.fingerprint);
  assert.ok(present.files.some(file => file.path === relativePolicy));
  f.write(relativePolicy, "invalid: policy\n");
  assert.deepEqual(loadSourcePlan(present).modelPolicy, snapshot);
  assert.equal(loadSourcePlan(absent).modelPolicy, null);
  assert.deepEqual(pin().files, present.files);
  assert.throws(() => loadPlan(join(f.storeRoot, "components/api"), "demo"), /policy|Unknown|version/);
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Invalid policy");
  assert.throws(pin, /policy|Unknown|version/);
  fs.rmSync(join(f.storeRoot, relativePolicy));
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Remove policy");
  assert.equal(loadSourcePlan(pin()).modelPolicy, null);
  assert.equal(pin().fingerprint, absent.fingerprint);
 });

 test("saved policy selection observes addition and removal and Store snapshots bind exact policy", async t => {
  const { readStorePlanRevision } = planning;
  const { decodeRecord } = await import("../dist/coordination-state.js");
  const { createModelPolicySnapshot } = await import("../dist/model-policy.js");
  const { contextFingerprint } = await import("../dist/openspec-context.js");
  const f = storePlanningFixture(t), policyPath = "components/api/openspec/model-policy.yaml";
  const source = pinStorePlan(f.input());
  assert.ok(source.selections.includes(policyPath));
  const old = structuredClone(source); delete old.selections;
  assert.throws(() => loadSourcePlan(old), /regenerate/);
  f.write(policyPath, "version: 1\nharnesses: {}\n");
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Policy addition");
  const present = readStorePlanRevision({ storeRoot: f.storeRoot, source, revision: git(f.storeRoot, "rev-parse", "HEAD") });
  const files = [{ path: "openspec/changes/shared/tasks.md", content: "- [ ] 1.1 Deliver API\n" }];
  const contract = { version: 1, repository: "contracts", revision: present.revision, change: "shared", files, fingerprint: contextFingerprint({ files }) };
  const role = { harness: "codex", model: "api", effort: "high" };
  const assignment = { version: 2, kind: "assignment", id: "assignment", featureId: "feature", operationId: "operation", createdAt: new Date().toISOString(), approvalId: "approval", componentId: "api", owner: "user", repository: "api", change: "demo", base: "a".repeat(40), planFingerprint: present.fingerprint, planningSource: present, contract, modelPolicy: loadSourcePlan(present).modelPolicy, satisfiedTasks: [], settings: { implementation: role, review: role, repair: role, tasks: {}, maxFixRounds: 2, verifyIntegration: [] }, dependencies: [] };
  assert.deepEqual(decodeRecord({ value: assignment }).modelPolicy, assignment.modelPolicy);
  assert.throws(() => decodeRecord({ value: { ...assignment, modelPolicy: null } }), /policy differs/);
  assert.throws(() => decodeRecord({ value: { ...assignment, planningSource: source, planFingerprint: source.fingerprint, modelPolicy: createModelPolicySnapshot({ version: 1, harnesses: {} }) } }), /policy differs/);
  fs.rmSync(join(f.storeRoot, policyPath)); git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Policy removal");
  const absent = readStorePlanRevision({ storeRoot: f.storeRoot, source: present, revision: git(f.storeRoot, "rev-parse", "HEAD") });
  assert.equal(loadSourcePlan(absent).modelPolicy, null);
  assert.equal(absent.fingerprint, source.fingerprint);
 });

test("ready lifecycle errors in the exact committed component block Store readiness", t => {
  const f = storePlanningFixture(t), input = f.input(), source = pinStorePlan(input);
  let validations = 0;
  assert.throws(() => planning.validateStorePlanReadiness({ storeRoot: f.storeRoot, source, execute: request => {
    if (request.args[0] === "instructions") return JSON.stringify({ state: "ready", lifecycleError: { message: "duplicate action", issues: ["duplicate ID"], fix: "Rename it" } });
    if (request.args[0] === "validate") validations++;
    return input.execute(request);
  } }), /duplicate/i);
  assert.equal(validations, 0);
});

test("Store pin discovery rejects committed presets before invoking an old CLI", t => {
  const f = storePlanningFixture(t);
  f.write("components/api/openspec/config.yaml", "schema: spec-driven\npreset: team\n");
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Select unsupported preset");
  let reads = 0;
  assert.throws(() => pinStorePlan({ ...f.input(), revision: git(f.storeRoot,"rev-parse","HEAD"), execute: () => { reads++; return "{}"; } }), /preset.*unsupported/i);
  assert.equal(reads, 0);
});

test("passive local plan inspection remains readable with unsupported presets", t => {
  const f = storePlanningFixture(t), root = join(f.storeRoot, "components/api");
  f.write("components/api/openspec/config.yaml", "schema: spec-driven\npreset: team\n");
  assert.doesNotThrow(() => loadSourcePlan({ kind: "local", root, change: "demo" }));
});

test("Store inventory preserves committed line endings and ignores checkbox progress", async t => {
  const { inventory } = await import("../dist/plan-diff.js");
  const source = pinStorePlan(storePlanningFixture(t).input("api"));
  const plan = loadSourcePlan(source);
  const before = inventory(plan, source.files);
  source.files.find(f => f.path.endsWith("/tasks.md")).content = "- [x] 1.1 Deliver change\n";
  assert.deepEqual(inventory(plan, source.files), before);
  source.files.find(f => f.path.endsWith("/guidance.md")).content = "\ufeffRules\n";
  assert.notDeepEqual(inventory(plan, source.files), before);
});
