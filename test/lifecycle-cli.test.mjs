import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { buildQueue } from "../dist/lifecycle-actions.js";
import { localOwner, startQueue } from "../dist/lifecycle-journal.js";

const cli = fileURLToPath(new URL("../bin/openspec-runner.js", import.meta.url));
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "action-cli-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  git("-c", "user.name=Test", "-c", "user.email=t@example.org", "commit", "--allow-empty", "-qm", "init");
  const owner = localOwner(cwd, "demo");
  const action = { mode: "suggest", id: "update", title: "Sync", instructions: "PRIVATE" };
  startQueue(owner, buildQueue(owner.scope, "apply", "before", [action, { ...action, mode: "auto" }]));
  for (const bin of ["openspec", "codex"]) writeFileSync(join(cwd, bin), "#!/bin/sh\ntouch invoked\n", { mode: 0o755 });
  const run = (verb, input, token, expected = 0, change = "demo") => {
    const args = [cli, "lifecycle", verb, change, "--json"];
    if (input) {
      writeFileSync(join(cwd, "input.json"), JSON.stringify(input));
      args.push("--operation", "apply", "--file", "input.json", ...(token ? ["--confirm", token] : ["--dry-run"]));
    }
    const result = spawnSync(process.execPath, args, { cwd, encoding: "utf8", env: { ...process.env, PATH: cwd + delimiter + process.env.PATH } });
    assert.equal(result.status, expected, result.stderr + result.stdout);
    if (verb !== "claim" || !token) assert.ok(!result.stdout.includes("PRIVATE"));
    return JSON.parse(expected ? result.stderr : result.stdout);
  };
  const commit = (verb, input) => run(verb, input, run(verb, input).token);
  t.after(() => assert.equal(existsSync(join(cwd, "invoked")), false));
  return { git, run, commit, cwd, owner };
}

test("read paths are inert and a stale decision has no effects", t => {
  const { git, run, commit } = fixture(t);
  const before = git("rev-parse", "HEAD");
  const [{ pending }] = run("history").operations;
  run("list");
  assert.equal(before, git("rev-parse", "HEAD"));
  const input = { key: pending.key, revision: 0, actor: "alice" };
  const answer = { ...input, decision: "accept" };
  run("decide", { ...answer, extra: true }, null, 1);
  run("decide", answer, null, 1, "elsewhere");
  const { token } = run("decide", answer);
  run("decide", answer, token);
  run("decide", answer, token, 1);
  const claim = { ...input, revision: 1 };
  assert.equal(commit("claim", claim).instructions, "PRIVATE");
  assert.equal(run("history").operations[0].pending.state, "claimed");
  run("claim", { ...input, revision: 2 }, null, 1);
  run("report", { ...input, revision: 2, actor: "bob", outcome: "done", evidence: "issue-1" }, null, 1);
  const result = commit("recover", { ...input, revision: 2, resolution: "confirm-done", evidence: "issue-1", reason: "verified" });
  assert.equal(result.pending.key.index, 1);
  assert.deepEqual(run("history").operations[0].events.map(e => e.to), ["ready", "claimed", "uncertain", "done"]);
});

test("decline advances the queue without granting a claim", t => {
  const { run, commit } = fixture(t);
  const { key } = run("list").operations[0].pending;
  const next = commit("decide", { key, actor: "alice", revision: 0, decision: "decline" });
  assert.equal(next.pending.state, "ready");
  assert.equal(next.pending.key.index, 1);
});

test("the operation selector cannot authorize a different live operation", t => {
  const { owner, run } = fixture(t);
  const q = buildQueue(owner.scope, "other", "before", [{ id: "other", title: "Other", mode: "suggest", instructions: "private" }]);
  startQueue(owner, q);
  run("decide", { key: q.actions[0].key, actor: "alice", revision: 0, decision: "accept" }, null, 1);
});

test("two processes confirming one token receive only one instruction payload", async t => {
  const { run, commit, cwd } = fixture(t);
  const { key } = run("list").operations[0].pending;
  commit("decide", { key, revision: 0, actor: "alice", decision: "accept" });
  const { token } = run("claim", { key, revision: 1, actor: "alice" });
  const { execFile } = await import("node:child_process");
  const claim = () => new Promise(resolve => execFile(process.execPath, [cli, "lifecycle", "claim", "demo", "--operation", "apply",
    "--file", "input.json", "--confirm", token, "--json"], { cwd }, (error, stdout) => resolve({ code: error?.code ?? 0, stdout })));
  const results = await Promise.all([claim(), claim()]);
  assert.deepEqual(results.map(r => r.code).sort(), [0, 1]);
  assert.equal(results.filter(r => r.stdout.includes("PRIVATE")).length, 1);
});

test("history fails on malformed journal data", async t => {
  const { owner, run } = fixture(t);
  const { readdirSync } = await import("node:fs");
  const dir = join(owner.stateDir, "openspec-actions");
  const scope = join(dir, readdirSync(dir)[0]);
  writeFileSync(join(scope, readdirSync(scope)[0]), "{");
  run("history", null, null, 1);
});
