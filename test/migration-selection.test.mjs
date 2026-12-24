import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { decodeSelection, resolveScope } from "../dist/migration-selection.js";
import { migrationFixture } from "./helpers/migration-fixture.mjs";

test("a migration has no privileged component", t => {
  for (const ids of [["docs"], ["z", "a"], ["m", "n", "p"]]) {
    const f = migrationFixture(t, ids);
    assert.deepEqual(Object.keys(resolveScope(f.input).components), [...ids].sort());
  }
  const { selection } = migrationFixture(t, ["single"]);
  assert.throws(() => decodeSelection(Buffer.from(JSON.stringify({ ...selection, components: {} }))), /component/i);
});

test("selection and machine map JSON reject malformed and duplicate keys", t => {
  const f = migrationFixture(t, ["docs"]);
  assert.throws(() => decodeSelection(Buffer.from("{")), /JSON|selection/i);
  assert.throws(() => decodeSelection(Buffer.from('{"version":1,"version":1,"id":"initial-import","store":{"id":"team","repository":"store-repo","branch":"main"},"components":{"docs":{"repository":"source-docs","branch":"delivery-docs"}}}')), /duplicate|key/i);
  writeFileSync(f.file, '{"version":1,"id":"first","id":"second","store":{"id":"team","repository":"store-repo","branch":"main"},"components":{"docs":{"repository":"source-docs","branch":"delivery-docs"}}}');
  assert.throws(() => resolveScope(f.input), /duplicate|key/i);
  writeFileSync(f.mapPath, '{"store-repo":".","store-repo":"."}');
  assert.throws(() => resolveScope(f.input), /duplicate|key/i);
});

test("selection validates portable IDs, repository identities, and literal branches", t => {
  const f = migrationFixture(t, ["docs"]);
  for (const component of ["con", "__proto__", "Bad ID"]) {
    const value = { ...f.selection, components: { [component]: f.selection.components.docs } };
    assert.throws(() => decodeSelection(Buffer.from(JSON.stringify(value))), /component|ID/i);
  }
  for (const repository of ["/tmp/source", "../source", "file:///tmp/source", "https://user:token@example.invalid/source.git"]) {
    const value = { ...f.selection, components: { docs: { ...f.selection.components.docs, repository } } };
    assert.throws(() => decodeSelection(Buffer.from(JSON.stringify(value))), /repository|credential|identity/i);
  }
  for (const branch of ["-main", "topic..unsafe", "refs/heads/main", "feature/@{1}"]) {
    const value = { ...f.selection, components: { docs: { ...f.selection.components.docs, branch } } };
    assert.throws(() => decodeSelection(Buffer.from(JSON.stringify(value))), /branch|ref/i);
  }
});

test("only selected machine map entries need reachable checkouts", t => {
  const f = migrationFixture(t, ["docs"]);
  const scope = resolveScope(f.input);
  assert.equal(scope.components.docs.repository, "source-docs");
  assert.ok(scope.findings.every(finding => finding.code !== "checkout_unavailable"));

  const map = JSON.parse(readFileSync(f.mapPath, "utf8"));
  delete map["source-docs"];
  writeFileSync(f.mapPath, JSON.stringify(map));
  const missing = resolveScope(f.input);
  assert.equal(Object.hasOwn(missing.components, "docs"), false);
  assert.ok(missing.findings.some(finding => finding.component === "docs" && finding.code === "checkout_unavailable"));
});

test("Store metadata and exact Store identity are checked", t => {
  const f = migrationFixture(t, ["docs"]);
  const wrongStore = resolveScope({ ...f.input, store: join(f.dir, "source docs") });
  assert.equal(wrongStore.store, undefined);
  assert.ok(wrongStore.findings.some(finding => finding.scope === "store" && finding.code === "checkout_unavailable"));
  mkdirSync(join(f.store, ".openspec-store"), { recursive: true });
  writeFileSync(join(f.store, ".openspec-store", "store.yaml"), "version: 1\nid: another-team\n");
  const wrongId = resolveScope(f.input);
  assert.equal(wrongId.store, undefined);
  assert.ok(wrongId.findings.some(finding => finding.scope === "store" && /Store.*ID|ID.*Store/i.test(finding.remediation)));
});

test("a selected branch without a local commit is reported as unavailable", t => {
  const f = migrationFixture(t, ["docs"]);
  f.selection.components.docs.branch = "unborn";
  writeFileSync(f.file, JSON.stringify(f.selection));
  const scope = resolveScope(f.input);
  assert.equal(Object.hasOwn(scope.components, "docs"), false);
  assert.ok(scope.findings.some(finding => finding.component === "docs" && finding.code === "checkout_unavailable"));
});

test("overlapping checkout roots and duplicate source aliases are rejected", t => {
  const f = migrationFixture(t, ["docs", "web"]);
  const nested = join(f.roots.docs, "nested");
  mkdirSync(nested, { recursive: true });
  const nestedRepository = "nested-repo";
  const nestedBranch = "nested-main";
  const init = (args, root = nested) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  init(["init", "-b", nestedBranch]);
  init(["config", "user.name", "Nested owner"]);
  init(["config", "user.email", "nested@example.invalid"]);
  init(["config", "openspec-runner.repository", nestedRepository]);
  writeFileSync(join(nested, "seed"), "nested\n");
  init(["add", "."]);
  init(["commit", "-m", "Seed nested repository"]);
  const map = JSON.parse(readFileSync(f.mapPath, "utf8"));
  map[nestedRepository] = relative(dirname(f.mapPath), nested);
  writeFileSync(f.mapPath, JSON.stringify(map));
  f.selection.components.web = { repository: nestedRepository, branch: nestedBranch };
  writeFileSync(f.file, JSON.stringify(f.selection));
  assert.throws(() => resolveScope(f.input), /overlap|nested|common|same/i);

  f.selection.components.web = { ...f.selection.components.docs };
  writeFileSync(f.file, JSON.stringify(f.selection));
  assert.throws(() => resolveScope(f.input), /duplicate|same source|alias/i);
});
