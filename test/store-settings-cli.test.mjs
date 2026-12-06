import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "./helpers/store-planning-fixture.mjs";
const cli = fileURLToPath(new URL("../bin/openspec-runner.js", import.meta.url));

test("store-settings CLI reads, previews bounded stdin, applies exact token and rejects stale previews", t => {
  const root = mkdtempSync(join(tmpdir(), "settings-cli-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-b", "main"); git(root, "config", "user.name", "Test"); git(root, "config", "user.email", "test@example.test");
  mkdirSync(join(root, "openspec")); const path = join(root, "openspec/runner.yaml"); writeFileSync(path, "version: 2\ndefaultAgent: codex\nagents:\n  codex:\n    defaultModel: session\nmaxParallel: 4\n");
  git(root, "add", "."); git(root, "commit", "-m", "Defaults");
  const run = (args, input) => spawnSync(process.execPath, [cli, "store-settings", "--store", root, "--kind", "runner", "--json", ...args], { cwd: root, input, encoding: "utf8", windowsHide: true });
  const read = run([]); assert.equal(read.status, 0, read.stdout + read.stderr); assert.equal(JSON.parse(read.stdout).effective.maxParallel, 4);
  const patch = JSON.stringify({ changes: [{ path: ["maxParallel"], value: 2 }] });
  const preview = run(["--file", "-", "--dry-run"], patch); assert.equal(preview.status, 0, preview.stdout + preview.stderr);
  const token = JSON.parse(preview.stdout).token;
  writeFileSync(join(root, "unrelated.txt"), "Retain this edit");
  const applied = run(["--file", "-", "--confirm", token], patch); assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  assert.equal(JSON.parse(applied.stdout).applied, true); assert.equal(readFileSync(join(root, "unrelated.txt"), "utf8"), "Retain this edit");
  assert.equal(run(["--file", "-", "--confirm", token], patch).status, 1);
  for (const args of [["--file", "-"], ["--dry-run"], ["--file", "-", "--dry-run", "--confirm", token], ["--file", "-", "--dry-run", "--agent", "codex"]]) assert.equal(run(args, patch).status, 1);
  assert.equal(run(["--file", "-", "--dry-run"], Buffer.alloc(1024 * 1024 + 1, 32)).status, 1);
  assert.equal(run(["--file", "-", "--dry-run"], Buffer.from([0xff])).status, 1);
});
