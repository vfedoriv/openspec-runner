import { test } from "node:test";
import assert from "node:assert/strict";
const api = await import("../dist/openspec-settings.js").catch(() => ({}));
const patch = (path, value) => ({ changes: [{ path, value }] });
const caps = { version: "2.1.1", schemas: ["spec-driven"], reasons: [] };
const apply = (path, value, source = "schema: spec-driven\nunknown: retained\n") => api.openSpecSettingsPatch(Buffer.from(source), patch(path, value), caps, "team");
test("OpenSpec typed schema/context/rules/guidance/preferences preserve unknown keys", () => {
  assert.equal(typeof api.openSpecSettingsPatch, "function");
  assert.match(apply(["context"], "é".repeat(25600)).next, /unknown: retained/);
  assert.throws(() => apply(["context"], "é".repeat(25600) + "a"), /51,200|51200/);
  assert.throws(() => apply(["schema"], "missing"), /schema/i);
  for (const path of [["rules", "proposal"], ["operations", "apply", "guidance"], ["operations", "archive", "guidance"]]) {
    assert.deepEqual(apply(path, ["", "line\nnext"]).effective[path[0]][path[1]][path[2]] ?? apply(path, ["", "line\nnext"]).effective.rules.proposal, ["", "line\nnext"]);
    assert.throws(() => apply(path, "bad"), /list|array/);
  }
  assert.equal(apply(["skillsScope"], "project").effective.skillsScope, "project");
  assert.equal(apply(["githubCopilot", "cloudAgent"], false).effective.githubCopilot.cloudAgent, false);
  assert.throws(() => apply(["unknown"], "new"), /Unsupported/);
  assert.throws(() => apply(["store"], "other"), /Unsupported/);
});
test("OpenSpec references reject duplicates/self/unsafe IDs and preserve ID/map forms", () => {
  assert.deepEqual(apply(["references"], ["other", { id: "third", remote: "https://example.test" }]).effective.references, ["other", { id: "third", remote: "https://example.test" }]);
  for (const refs of [["team"], ["other", { id: "other" }], ["../bad"], [{ id: "other", extra: true }]]) assert.throws(() => apply(["references"], refs), /reference|Store|Unsupported/i);
});
test("OpenSpec existing malformed YAML/aliases never replaced and creation requires schema", () => {
  assert.throws(() => apply(["context"], "x", "schema: ["));
  assert.throws(() => apply(["context"], "x", "schema: &s spec-driven\nother: *s\n"), /aliases/);
  assert.throws(() => apply(["context"], "x", ""), /schema/);
  assert.equal(apply(["schema"], "spec-driven", "").effective.schema, "spec-driven");
});

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync, linkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { git } from "./helpers/store-planning-fixture.mjs";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import * as settings from "../dist/store-settings.js";
function fixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), "upstream-settings-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-b", "main"); git(root, "config", "user.name", "Test"); git(root, "config", "user.email", "test@example.test");
  const write = (path, value) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), value); };
  write(".openspec-store/store.yaml", "id: team\n"); write("openspec/runner.yaml", "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\n    planningRules: rules/custom.md\n");
  write("openspec/config.yaml", "schema: spec-driven\n"); write("rules/custom.md", "original\n");
  const original = childProcess.execFileSync, calls = [];
  childProcess.execFileSync = (command, args, execOptions) => {
    if (String(command).toLowerCase().includes("openspec") || args?.some(arg => String(arg).includes("openspec") && String(arg).includes(".js"))) {
      calls.push(args);
      assert.equal(existsSync(join(root, ".git/openspec-runner/store-settings-mutation/lock.json")), false, "OpenSpec probes must run outside mutation guard");
      if (options.missing) throw new Error("OpenSpec executable missing");
      if (args.includes("--version")) return `${options.version ?? "2.1.1"}\n`;
      if (args.includes("--help")) return "--json";
      if (args.includes("validate")) {
        assert.notEqual(execOptions.cwd, root);
        assert.ok(existsSync(join(execOptions.cwd, "openspec/config.yaml")));
        return JSON.stringify({ items: [{ type: "config", id: "lifecycle", valid: true, issues: [] }] });
      }
      if (args.includes("schemas")) return JSON.stringify(options.catalog ?? { schemas: [{ name: "spec-driven" }], root: { path: typeof options.redirect === "function" ? options.redirect(root) : options.redirect ?? root } });
      if (args.includes("context")) return JSON.stringify({ root: { path: root }, members: [] });
      throw new Error("Unexpected OpenSpec call");
    }
    return original(command, args, execOptions);
  }; syncBuiltinESMExports();
  t.after(() => { childProcess.execFileSync = original; syncBuiltinESMExports(); });
  const target = kind => settings.discoverStoreSettings({ storeRoot: root }).find(item => item.kind === kind);
  return { root, write, calls, target };
}
test("OpenSpec service exposes async read/edit with fresh token and yml ambiguity", async t => {
  const f = fixture(t);
  assert.equal(typeof settings.editUpstreamStoreSettings, "function");
  const target = f.target("openspec"), p = patch(["context"], "new");
  assert.equal((await settings.readUpstreamStoreSettings(target)).errors.length, 0);
  const preview = await settings.editUpstreamStoreSettings(target, p);
  f.write("openspec/config.yml", "schema: spec-driven\n");
  await assert.rejects(settings.editUpstreamStoreSettings(target, p, preview.token), /ambigu|read.only|stale/i);
  assert.equal(readFileSync(target.path, "utf8"), "schema: spec-driven\n");
});
test("configured supplement content is lossless and pointer/source changes invalidate preview", async t => {
  const f = fixture(t), target = f.target("planning-rules");
  assert.equal(target.editable, true);
  const p = patch(["content"], "é\n\u001b[31mliteral\n");
  const preview = await settings.editUpstreamStoreSettings(target, p);
  const saved = await settings.editUpstreamStoreSettings(target, p, preview.token);
  assert.equal(saved.applied, true); assert.equal(readFileSync(target.path, "utf8"), p.changes[0].value);
  const again = await settings.editUpstreamStoreSettings(target, patch(["content"], "later"));
  f.write("rules/custom.md", "external");
  await assert.rejects(settings.editUpstreamStoreSettings(target, patch(["content"], "later"), again.token), /stale/);
  await assert.rejects(settings.editUpstreamStoreSettings(target, patch(["schema"], "bad")), /content/);
});

