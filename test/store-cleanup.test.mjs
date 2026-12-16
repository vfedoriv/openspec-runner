import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { exactCheckout, removeExactCheckout } from "../dist/submission.js";
import { assertRemovablePlanningTree } from "../dist/store-cleanup.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "nested-store-cleanup-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git(root, "init"); git(root, "config", "user.name", "Cleanup Test"); git(root, "config", "user.email", "cleanup@example.invalid");
  writeFileSync(join(root, ".gitignore"), "openspec/.local/\nignored/\n");
  git(root, "add", "."); git(root, "commit", "-m", "Baseline");
  const path = join(root, "checkout");
  exactCheckout({ root, path, commit: git(root, "rev-parse", "HEAD") });
  return { root, path, git, remove: () => removeExactCheckout({ root, path }) };
}

test("forced exact checkout cleanup preserves an ignored unbound detached Store", t => {
  const f = fixture(t), nested = join(f.path, "openspec/.local/team");
  mkdirSync(nested, { recursive: true }); f.git(nested, "init");
  writeFileSync(join(nested, "planning.md"), "keep");
  f.git(nested, "add", "."); f.git(nested, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "Unpushed planning");
  f.git(nested, "checkout", "--detach");
  const nestedHeadBefore = f.git(nested, "rev-parse", "HEAD");
  writeFileSync(join(nested, "dirty"), "draft");
  assert.throws(f.remove, /Store|checkout/);
  assert.equal(readFileSync(join(nested, "planning.md"), "utf8"), "keep");
  assert.equal(f.git(nested, "rev-parse", "HEAD"), nestedHeadBefore);
  assert.equal(readFileSync(join(nested, "dirty"), "utf8"), "draft");
});

test("forced cleanup preserves ignored nested Git files outside the planning directory", t => {
  const f = fixture(t), nested = join(f.path, "ignored"); mkdirSync(nested);
  writeFileSync(join(nested, ".git"), "gitdir: missing-metadata\n");
  assert.throws(f.remove, /Store|checkout/);
});

test("ordinary exact worktree Git file remains removable", t => {
  const f = fixture(t); assert.doesNotThrow(f.remove);
});

test("a standalone repository at a temporary tree root is preserved", t => {
  const root = mkdtempSync(join(tmpdir(), "root-planning-repository-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".git"));
  assert.throws(() => assertRemovablePlanningTree(root), /nested Git metadata/);
});

test("unreadable entries block removal even when Git ignores them", t => {
  const f = fixture(t), unreadable = join(f.path, "ignored"); mkdirSync(unreadable);
  const original = fs.readdirSync;
  const mock = t.mock.method(fs, "readdirSync", (path, ...args) => {
    if (path === unreadable) throw Object.assign(new Error("denied"), { code: "EACCES" });
    return original(path, ...args);
  });
  syncBuiltinESMExports();
  try { assert.throws(f.remove, /filesystem inspection failed: EACCES/); }
  finally { mock.mock.restore(); syncBuiltinESMExports(); }
});

test("redirected local planning is preserved without traversing the target", t => {
  const f = fixture(t), external = join(f.root, "external"); mkdirSync(external);
  writeFileSync(join(external, "planning.md"), "keep"); mkdirSync(join(f.path, "openspec"));
  symlinkSync(external, join(f.path, "openspec/.local"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(f.remove, /redirected entry/);
  assert.equal(readFileSync(join(external, "planning.md"), "utf8"), "keep");
});

test("empty local planning directories remain removable, bindings do not", t => {
  const f = fixture(t), local = join(f.path, "openspec/.local"); mkdirSync(local, { recursive: true });
  assert.doesNotThrow(() => assertRemovablePlanningTree(f.path));
  writeFileSync(join(local, "binding.json"), "{}");
  assert.throws(f.remove, /binding evidence/);
});

test("after external unbind only the upstream ignore stub is harmless", t => {
  const f = fixture(t), local = join(f.path, "openspec/.local"), external = join(f.root, "external");
  mkdirSync(local, { recursive: true });
  f.git(f.root, "init", external);
  const draft = join(external, "only-copy");
  writeFileSync(draft, "preserved");
  const binding = join(local, "store-checkout.yaml");
  writeFileSync(binding, JSON.stringify({ version: 1, store: "team", path: external, project: f.path }));
  writeFileSync(join(local, ".gitignore"), "*\n");
  assert.throws(f.remove, /binding evidence/);
  rmSync(binding);
  writeFileSync(join(local, ".gitignore"), "*\n# custom\n");
  assert.throws(f.remove, /binding evidence/);
  writeFileSync(join(local, ".gitignore"), "*\n");
  f.remove();
  assert.equal(readFileSync(draft, "utf8"), "preserved");
});
