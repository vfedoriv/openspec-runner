import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { git } from "./helpers/store-planning-fixture.mjs";
import { readMachineMap } from "../dist/repository-map.js";
import { discoverStoreSettings, readStoreSettings, editStoreSettings } from "../dist/store-settings.js";
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "connection-settings-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, "store"), repo = join(home, "checkout with spaces");
  for (const path of [root, repo]) { mkdirSync(path); git(path, "init", "-b", "main"); }
  git(repo, "config", "openspec-runner.repository", "api");
  mkdirSync(join(root, ".openspec-store"));
  writeFileSync(join(root, ".openspec-store/store.yaml"), "# canonical\r\nversion: 1\r\nid: team\r\nremote: old # keep\r\nopaque: yes\r\n");
  const map = join(home, "machine map.json");
  const target = kind => discoverStoreSettings({ storeRoot: root, mapPath: map }).find(item => item.kind === kind);
  return { home, root, repo, map, target };
}
test("machine maps reject duplicate identity keys before conversion", t => {
  const f = fixture(t); writeFileSync(f.map, '{"api":"./checkout with spaces","api":"./checkout with spaces"}');
  assert.throws(() => readMachineMap(f.map), /duplicate|unique/i);
});
test("metadata remote preserves identity comments unknown fields and exact stale bytes", t => {
  const f = fixture(t), target = f.target("metadata"), patch = { changes: [{ path: ["remote"], value: "new" }] };
  assert.equal(target.editable, true);
  const preview = editStoreSettings(target, patch);
  assert.equal(preview.applied, false);
  editStoreSettings(target, patch, preview.token);
  const path = target.path, content = readFileSync(path, "utf8");
  assert.match(content, /# canonical\r\nversion: 1\r\nid: team/); assert.match(content, /# keep/); assert.match(content, /opaque: yes/);
  assert.ok(!content.replaceAll("\r\n", "").includes("\n"));
  const stale = editStoreSettings(target, patch); writeFileSync(path, content + "# changed\r\n");
  assert.throws(() => editStoreSettings(target, patch, stale.token), /stale/i);
  assert.throws(() => editStoreSettings(target, { changes: [{ path: ["id"], value: "other" }] }), /remote/i);
  const clear = { changes: [{ path: ["remote"], remove: true }] };
  const p = editStoreSettings(target, clear); editStoreSettings(target, clear, p.token);
  assert.equal(readStoreSettings(target).explicit.remote, undefined);
});
test("explicit machine map creates validates whole candidate and preserves untouched spelling", t => {
  const f = fixture(t), target = f.target("machine-map"), patch = { changes: [{ path: ["api"], value: "./checkout with spaces" }] };
  assert.equal(target.editable, true); assert.deepEqual(readStoreSettings(target).explicit, {});
  const preview = editStoreSettings(target, patch); editStoreSettings(target, patch, preview.token);
  assert.deepEqual(readMachineMap(f.map), { api: f.repo });
  assert.equal(JSON.parse(readFileSync(f.map, "utf8")).api, "./checkout with spaces");
  const before = readFileSync(f.map);
  assert.throws(() => editStoreSettings(target, { changes: [{ path: ["unknown"], value: f.repo }] }), /identity|repository/i);
  assert.deepEqual(readFileSync(f.map), before);
  const remove = { changes: [{ path: ["api"], remove: true }] }, p = editStoreSettings(target, remove);
  writeFileSync(f.map, '{ "api": "./checkout with spaces" }');
  assert.throws(() => editStoreSettings(target, remove, p.token), /stale/i);
});

test("CLI reads and previews explicit map and canonical remote with JSON and no portable map injection", async t => {
  const f = fixture(t), { spawnSync } = await import("node:child_process");
  const cli = (...args) => spawnSync(process.execPath, [join(process.cwd(), "bin/openspec-runner.js"), "store-settings", "--store", f.root, ...args, "--json"], { encoding: "utf8", env: { ...process.env, XDG_DATA_HOME: join(f.home, "private data"), XDG_CONFIG_HOME: join(f.home, "private config") } });
  const input = join(f.home, "patch.json"); writeFileSync(input, JSON.stringify({ changes: [{ path: ["api"], value: "./checkout with spaces" }] }));
  const preview = cli("--kind", "machine-map", "--map", f.map, "--file", input, "--dry-run");
  assert.equal(preview.status, 0, preview.stdout + preview.stderr); assert.equal(JSON.parse(preview.stdout).applied, false);
  const applied = cli("--kind", "machine-map", "--map", f.map, "--file", input, "--confirm", JSON.parse(preview.stdout).token);
  assert.equal(applied.status, 0, applied.stdout); assert.equal(JSON.parse(applied.stdout).applied, true);
  const remote = cli("--kind", "metadata"); assert.equal(remote.status, 0, remote.stdout); assert.equal(JSON.parse(remote.stdout).explicit.id, "team");
  const bad = cli("--kind", "machine-map"); assert.notEqual(bad.status, 0);
  const injected = discoverStoreSettings({ storeRoot: f.root, mapPath: join(f.root, "runner/features/a/manifest.json") }).find(item => item.kind === "machine-map");
  assert.equal(injected.editable, false);
});

test("metadata preview binds branch even when HEAD is unchanged and never invokes remote/network mutations", async t => {
  const f = fixture(t); git(f.root, "config", "user.name", "Settings"); git(f.root, "config", "user.email", "settings@example.test"); git(f.root, "add", "."); git(f.root, "commit", "-m", "initial");
  git(f.root, "branch", "other");
  const patch = { changes: [{ path: ["remote"], value: "new" }] }, target = f.target("metadata"), preview = editStoreSettings(target, patch), before = readFileSync(target.path);
  git(f.root, "checkout", "other");
  assert.throws(() => editStoreSettings(target, patch, preview.token), /stale/i); assert.deepEqual(readFileSync(target.path), before);
  const childProcess = (await import("node:child_process")).default, { syncBuiltinESMExports } = await import("node:module");
  const original = childProcess.execFileSync, calls = [];
  t.mock.method(childProcess, "execFileSync", (exe, argv, options) => { calls.push([exe, ...argv]); return original(exe, argv, options); }); syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const fresh = editStoreSettings(target, patch); editStoreSettings(target, patch, fresh.token);
  assert.ok(calls.length); assert.ok(calls.every(call => !call.some(arg => ["remote", "fetch", "pull", "push", "register", "setup"].includes(arg))));
});

test("map parser rejects prototype keys invalid UTF8 JSON extensions oversized bytes and redirected file", async t => {
  const f = fixture(t), { symlinkSync } = await import("node:fs");
  for (const input of ['{"__proto__":"./checkout with spaces"}', '{"constructor":"x"}', '{"api":"x",}', '# YAML\napi: x', '{"api":"./checkout with spaces","\\u0061pi":"./checkout with spaces"}', '[]']) {
    writeFileSync(f.map, input); assert.throws(() => readMachineMap(f.map), /safe|JSON|Duplicate|object|property/i);
  }
  writeFileSync(f.map, Buffer.from([0xff])); assert.throws(() => readMachineMap(f.map), /encoded|encoding/i);
  writeFileSync(f.map, " ".repeat(1024 * 1024 + 1)); assert.throws(() => readMachineMap(f.map), /1 MiB/);
  const real = join(f.home, "real.json"); writeFileSync(real, "{}"); rmSync(f.map);
  try { symlinkSync(real, f.map, "file"); } catch (error) { if (error.code === "EPERM") { t.diagnostic("File symlink creation unavailable on this Windows account"); return; } throw error; }
  assert.throws(() => readMachineMap(f.map), /symlink/);
});
test("unresolved map can be corrected but the whole candidate rejects an untouched bad association", t => {
  const f = fixture(t); writeFileSync(f.map, JSON.stringify({ api: "../missing", unknown: f.repo }));
  const target = f.target("machine-map"); assert.equal(target.editable, true);
  const before = readFileSync(f.map);
  assert.throws(() => editStoreSettings(target, { changes: [{ path: ["api"], value: "./checkout with spaces" }] }), /identity mismatch/i);
  assert.deepEqual(readFileSync(f.map), before);
  const patch = { changes: [{ path: ["api"], value: "./checkout with spaces" }, { path: ["unknown"], remove: true }] };
  const preview = editStoreSettings(target, patch); assert.match(preview.diff, /Unresolved/); editStoreSettings(target, patch, preview.token);
  assert.deepEqual(readMachineMap(f.map), { api: f.repo });
});

test("metadata CLI binds private registry ID and raw bytes without synchronizing backend remote", async t => {
  const f = fixture(t), { spawnSync } = await import("node:child_process");
  const data = join(f.home, "data"), registry = join(data, "openspec/stores/registry.yaml"); mkdirSync(dirname(registry), { recursive: true });
  const registryValue = remote => JSON.stringify({ version: 1, stores: { team: { backend: { type: "git", local_path: f.root, remote, branch: "registry-branch" } } } });
  writeFileSync(registry, registryValue("backend-old"));
  const input = join(f.home, "remote.json"); writeFileSync(input, JSON.stringify({ changes: [{ path: ["remote"], value: "canonical-new" }] }));
  const cli = token => spawnSync(process.execPath, [join(process.cwd(), "bin/openspec-runner.js"), "store-settings", "--store", f.root, "--kind", "metadata", "--file", input, ...(token ? ["--confirm", token] : ["--dry-run"]), "--json"], { encoding: "utf8", env: { ...process.env, XDG_DATA_HOME: data, XDG_CONFIG_HOME: join(f.home, "config") } });
  const first = cli(); assert.equal(first.status, 0, first.stdout); const bytes = readFileSync(join(f.root, ".openspec-store/store.yaml"));
  writeFileSync(registry, registryValue("backend-new"));
  const stale = cli(JSON.parse(first.stdout).token); assert.notEqual(stale.status, 0); assert.match(stale.stdout + stale.stderr, /stale/); assert.deepEqual(readFileSync(join(f.root, ".openspec-store/store.yaml")), bytes);
  const fresh = cli(), beforeRegistry = readFileSync(registry); assert.equal(cli(JSON.parse(fresh.stdout).token).status, 0); assert.deepEqual(readFileSync(registry), beforeRegistry);
  writeFileSync(registry, JSON.stringify({ version: 1, stores: { other: { backend: { local_path: f.root } } } }));
  const mismatched = cli(); assert.notEqual(mismatched.status, 0); assert.match(mismatched.stdout + mismatched.stderr, /mismatch/i);
});

test("machine map editing binds absence of metadata without initializing a fresh Store", t => {
  const f = fixture(t); rmSync(join(f.root, ".openspec-store/store.yaml"));
  const target = f.target("machine-map"), patch = { changes: [{ path: ["api"], value: "./checkout with spaces" }] };
  const preview = editStoreSettings(target, patch); editStoreSettings(target, patch, preview.token);
  assert.deepEqual(readMachineMap(f.map), { api: f.repo });
  assert.throws(() => readFileSync(join(f.root, ".openspec-store/store.yaml")), /ENOENT/);
});

test("connection-use CLI requires a saved complete map associated with the current checkout", async t => {
  const f = fixture(t), { spawnSync } = await import("node:child_process");
  const cli = () => spawnSync(process.execPath, [join(process.cwd(), "bin/openspec-runner.js"), "store-settings", "--store", f.root, "--kind", "machine-map", "--map", f.map, "--connection-check", "--json"], { cwd: f.repo, encoding: "utf8" });
  let value = cli(); assert.notEqual(value.status, 0); assert.match(value.stderr + value.stdout, /saved|missing/i);
  assert.deepEqual(readStoreSettings(f.target("machine-map")).explicit, {});
  writeFileSync(f.map, '{}'); value = cli(); assert.notEqual(value.status, 0); assert.match(value.stderr + value.stdout, /association|checkout/i);
  git(f.root, "config", "openspec-runner.repository", "contracts"); writeFileSync(f.map, JSON.stringify({ contracts: f.root }));
  value = cli(); assert.notEqual(value.status, 0); assert.match(value.stderr + value.stdout, /association|checkout/i);
  writeFileSync(f.map, JSON.stringify({ api: './checkout with spaces' }));
  value = cli(); assert.equal(value.status, 0, value.stderr); assert.deepEqual(JSON.parse(value.stdout).connection, { store: f.root, map: f.map });
  rmSync(f.map); value = cli(); assert.notEqual(value.status, 0); assert.match(value.stderr + value.stdout, /saved|missing/i);
});

test("actual map panel server check retains connection for missing deleted and unrelated maps", async t => {
  const f = fixture(t), React = await import("react"), { render } = await import("ink"), { PassThrough, Writable } = await import("node:stream");
  const { DashboardSettingsPanel } = await import("../dist/dashboard-settings.js");
  const stdin = new PassThrough(); stdin.isTTY = true; stdin.setRawMode = () => stdin;
  let output = ""; const stdout = new Writable({ write(chunk, _, done) { output += chunk; done(); } }); stdout.columns = 120; stdout.rows = 24; stdout.isTTY = true;
  const target = f.target("machine-map"), switches = [];
  const snapshot = { version: 1, repository: { root: f.repo }, settings: { targets: [target], errors: [], stale: false }, features: [], tasks: [], sessions: [], assignments: [], sources: {}, attention: [], errors: [] };
  const app = render(React.createElement(DashboardSettingsPanel, { snapshot, signal: new AbortController().signal, onClose() {}, onSaved() {}, onConnectionChange(value) { switches.push(value); } }), { stdin, stdout, stderr: stdout, exitOnCtrlC: false }); t.after(() => app.unmount());
  const pause = () => new Promise(resolve => setTimeout(resolve, 40));
  const until = async predicate => { const end = Date.now() + 6000; while (!predicate() && Date.now() < end) await pause(); assert.ok(predicate(), output.slice(-1800)); };
  await pause(); stdin.write("\r"); await until(() => output.includes("Repository identity / checkout")); await new Promise(resolve => setTimeout(resolve, 500));
  stdin.write("u"); await until(() => output.includes("existing saved machine map")); assert.deepEqual(switches, []);
  writeFileSync(f.map, '{}'); output = ""; stdin.write("u"); await until(() => output.includes("no repository association")); assert.deepEqual(switches, []);
  git(f.root, "config", "openspec-runner.repository", "contracts"); writeFileSync(f.map, JSON.stringify({ contracts: f.root })); output = ""; stdin.write("u"); await until(() => output.includes("no repository association")); assert.deepEqual(switches, []);
  writeFileSync(f.map, JSON.stringify({ api: "./checkout with spaces" })); stdin.write("u"); await until(() => switches.length === 1); assert.deepEqual(switches[0], { store: f.root, map: f.map });
  rmSync(f.map); output = ""; stdin.write("u"); await until(() => output.includes("existing saved machine map")); assert.equal(switches.length, 1);
});