test("missing or older OpenSpec disables upstream controls while runner remains usable", async t => {
  const f = fixture(t, { missing: true });
  const read = await settings.readUpstreamStoreSettings(f.target("openspec"));
  assert.equal(read.target.editable, false); assert.match(read.errors.join(" "), /missing/);
  assert.equal(settings.readStoreSettings(f.target("runner")).errors.length, 0);
  assert.equal(settings.editStoreSettings(f.target("runner"), patch(["maxParallel"], 2)).changes.length, 1);
});
test("upstream root redirection blocks writes and never passes checkout as Store ID", async t => {
  const f = fixture(t, { redirect: dirname(process.cwd()) });
  await assert.rejects(settings.editUpstreamStoreSettings(f.target("openspec"), patch(["context"], "x")), /outside.*selected|fallback/);
  assert.ok(f.calls.every(args => !args.includes("--store") && !args.includes("fetch") && !args.includes("clone")));
});
test("new config creation requires schema, binds absence and publishes only one file", async t => {
  const f = fixture(t); rmSync(join(f.root, "openspec/config.yaml"));
  const target = f.target("openspec");
  assert.deepEqual((await settings.readUpstreamStoreSettings(target)).explicit, {});
  await assert.rejects(settings.editUpstreamStoreSettings(target, patch(["context"], "x")), /schema/);
  const p = patch(["schema"], "spec-driven"), preview = await settings.editUpstreamStoreSettings(target, p);
  f.write("openspec/config.yaml", "schema: spec-driven\ncontext: concurrent\n");
  await assert.rejects(settings.editUpstreamStoreSettings(target, p, preview.token), /stale/);
  assert.match(readFileSync(target.path, "utf8"), /concurrent/);
  rmSync(target.path);
  const fresh = await settings.editUpstreamStoreSettings(target, p);
  assert.equal((await settings.editUpstreamStoreSettings(target, p, fresh.token)).applied, true);
});
test("yml is inspect-only and invalid YAML remains untouched", async t => {
  const f = fixture(t); rmSync(join(f.root, "openspec/config.yaml")); f.write("openspec/config.yml", "schema: spec-driven\n");
  assert.equal(f.target("openspec").editable, false); assert.match(f.target("openspec").reason, /normalize/);
  rmSync(join(f.root, "openspec/config.yml")); f.write("openspec/config.yaml", "schema: [");
  await assert.rejects(settings.editUpstreamStoreSettings(f.target("openspec"), patch(["schema"], "spec-driven")));
  assert.equal(readFileSync(join(f.root, "openspec/config.yaml"), "utf8"), "schema: [");
});
test("supplement selection rejects protected aliases and diagnoses missing configured sources", async t => {
  const f = fixture(t), original = readFileSync(join(f.root, "openspec/runner.yaml"), "utf8");
  f.write("openspec/runner.yaml", original.replace("rules/custom.md", "openspec/config.yaml"));
  assert.equal(f.target("planning-rules").editable, false);
  f.write("openspec/runner.yaml", original); rmSync(join(f.root, "rules/custom.md"));
  assert.equal(f.target("planning-rules").editable, false); assert.match(f.target("planning-rules").reason, /missing/);
});
test("supplement pointer bytes invalidate previously exact token", async t => {
  const f = fixture(t), target = f.target("planning-rules"), p = patch(["content"], "new"), preview = await settings.editUpstreamStoreSettings(target, p);
  const path = join(f.root, "openspec/runner.yaml"); f.write("openspec/runner.yaml", readFileSync(path, "utf8") + "# concurrent pointer-source edit\n");
  await assert.rejects(settings.editUpstreamStoreSettings(target, p, preview.token), /stale/);
  assert.equal(readFileSync(target.path, "utf8"), "original\n");
});
test("OpenSpec previews show exact before/after values including removals", () => {
  const changed = apply(["context"], "new", "schema: spec-driven\ncontext: old\n");
  assert.match(changed.diff, /- context: "old"\n\+ context: "new"/);
  const removed = api.openSpecSettingsPatch(Buffer.from("schema: spec-driven\ncontext: old\n"), { changes: [{ path: ["context"], remove: true }] }, caps);
  assert.match(removed.diff, /- context: "old"\n\+ context: unset/);
});
test("custom schema artifact IDs are object keys rather than Store path IDs", () => {
  assert.deepEqual(apply(["rules", "custom.review"], ["review"]).effective.rules["custom.review"], ["review"]);
});
test("supplement hardlink aliases cannot edit configuration through an innocent path", t => {
  const f = fixture(t); rmSync(join(f.root, "rules/custom.md")); linkSync(join(f.root, "openspec/config.yaml"), join(f.root, "rules/custom.md"));
  assert.equal(f.target("planning-rules").editable, false);
});
import { loadPlan } from "../dist/plan.js";
import { planningRules } from "../dist/harnesses/registry.js";
test("saved config and configured supplement alter existing plan fingerprint without changing bundled rules", async t => {
  const f = fixture(t);
  f.write("openspec/changes/demo/tasks.md", "- [ ] 1.1 Deliver\n"); f.write("openspec/changes/demo/execution.yaml", 'version: 2\ntasks:\n  "1.1": {}\n');
  const original = loadPlan(f.root, "demo").fingerprint;
  const bundled = planningRules("codex").documents;
  for (const [kind, p] of [["openspec", patch(["context"], "new context")], ["planning-rules", patch(["content"], "new rules")]]) {
    const before = loadPlan(f.root, "demo").fingerprint, target = f.target(kind), preview = await settings.editUpstreamStoreSettings(target, p);
    await settings.editUpstreamStoreSettings(target, p, preview.token);
    assert.notEqual(loadPlan(f.root, "demo").fingerprint, before);
  }
  assert.notEqual(loadPlan(f.root, "demo").fingerprint, original); assert.deepEqual(planningRules("codex").documents, bundled);
});
test("old OpenSpec version reports unsupported capabilities without catalog reads", async t => {
  const f = fixture(t, { version: "1.9.0" });
  const result = await api.readOpenSpecSettingsCapabilities(f.root);
  assert.match(result.reasons.join(" "), /2.1/); assert.equal(f.calls.some(args => args.includes("schemas") && args.includes("--json")), false);
});
import { main } from "../dist/cli.js";
test("public CLI reads previews and applies both upstream kinds with explicit agent selector", async t => {
  const f = fixture(t), original = console.log; let output;
  console.log = value => { output = JSON.parse(value); }; t.after(() => { console.log = original; });
  for (const [kind, edit] of [["openspec", patch(["context"], "CLI")], ["planning-rules", patch(["content"], "CLI rules")]]) {
    const args = ["store-settings", "--store", f.root, "--kind", kind, ...(kind === "planning-rules" ? ["--agent", "codex"] : []), "--json"];
    await main(args); assert.equal(output.target.kind, kind);
    f.write("patch.json", JSON.stringify(edit));
    await main([...args, "--file", join(f.root, "patch.json"), "--dry-run"]); const token = output.token; assert.ok(token);
    await main([...args, "--file", join(f.root, "patch.json"), "--confirm", token]); assert.equal(output.applied, true);
  }
});
test("supplement read retains BOM and CRLF exactly", async t => {
 const f = fixture(t); f.write("rules/custom.md", "\ufeffrules\r\n");
 assert.equal((await settings.readUpstreamStoreSettings(f.target("planning-rules"))).explicit, "\ufeffrules\r\n");
});

