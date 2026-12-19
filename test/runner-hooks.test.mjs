import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import { runnerEvents, offerRunnerEvent } from "../dist/runner-hooks.js";
import { runnerHooks } from "../dist/runner-hook-source.js";
import { run as runCommand } from "../dist/system.js";
import { createInstructionSnapshot } from "../dist/openspec-snapshot.js";
import { mkdirSync, mkdtempSync, rmSync, readdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { blocker, featureFixture, git } from "./helpers/feature-fixture.mjs";
import { appendAction, previewAction, readQueue } from "../dist/lifecycle-journal.js";

const input = { before: [], completed: [], guidance: [] };
const instructions = createInstructionSnapshot({ version: 1, schema: "spec-driven", context: [], rules: {}, apply: input, archive: input,
  runnerHooks: Object.fromEntries(runnerHooks.map(hook => [hook, [{ id: "summary", title: "Review", mode: "auto", instructions: "Inspect" }]])) });
const instructionDigest = instructions.digest;
const approval = { token: "approved", instructions, maxFixRounds: 1, fingerprint: "plan" };
const worker = { exitedAt: "yesterday", exitCode: 0 };
const review = (id, round) => ({ id, round, role: "review", phase: "completed", approvalToken: approval.token, instructionDigest,
  worker, base: "head", fingerprint: "plan", session: "session",
  report: { attempt: id, session: "session", head: "head", fingerprint: "plan", outcome: "completed", findings: [blocker], summary: "Review", verification: ["checked"] } });

test("event replay, interrupted integration and review retries preserve action identity", t => {
  const stateDir = mkdtempSync(join(tmpdir(), "runner-event-"));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  const owner = { kind: "local", scope: "demo", stateDir };
  const state = { instructions, attempts: [
    { id: "old", phase: "failed", worker },
    { id: "failed", task: "1.1", instructionDigest, phase: "completed", report: { outcome: "completed" }, worker: { ...worker, exitCode: 1 } },
    { id: "retry", task: "1.1", instructionDigest, phase: "integrated", integrationCommit: "a".repeat(40) },
    { id: "rollback", task: "1.2", instructionDigest, phase: "completed", worker },
    { id: "running", instructionDigest, phase: "failed", worker: {} },
  ] };
  const feature = { approval, jobs: [review("first", 0), review("last", 1)], phase: "completed" };
  const poll = () => runnerEvents({ state, feature, scope: owner.scope });
  const events = poll();
  assert.deepEqual(poll(), events);
  assert.deepEqual(readdirSync(stateDir), []);
  assert.deepEqual(events.map(e => e.hook), [...runnerHooks.slice(0, 4), runnerHooks[3], runnerHooks[4]]);
  assert.deepEqual(events.filter(e => e.hook === runnerHooks[2]).map(e => e.task), ["1.1"]);
  assert.equal(events[1].evidenceId, "failed");
  assert.equal(events.filter(e => e.hook === runnerHooks[5]).length, 0);
  const gate = offerRunnerEvent(owner, events[0]);
  const event = { key: gate.key, revision: 0, actor: "alice", from: "ready", to: "claimed" };
  const token = previewAction(owner, event);
  appendAction(owner, event, token);
  offerRunnerEvent(owner, poll()[0]);
  assert.throws(() => appendAction(owner, event, token));
  assert.equal(readQueue(owner, gate.operationId).revision, 1);
});

test("review worker leaves two suggestions for explicit coordinator recovery", async t => {
  const f = featureFixture(t);
  const upstream = process.env.OPENSPEC_TEST_RUNNER_HOOKS_CLI;
  if (upstream) {
    unlinkSync(join(f.bin, "openspec"));
    symlinkSync(upstream, join(f.bin, "openspec"));
    const root = join(f.root, "openspec/changes/demo");
    mkdirSync(join(root, "specs/demo"), { recursive: true });
    for (const file of ["proposal.md", "design.md"]) writeFileSync(join(root, file), "# Demo\n");
    writeFileSync(join(root, ".openspec.yaml"), "schema: spec-driven\n");
    writeFileSync(join(root, "specs/demo/spec.md"), "## ADDED Requirements\n### Requirement: Demo\nThe runner SHALL summarize reviews.\n\n#### Scenario: Complete\n- **WHEN** approved\n- **THEN** summarize\n");
  }
  const hook = "custom.runner.review.completed";
  const actions = ["one", "two"].map(id => ({ id, mode: "suggest", title: id, instructions: "PRIVATE" }));
  writeFileSync(join(f.root, "openspec/config.yaml"), JSON.stringify({ schema: "spec-driven", lifecycle: {
    actions: Object.fromEntries(actions.map(({ id, title, instructions }) => [id, { title, instructions }])),
    triggers: actions.map(({ id }) => ({ action: id, on: hook, mode: "suggest" })),
  } }));
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Configure summaries");
  f.control({ lifecycle: {}, runnerActions: actions, state: "all_done" });
  await f.approve();
  const job = await f.review();
  const cli = fileURLToPath(new URL("../bin/openspec-runner.js", import.meta.url));
  const run = (verb, ...args) => JSON.parse(execFileSync(process.execPath,
    [cli, "lifecycle", verb, "demo", "--json", ...args], { cwd: f.root, encoding: "utf8" }));
  const list = run("list");
  const listing = JSON.parse(runCommand("openspec", ["lifecycle", "actions", "--at", hook, "--json"], f.root));
  assert.deepEqual(listing.actions.map(a => a.id), list.runnerEvents[0].actions.map(a => a.id));
  assert.deepEqual(list.operations, []);
  assert.equal(list.runnerEvents[0].evidenceId, job.id);
  assert.deepEqual(list.runnerEvents[0].actions.map(a => a.id), ["one", "two"]);
  assert.ok(!JSON.stringify(list).includes("PRIVATE"));
  assert.equal(f.f.status("demo").runnerEvents[0].evidenceId, job.id);
  assert.deepEqual(run("list"), list);
  assert.throws(() => f.f.approveFinal("demo", "unused"), /Pending lifecycle/);
  const { operationId } = list.runnerEvents[0];
  const commit = (verb, fields) => {
    const args = ["--operation", operationId];
    if (fields) {
      const { key, revision } = run("list").operations[0].pending;
      const file = join(f.dir, "decision.json");
      writeFileSync(file, JSON.stringify({ key, revision, actor: "coordinator", ...fields }));
      args.push("--file", file);
    }
    return run(verb, ...args, "--confirm", run(verb, ...args, "--dry-run").token);
  };
  commit("advance");
  commit("advance");
  commit("decide", { decision: "decline" });
  commit("decide", { decision: "accept" });
  assert.equal(commit("claim", {}).instructions, "PRIVATE");
  commit("report", { outcome: "done", evidence: "summary-1" });
  assert.deepEqual(run("history").operations[0].events.map(e => e.to), ["declined", "ready", "claimed", "done"]);
  assert.equal(run("list").runnerEvents[0].next, false);
});

function hookFixture(t, hook, unchecked = false) {
  const f = featureFixture(t, { unchecked });
  const action = { id: "inspect", title: "Inspect", instructions: "Inspect", mode: "suggest" };
  writeFileSync(join(f.root, "openspec/config.yaml"), JSON.stringify({ schema: "spec-driven", lifecycle: {
    actions: { inspect: { instructions: action.instructions } },
    triggers: [{ action: action.id, on: hook, mode: action.mode }],
  } }));
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Configure hook");
  f.control({ lifecycle: {}, runnerActions: [action], state: unchecked ? "ready" : "all_done" });
  return f;
}

test("a late reviewer edit invalidates completion before any observation", async t => {
  const f = hookFixture(t, "custom.runner.review.completed");
  await f.approve();
  f.control({ editAfterReport: true });
  await f.review();
  const status = f.f.status("demo");
  assert.equal(status.runnerEvents, undefined);
  assert.equal(status.jobs[0].phase, "failed");
});

test("reconciling a new task preserves a settled integration receipt", async t => {
  const { Runner } = await import("../dist/runner.js");
  const { localOwner, histories } = await import("../dist/lifecycle-journal.js");
  const f = hookFixture(t, "custom.runner.integration.completed", true);
  const [a] = await f.r.launch("demo", ["1.1"], { model: "test-model", effort: "high" });
  const worker = new Runner(a.path);
  worker.begin("demo", a.task, a.id, "session");
  writeFileSync(join(a.path, "output.txt"), "Implemented");
  git(a.path, "add", "."); git(a.path, "commit", "-m", "Implement");
  worker.report("demo", a.task, a.id, { attempt: a.id, task: a.task, session: "session", outcome: "completed",
    commit: git(a.path, "rev-parse", "HEAD"), summary: "Implemented", verification: ["Checked"] });
  const { lifecycle } = f.r.integrate("demo", [a.task]);
  const owner = localOwner(f.root, "demo");
  const event = { key: lifecycle.key, revision: 0, actor: "alice", from: "offered", to: "declined" };
  appendAction(owner, event, previewAction(owner, event));
  writeFileSync(join(f.root, "openspec/changes/demo/tasks.md"), "- [ ] 1.1 Produce output\n- [ ] 1.2 Next\n");
  writeFileSync(join(f.root, "openspec/changes/demo/execution.yaml"), 'version: 2\ntasks:\n  "1.1": {}\n  "1.2": {}\n');
  git(f.root, "add", "."); git(f.root, "commit", "-m", "Add a task");
  f.r.reconcile("demo");
  assert.equal(f.r.status("demo").runnerEvents[0].operationId, lifecycle.operationId);
  assert.equal(histories(localOwner(f.root, "demo"))[0].queue.revision, 1);
});
