import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, linkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "./helpers/store-planning-fixture.mjs";
import { readModelPolicySettings, editModelPolicySettings } from "../dist/model-policy-settings.js";
import { discoverStoreSettings, editStoreSettings, readStoreSettings, editUpstreamStoreSettings } from "../dist/store-settings.js";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { planningSource } from "../dist/planning-settings-guards.js";
export function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "planning-settings-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-b", "main"); git(root, "config", "user.name", "Test"); git(root, "config", "user.email", "test@example.test");
  const selection = { kind: "local", root };
  const initialize = () => { mkdirSync(join(root, "openspec"), { recursive: true }); writeFileSync(join(root, "openspec/runner.yaml"), "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\n"); };
  return { root, selection, initialize, path: join(root, "openspec/model-policy.yaml") };
}
const patch = { changes: [{ path: ["harnesses", "codex", "access", "deny"], value: ["Exact*", "exact"] }] };
test("read does not initialize; explicit policy save creates exclusively and stale absence conflicts", t => {
  const f = fixture(t);
  assert.deepEqual(readModelPolicySettings(f.selection).errors, []);
  assert.equal(existsSync(join(f.root, "openspec")), false);
  assert.throws(() => editModelPolicySettings({ selection: f.selection, patch }), /Initialize/);
  f.initialize(); const preview = editModelPolicySettings({ selection: f.selection, patch });
  assert.equal(existsSync(f.path), false);
  editModelPolicySettings({ selection: f.selection, patch, confirm: preview.token });
  assert.deepEqual(readModelPolicySettings(f.selection).effective.harnesses.codex.access.deny, ["Exact*", "exact"]);
  assert.throws(() => editModelPolicySettings({ selection: f.selection, patch, confirm: preview.token }), /stale/);
});
test("typed nested patch retains comments CRLF and unrelated explicit absence", t => {
  const f = fixture(t); f.initialize();
  writeFileSync(f.path, "# policy\r\nversion: 1\r\nharnesses:\r\n  codex:\r\n    access:\r\n      deny: [old] # retained\r\n    profiles: []\r\n");
  const preview = editModelPolicySettings({ selection: f.selection, patch });
  editModelPolicySettings({ selection: f.selection, patch, confirm: preview.token });
  const text = readFileSync(f.path, "utf8"); assert.match(text, /# policy/); assert.match(text, /# retained/); assert.equal(text.replaceAll("\r\n", "").includes("\n"), false);
  assert.equal(readModelPolicySettings(f.selection).explicit.harnesses.codex.access.allow, undefined);
  assert.throws(() => editModelPolicySettings({ selection: f.selection, patch: { changes: [{ path: ["harnesses", "codex", "unknown"], value: [] }] } }), /Unsupported/);
});
test("dangling references fail; denied retained profiles diagnose; malformed source reads safely", t => {
  const f = fixture(t); f.initialize();
  writeFileSync(f.path, "version: 1\nharnesses:\n  codex:\n    profiles: [{id: routine, model: blocked}]\n    defaults: {planning: routine}\n");
  assert.throws(() => editModelPolicySettings({ selection: f.selection, patch: { changes: [{ path: ["harnesses", "codex", "profiles"], value: [] }] } }), /profile/i);
  const denied = { changes: [{ path: ["harnesses", "codex", "access", "deny"], value: ["blocked"] }] };
  const p = editModelPolicySettings({ selection: f.selection, patch: denied }); assert.match(p.nextSteps.join(" "), /blocked|denied/i);
  writeFileSync(f.path, "version: [\n"); assert.ok(readModelPolicySettings(f.selection).errors.length);
  assert.throws(() => editModelPolicySettings({ selection: f.selection, patch }), /YAML|flow|end|parse/i);
});
test("HEAD/source changes and hardlinks reject publication", t => {
  const f = fixture(t); f.initialize(); const preview = editModelPolicySettings({ selection: f.selection, patch });
  git(f.root, "add", "."); git(f.root, "commit", "-m", "head");
  assert.throws(() => editModelPolicySettings({ selection: f.selection, patch, confirm: preview.token }), /stale/);
  writeFileSync(f.path, "version: 1\n"); linkSync(f.path, join(f.root, "linked"));
  assert.ok(readModelPolicySettings(f.selection).errors.length);
  assert.throws(() => editModelPolicySettings({ selection: f.selection, patch }), /ordinary/);
});
test("canonical Store scopes remain independent; Store delegates the identical policy service", t => {
  const f = fixture(t); f.initialize(); mkdirSync(join(f.root, ".openspec-store")); writeFileSync(join(f.root, ".openspec-store/store.yaml"), "id: team\n");
  mkdirSync(join(f.root, "components/api/openspec"), { recursive: true }); writeFileSync(join(f.root, "components/api/openspec/runner.yaml"), readFileSync(join(f.root, "openspec/runner.yaml")));
  assert.throws(() => editModelPolicySettings({ selection: f.selection, patch }), /explicit Store/);
  const target = discoverStoreSettings({ storeRoot: f.root, componentId: "api" }).find(target => target.kind === "model-policy");
  const p = editStoreSettings(target, patch); editStoreSettings(target, patch, p.token);
  assert.deepEqual(readStoreSettings(target).effective.harnesses.codex.access.deny, ["Exact*", "exact"]);
  assert.equal(readModelPolicySettings({ kind: "store", storeRoot: f.root }).effective, null);
  assert.equal(existsSync(f.path), false);
  const shared = { kind: "store", storeRoot: f.root }, preview = editModelPolicySettings({ selection: shared, patch });
  writeFileSync(join(f.root, ".openspec-store/store.yaml"), "id: changed\n");
  assert.throws(() => editModelPolicySettings({ selection: shared, patch, confirm: preview.token }), /stale/);
});
test("semantic repair and row edits never rewrite references or other collections", t => {
  const f = fixture(t); f.initialize();
  writeFileSync(f.path, "version: 1\nharnesses:\n  codex:\n    access: {mode: invalid}\n    models: [{selector: Exact, label: old}]\n    profiles: [{id: routine, model: Exact}]\n    defaults: {implementation: routine}\n");
  assert.ok(readModelPolicySettings(f.selection).errors.length);
  const repair = { changes: [{ path: ["harnesses", "codex", "access", "mode"], value: "open" }, { path: ["harnesses", "codex", "models", "Exact", "label"], value: "New label" }] };
  const p = editModelPolicySettings({ selection: f.selection, patch: repair }); editModelPolicySettings({ selection: f.selection, patch: repair, confirm: p.token });
  assert.deepEqual(readModelPolicySettings(f.selection).explicit.harnesses.codex.profiles, [{ id: "routine", model: "Exact" }]);
  assert.throws(() => editModelPolicySettings({ selection: f.selection, patch: { changes: [{ path: ["harnesses", "codex", "profiles", "routine", "id"], value: "renamed" }] } }), /reference/);
});
test("pending operation and late imported ready binding block publication", t => {
  const f = fixture(t); f.initialize(); const p = editModelPolicySettings({ selection: f.selection, patch });
  const runtime = join(f.root, ".git/openspec-runner"); mkdirSync(join(runtime, "archive"), { recursive: true });
  writeFileSync(join(runtime, "archive/pending.json"), JSON.stringify({ input: {}, expectedHead: "none", completed: false }));
  assert.throws(() => editModelPolicySettings({ selection: f.selection, patch, confirm: p.token }), /stale/);
  const blocked = editModelPolicySettings({ selection: f.selection, patch });
  assert.throws(() => editModelPolicySettings({ selection: f.selection, patch, confirm: blocked.token }), /blocked/);
  mkdirSync(join(f.root, ".openspec-runner/owner/runtime/components"), { recursive: true });
  writeFileSync(join(f.root, ".openspec-runner/owner/runtime/components/demo.json"), JSON.stringify({ version: 1, phase: "ready", assignmentId: "imported", featureId: "feature", change: "demo" }));
  assert.throws(() => editModelPolicySettings({ selection: f.selection, patch }), /Imported\/delegated.*canonical/);
  assert.equal(readModelPolicySettings(f.selection).target.editable, false);
});
test("valid current Store ownership authority blocks local policy mutation", t => {
  const f = fixture(t); f.initialize(); git(f.root, "add", "."); git(f.root, "commit", "-m", "Local project");
  const p = editModelPolicySettings({ selection: f.selection, patch });
  // Current ownership contract: a SHA256 owner suffix points to existing code HEAD.
  git(f.root, "update-ref", `refs/openspec-runner/store-owners/${"a".repeat(64)}`, "HEAD");
  assert.throws(() => editModelPolicySettings({ selection: f.selection, patch, confirm: p.token }), /Imported\/delegated.*canonical/);
  assert.equal(readModelPolicySettings(f.selection).target.editable, false);
  assert.equal(existsSync(f.path), false);
});
test("manifest-only canonical Store cannot bypass authority through local scope", t => {
  const f = fixture(t); f.initialize();
  mkdirSync(join(f.root, "runner/features/product"), { recursive: true });
  const role = { harness: "codex", model: "test-model", effort: "low" };
  writeFileSync(join(f.root, "runner/features/product/manifest.yaml"), JSON.stringify({ version: 2, featureId: "product", storeId: "team", sharedChange: "shared", coordinationBranch: "main", components: { api: { repository: "api", change: "demo", deliveryBranch: "main", dependencies: [], planning: { repository: "contracts", openspecRoot: "components/api/openspec" }, settings: { implementation: role, tasks: {}, review: role, repair: role, maxFixRounds: 2, setup: [], verifyIntegration: [] } } }, taskMapping: { "1.1": [{ type: "merged", componentId: "api" }] }, verification: [], completion: { requireAllMerged: true } }));
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Canonical manifest without metadata");
  assert.throws(() => editModelPolicySettings({ selection: f.selection, patch }), /explicit Store/);
  assert.equal(existsSync(f.path), false);
});
test("new service reader bounds concurrent growth before allocating or parsing content", t => {
  const f = fixture(t); f.initialize(); writeFileSync(f.path, "version: 1\n");
  const identity = fs.statSync(f.path), stat = fs.fstatSync, read = fs.readSync;
  let grew = false, consumed = 0;
  fs.fstatSync = function(fd, ...args) {
    const value = stat.call(this, fd, ...args);
    if (!grew && value.ino === identity.ino && value.dev === identity.dev) { grew = true; fs.appendFileSync(f.path, Buffer.alloc(4 * 1024 * 1024, 32)); }
    return value;
  };
  fs.readSync = function(...args) { const count = read.apply(this, args); consumed += count; return count; };
  syncBuiltinESMExports();
  try { assert.throws(() => planningSource(f.path), /exceed.*1 MiB/); assert.ok(grew); assert.ok(consumed <= 1024 * 1024 + 1, `read ${consumed} bytes`); }
  finally { fs.fstatSync = stat; fs.readSync = read; syncBuiltinESMExports(); }
});
test("ordinary public Store runner editor intrinsically binds pointer content and rejects protected paths", t => {
  const f = fixture(t); f.initialize();
  mkdirSync(join(f.root, "openspec/planning-rules")); const path = join(f.root, "openspec/planning-rules/codex.md"); writeFileSync(path, "Reviewed");
  const target = discoverStoreSettings({ storeRoot: f.root }).find(item => item.kind === "runner");
  const pointer = { changes: [{ path: ["agents", "codex", "planningRules"], value: "openspec/planning-rules/codex.md" }] };
  const p = editStoreSettings(target, pointer); writeFileSync(path, "Unreviewed");
  assert.throws(() => editStoreSettings(target, pointer, p.token), /stale/);
  const p2 = editStoreSettings(target, pointer); fs.unlinkSync(path);
  assert.throws(() => editStoreSettings(target, pointer, p2.token), /missing|separately|stale/);
  for (const value of ["openspec/model-policy.yaml", "openspec/MODEL-POLICY.YAML", "openspec/model-policy.yaml.", "openspec /model-policy.yaml", "harnesses/codex/planning-rules.md"]) assert.throws(() => editStoreSettings(target, { changes: [{ path: ["agents", "codex", "planningRules"], value }] }), /protected|alias/);
  assert.equal(readFileSync(target.path, "utf8").includes("planningRules"), false);
});
test("policy manually configured as Store guidance cannot be edited through upstream content route", async t => {
  const f = fixture(t); f.initialize(); writeFileSync(f.path, "version: 1\nharnesses: {}\n");
  const runner = join(f.root, "openspec/runner.yaml"), before = readFileSync(runner, "utf8");
  for (const path of ["openspec/model-policy.yaml", "openspec/MODEL-POLICY.YAML", "openspec/model-policy.yaml."]) {
    writeFileSync(runner, `${before}    planningRules: ${path}\n`);
    const target = discoverStoreSettings({ storeRoot: f.root }).find(item => item.kind === "planning-rules");
    assert.ok(target); assert.equal(target.editable, false);
    await assert.rejects(editUpstreamStoreSettings(target, { changes: [{ path: ["content"], value: "arbitrary markdown" }] }), /protected|alias/);
  }
  assert.equal(readFileSync(f.path, "utf8"), "version: 1\nharnesses: {}\n");
});
test("actual Store policy service bounds runner reads when source grows after descriptor stat", t => {
  const f = fixture(t); f.initialize(); const path = join(f.root, "openspec/runner.yaml"), identity = fs.statSync(path);
  const stat = fs.fstatSync, read = fs.readSync, readFile = fs.readFileSync; let grew = false, consumed = 0, unbounded = 0;
  fs.fstatSync = function(fd, ...args) { const value = stat.call(this, fd, ...args); if (!grew && value.ino === identity.ino && value.dev === identity.dev) { grew = true; fs.appendFileSync(path, Buffer.alloc(4 * 1024 * 1024, 32)); } return value; };
  fs.readSync = function(...args) { const count = read.apply(this, args); consumed += count; return count; };
  fs.readFileSync = function(file, ...args) { const value = readFile.call(this, file, ...args); if (file === path) unbounded += Buffer.byteLength(value); return value; };
  syncBuiltinESMExports();
  try { assert.throws(() => editModelPolicySettings({ selection: { kind: "store", storeRoot: f.root }, patch }), /1 MiB/); assert.ok(grew); assert.ok(consumed <= 1024 * 1024 + 1); assert.equal(unbounded, 0); }
  finally { fs.fstatSync = stat; fs.readSync = read; fs.readFileSync = readFile; syncBuiltinESMExports(); }
});
test("actual Store policy service bounds metadata input growth through discovery", t => {
  const f = fixture(t); f.initialize(); mkdirSync(join(f.root, ".openspec-store"));
  const path = join(f.root, ".openspec-store/store.yaml"); writeFileSync(path, "version: 1\nid: team\n");
  const identity = fs.statSync(path), stat = fs.fstatSync, read = fs.readSync, readFile = fs.readFileSync; let grew = false, consumed = 0, unbounded = 0;
  fs.fstatSync = function(fd, ...args) { const value = stat.call(this, fd, ...args); if (!grew && value.ino === identity.ino && value.dev === identity.dev) { grew = true; fs.appendFileSync(path, Buffer.alloc(4 * 1024 * 1024, 32)); } return value; };
  fs.readSync = function(...args) { const value = stat.call(this, args[0]), count = read.apply(this, args); if (value.ino === identity.ino && value.dev === identity.dev) consumed += count; return count; };
  fs.readFileSync = function(file, ...args) { const value = readFile.call(this, file, ...args); if (file === path) unbounded += Buffer.byteLength(value); return value; };
  syncBuiltinESMExports();
  try { assert.throws(() => editModelPolicySettings({ selection: { kind: "store", storeRoot: f.root }, patch }), /1 MiB/); assert.ok(grew); assert.ok(consumed <= 1024 * 1024 + 1); assert.equal(unbounded, 0); }
  finally { fs.fstatSync = stat; fs.readSync = read; fs.readFileSync = readFile; syncBuiltinESMExports(); }
});
test("Store pointer cannot alias policy through a redirected directory or linked file", t => {
  const f = fixture(t); f.initialize(); writeFileSync(f.path, "version: 1\n");
  fs.symlinkSync(join(f.root, "openspec"), join(f.root, "alias"), process.platform === "win32" ? "junction" : "dir");
  const target = discoverStoreSettings({ storeRoot: f.root }).find(item => item.kind === "runner");
  assert.throws(() => editStoreSettings(target, { changes: [{ path: ["agents", "codex", "planningRules"], value: "alias/model-policy.yaml" }] }), /unredirected|symlink|alias/);
  fs.linkSync(f.path, join(f.root, "guidance.md"));
  assert.throws(() => editStoreSettings(target, { changes: [{ path: ["agents", "codex", "planningRules"], value: "guidance.md" }] }), /ordinary/);
  assert.equal(readFileSync(f.path, "utf8"), "version: 1\n");
});