test("public schema array catalog validates context root and malformed catalogs disable editing", async t => {
  const f = fixture(t, { catalog: [{ name: "spec-driven", artifacts: ["custom.review"] }] });
  const capabilities = await api.readOpenSpecSettingsCapabilities(f.root);
  assert.deepEqual(capabilities.schemas, ["spec-driven"]); assert.deepEqual(capabilities.reasons, []);
  assert.ok(f.calls.some(args => args.includes("context")));
});
test("malformed schema catalog has an actionable reason", async t => {
 const f = fixture(t, { catalog: { schemas: [{ unknown: "bad" }] } });
 assert.match((await api.readOpenSpecSettingsCapabilities(f.root)).reasons.join(" "), /invalid schema catalog/);
});
test("case-distinct POSIX planning roots are rejected", { skip: process.platform === "win32" }, async t => {
 const f = fixture(t, { redirect: root => root.toUpperCase() });
 assert.match((await api.readOpenSpecSettingsCapabilities(f.root)).reasons.join(" "), /outside/);
});

test("dotted field names cannot bypass exact recognized path allowlist", () => {
 assert.throws(() => apply(["githubCopilot.cloudAgent"], true), /Unsupported/);
});
import fs from "node:fs";
test("exclusive creation never overwrites a file appearing at publication", async t => {
 const f = fixture(t); rmSync(join(f.root, "openspec/config.yaml")); const target = f.target("openspec"), p = patch(["schema"], "spec-driven");
 const preview = await settings.editUpstreamStoreSettings(target, p), original = fs.linkSync;
 fs.linkSync = (source, destination) => { if (destination === target.path) writeFileSync(destination, "concurrent publication\n", { flag: "wx" }); return original(source, destination); }; syncBuiltinESMExports();
 t.after(() => { fs.linkSync = original; syncBuiltinESMExports(); });
 await assert.rejects(settings.editUpstreamStoreSettings(target, p, preview.token), /EEXIST|exist/i);
 assert.equal(readFileSync(target.path, "utf8"), "concurrent publication\n");
});

