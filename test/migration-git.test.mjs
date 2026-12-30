import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { migrationFixture } from "./helpers/migration-fixture.mjs";
import { resolveScope } from "../dist/migration-selection.js";
import { observeCheckout, readTree } from "../dist/migration-git.js";

const shellQuote = value => `'${value.replaceAll("'", "'\\''")}'`;

test("raw inspection preserves bytes and never runs filters", t => {
  const f = migrationFixture(t, ["a"]);
  const root = f.roots.a;
  f.commit(root, {
    ".gitattributes": "openspec/example.bin -text filter=sentinel\nopenspec/crlf.txt text eol=crlf\n",
    "openspec/example.bin": Buffer.from([0, 13, 10, 255]),
    "openspec/space name.txt": Buffer.from("ordinary text\n"),
    "openspec/crlf.txt": "one line\n",
    "openspec/run.sh": "#!/bin/sh\nexit 0\n",
  });
  f.chmod(root, "openspec/run.sh", 0o755);
  f.git(root, "add", "--chmod=+x", "openspec/run.sh");
  f.git(root, "commit", "-m", "Record executable mode");

  const calls = join(f.dir, "sentinel calls");
  const filter = join(f.dir, "filter sentinel.sh");
  writeFileSync(filter, `#!/bin/sh\nprintf 'filter\\n' >> ${shellQuote(calls)}\ncat\n`);
  chmodSync(filter, 0o755);
  f.git(root, "config", "filter.sentinel.clean", filter);
  f.git(root, "config", "filter.sentinel.smudge", filter);

  const hooks = join(f.dir, "hooks");
  mkdirSync(hooks);
  const hook = join(hooks, "post-checkout");
  writeFileSync(hook, `#!/bin/sh\nprintf 'hook\\n' >> ${shellQuote(calls)}\n`);
  chmodSync(hook, 0o755);
  f.git(root, "config", "core.hooksPath", hooks);
  writeFileSync(join(root, "openspec", "crlf.txt"), "one line\r\n");

  const a = resolveScope(f.input).components.a;
  const inherited = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"].map(key => [key, process.env[key]]);
  process.env.GIT_DIR = join(f.store, ".git");
  process.env.GIT_WORK_TREE = f.store;
  process.env.GIT_INDEX_FILE = join(f.store, ".git", "index");
  try {
    const before = f.observe();
    const files = readTree(a, a.head, "openspec");
    assert.deepEqual(files.find(x => x.path.endsWith("example.bin")).bytes, Buffer.from([0, 13, 10, 255]));
    assert.equal(files.find(x => x.path.endsWith("run.sh")).mode, "100755");
    assert.ok(files.some(x => x.path.endsWith("space name.txt")));
    const findings = observeCheckout(a, ["openspec"]);
    assert.ok(findings.some(finding => finding.code === "unsupported_filter"));
    assert.ok(!findings.some(finding => finding.code === "working_changed" && finding.path === "openspec/crlf.txt"));
    assert.deepEqual(f.observe(), before);
  } finally {
    for (const [key, value] of inherited) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("missing promised blobs fail offline without invoking a remote helper", t => {
  const f = migrationFixture(t, ["a"]);
  const root = f.roots.a;
  f.commit(root, { "openspec/missing object.bin": Buffer.from([1, 2, 3]) });
  const a = resolveScope(f.input).components.a;
  const object = f.git(root, "rev-parse", "HEAD:openspec/missing object.bin");
  const objectPath = join(root, ".git", "objects", object.slice(0, 2), object.slice(2));
  unlinkSync(objectPath);
  f.git(root, "config", "extensions.partialClone", "origin");
  f.git(root, "config", "remote.origin.promisor", "true");
  f.git(root, "config", "remote.origin.url", "sentinel::never-fetch");

  const helperDirectory = join(f.dir, "helpers");
  mkdirSync(helperDirectory);
  const helper = join(helperDirectory, "git-remote-sentinel");
  const calls = join(f.dir, "remote helper calls");
  writeFileSync(helper, `#!/bin/sh\nprintf 'remote\\n' >> ${shellQuote(calls)}\nexit 1\n`);
  chmodSync(helper, 0o755);
  const previousPath = process.env.PATH;
  process.env.PATH = `${helperDirectory}${delimiter}${previousPath ?? ""}`;
  try {
    const before = f.observe();
    assert.throws(() => readTree(a, a.head, "openspec"), /missing|unavailable|object/i);
    assert.deepEqual(f.observe(), before);
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  }
});

test("prefix-limited inspection ignores a gitlink outside the selected project", t => {
  const f = migrationFixture(t, ["a"]);
  const root = f.roots.a;
  const targetCommit = f.git(root, "rev-parse", "HEAD");
  f.git(root, "update-index", "--add", "--cacheinfo", `160000,${targetCommit},vendor/module`);
  f.git(root, "commit", "-m", "Add unrelated gitlink");
  const a = resolveScope(f.input).components.a;

  const files = readTree(a, a.head, "openspec");
  assert.ok(files.some(file => file.path === "openspec/specs/a.md"));
  assert.deepEqual(observeCheckout(a, ["openspec"]), []);
  assert.throws(() => readTree(a, a.head, "vendor"), /submodule/i);
});

test("checkout observation blocks staged and working changes and untracked ignored files", t => {
  const f = migrationFixture(t, ["a"]);
  const root = f.roots.a;
  const a = resolveScope(f.input).components.a;
  assert.deepEqual(observeCheckout(a, ["openspec"]), []);

  writeFileSync(join(root, "openspec", "specs", "a.md"), "# changed\n");
  assert.ok(observeCheckout(a, ["openspec"]).some(finding => finding.severity === "blocker"));
  f.git(root, "add", "openspec/specs/a.md");
  assert.ok(observeCheckout(a, ["openspec"]).some(finding => finding.code.includes("index")));

  writeFileSync(join(root, ".gitignore"), "openspec/.private/\n");
  mkdirSync(join(root, "openspec", ".private"));
  writeFileSync(join(root, "openspec", ".private", "ignored.bin"), Buffer.from([7, 8]));
  const findings = observeCheckout(a, ["openspec"]);
  assert.ok(findings.some(finding => finding.code.includes("untracked") || finding.path?.includes("ignored.bin")));
});
