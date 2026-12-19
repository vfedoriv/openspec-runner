import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/openspec-runner.js", import.meta.url));
function fixture(t, before = [], completed = [], legacy = false) {
  const cwd = mkdtempSync(join(tmpdir(), "creation-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=t@example.org", "commit", "--allow-empty", "-qm", "init"], { cwd });
  const response = { lifecycle: { handling: "agent", before, completed } };
  writeFileSync(join(cwd, "openspec"), `#!/usr/bin/env node
const command = process.argv[2];
if (command === "--version") console.log("${legacy ? "2.1.1" : "2.4.0"}");
else if (command === "instructions" && ${legacy}) {
  console.log('{"status":[{"severity":"error","code":"change_error","message":"Missing required option --change"}]}');
  process.exitCode = 1;
} else if (command === "status") console.log('{"changeName":"demo","schemaName":"spec-driven"}');
else console.log(${JSON.stringify(JSON.stringify(response))});
`, { mode: 0o755 });
  function run(verb, args, code = 0) {
    const result = spawnSync(process.execPath, [cli, "lifecycle", verb, "demo", "--json", ...args], {
      cwd, encoding: "utf8", env: { ...process.env, PATH: cwd + delimiter + process.env.PATH },
    });
    assert.equal(result.status, code, result.stderr + result.stdout);
    assert.ok(!result.stdout.includes("PRIVATE"));
    return JSON.parse(result.stdout);
  }
  return (verb, args = [], code) => {
    if (verb === "history") return run(verb, []);
    if (verb === "decide") {
      const { key, revision } = run("history", []).operations[0].pending;
      writeFileSync(join(cwd, "decision"), JSON.stringify({ key, revision, actor: "alice", decision: "decline" }));
      args = ["--file", "decision"];
    }
    args = ["--operation", "plan1", ...(verb === "start" ? ["--kind", "create"] : []), ...args];
    const preview = run(verb, [...args, "--dry-run"]);
    return run(verb, [...args, "--confirm", preview.token], code);
  };
}
const action = { id: "check", mode: "suggest", title: "Check", instructions: "PRIVATE" };
test("creation failure cannot trigger completion or artifact writes", t => {
  const run = fixture(t, [action], [action]);
  assert.equal(run("start", [], 1).key.hook, "change.create.before");
  run("decide");
  assert.equal(run("advance").status, "create");
  assert.equal(run("advance", [], 1).status, "inspect");
  assert.equal(run("advance", ["--outcome", "failed"], 1).status, "failed");
  assert.equal(run("history").operations[0].pending, null);
});
test("successful creation pauses before artifacts and never grants creation twice", t => {
  const run = fixture(t, [], [action]);
  assert.equal(run("start").status, "create");
  assert.equal(run("advance", ["--outcome", "created"]).key.hook, "change.create.completed");
  run("decide");
  assert.equal(run("advance").status, "clear");
});
test("legacy empty lists need no action receipts", t => {
  const run = fixture(t);
  assert.equal(run("start").status, "create");
  assert.equal(run("advance", ["--outcome", "created"]).status, "clear");
  assert.deepEqual(run("history").operations, []);
});

test("verified legacy creation can omit unavailable instructions", t => {
  const run = fixture(t, [], [], true);
  assert.equal(run("start").status, "create");
  assert.equal(run("advance", ["--outcome", "created"]).status, "clear");
});