test("settings refuse unsupported declarations while preserving their source", () => {
  for (const declaration of ["preset: team", "lifecycle: {}", "store: {id: team}", "operations: {apply: {before: [review]}}"] ) {
    const source = Buffer.from(`schema: spec-driven\n${declaration}\n`);
    const before = Buffer.from(source);
    assert.throws(() => api.openSpecSettingsPatch(source, patch(["context"], "new"), caps), /unsupported/i);
    assert.deepEqual(source, before);
  }
});

test("inherited schema edits require verified preset evidence and preserve comments without injecting schema", () => {
  const source = Buffer.from("# inherited\npresets:\n  - path: ../collection\n    use: [backend]\nunknown: retained\n");
  assert.throws(() => api.openSpecSettingsPatch(source, patch(["context"], "new"), caps), /verified|schema|unsupported/i);
  const changed = api.openSpecSettingsPatch(source, patch(["context"], "new"), { ...caps, verifiedPresetSchema: "spec-driven" });
  assert.equal(changed.effective.schema, undefined);
  assert.match(changed.next, /# inherited/); assert.match(changed.next, /unknown: retained/);
});

const triggers = [
  { on: "custom.review.completed", action: "review", mode: "suggest" },
  { on: "change.apply.before", action: "review", mode: "auto" },
];
const actions = { review: { instructions: "Review the scope" } };
test("editing one trigger preserves preset provenance and stale edits fail", async t => {
  const sha = "a".repeat(40);
  const original = { schema: "spec-driven", presets: [{ repo: "https://example.test/team.git", sha, use: ["team"] }], lifecycle: { actions } };
  const edit = patch(["lifecycle", "triggers"], triggers);
  const result = api.openSpecSettingsPatch(Buffer.from(JSON.stringify(original)), edit, { ...caps, version: "2.4.0" });
  assert.equal(result.effective.presets[0].sha, sha);
  assert.deepEqual(result.effective.lifecycle.triggers, triggers);
  const f = fixture(t, { version: "2.4.0" });
  const config = "# preserve\r\nschema: spec-driven\r\npresets: [{path: ../collection, use: [team]}]\r\nlifecycle:\r\n  actions:\r\n    review: {instructions: Review}\r\n";
  f.write("openspec/config.yaml", config);
  f.write("collection/presets/team.yaml", "schema: spec-driven\n");
  const target = f.target("openspec");
  const preview = await settings.editUpstreamStoreSettings(target, edit);
  f.write("collection/presets/team.yaml", "schema: spec-driven\ncontext: changed\n");
  await assert.rejects(settings.editUpstreamStoreSettings(target, edit, preview.token), /stale/i);
  assert.equal(readFileSync(target.path, "utf8"), config);
  const fresh = await settings.editUpstreamStoreSettings(target, edit);
  await settings.editUpstreamStoreSettings(target, edit, fresh.token);
  assert.match(readFileSync(target.path, "utf8"), /^# preserve\r\n/);
  f.write("collection/presets/team.yaml", "schema: spec-driven\nlifecycle: {actions: {review: {instructions: inherited}}}\n");
  await assert.rejects(settings.editUpstreamStoreSettings(target, edit), /collision/i);
});
test("lifecycle patches are closed and preset handoffs never write files", () => {
  const source = Buffer.from("schema: spec-driven\n");
  const edit = (action, list) => api.openSpecSettingsPatch(source, { changes: [
    { path: ["lifecycle", "actions", "review"], value: action },
    { path: ["lifecycle", "triggers"], value: list },
  ] }, { ...caps, version: "2.3.0" });
  assert.deepEqual(edit(actions.review, triggers).effective.lifecycle.triggers, triggers);
  for (const bad of [{ instructions: "" }, { ...actions.review, command: "bad" }, { ...actions.review, title: 1 }])
    assert.throws(() => edit(bad, triggers));
  for (const bad of [{ on: "bad" }, { mode: "run" }, { action: "missing" }, { policy: true }])
    assert.throws(() => edit(actions.review, [{ ...triggers[0], ...bad }]));
  assert.throws(() => edit(actions.review, [triggers[0], triggers[0]]));
  for (const [kind, args] of [["extract", ["team", "./collection"]], ["update", []], ["add", ["team", "./collection"]]])
    assert.deepEqual(api.presetHandoff(kind, args), ["openspec", "preset", kind, ...args]);
  assert.throws(() => api.presetHandoff("extract", ["team", "--dry-run"]));
});

test("interrupted lifecycle publication retains original bytes and releases the guard", async t => {
  const f = fixture(t, { version: "2.4.0" });
  const target = f.target("openspec"), edit = patch(["lifecycle", "actions", "review"], actions.review);
  const preview = await settings.editUpstreamStoreSettings(target, edit);
  const original = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (to === target.path) throw Error("Interrupted publication");
    return original(from, to);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(settings.editUpstreamStoreSettings(target, edit, preview.token), /Interrupted/);
  } finally { fs.renameSync = original; syncBuiltinESMExports(); }
  assert.equal(readFileSync(target.path, "utf8"), "schema: spec-driven\n");
  assert.equal((await settings.editUpstreamStoreSettings(target, edit, preview.token)).applied, true);
});
