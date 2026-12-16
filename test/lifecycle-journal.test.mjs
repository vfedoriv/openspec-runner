import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildQueue } from "../dist/lifecycle-actions.js";
import { startQueue, readQueue, appendAction, previewAction } from "../dist/lifecycle-journal.js";

test("local reservations replay, reject stale claims and fail closed on redirected or truncated evidence", t => {
  const stateDir = mkdtempSync(join(tmpdir(), "journal-"));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  const owner = { kind: "local", scope: "demo", stateDir };
  const q = buildQueue(owner.scope, "apply", "before", [{ mode: "auto", title: "Sync", id: "update", instructions: "Check" }]);
  startQueue(owner, q);
  const event = { key: q.actions[0].key, from: "ready", to: "claimed", actor: "alice", revision: 0 };
  const token = previewAction(owner, event);
  appendAction(owner, event, token);
  assert.throws(() => appendAction(owner, event, token));
  assert.equal(startQueue(owner, q).revision, 1);
  assert.equal(readQueue(owner, "apply").actions[0].action.instructions, "Check");
  const dir = join(stateDir, "openspec-actions");
  const scope = join(dir, readdirSync(dir)[0]);
  writeFileSync(join(scope, readdirSync(scope)[0]), "{");
  assert.throws(() => readQueue(owner, "apply"));
  rmSync(scope, { recursive: true });
  symlinkSync(stateDir, scope, "junction");
  assert.throws(() => startQueue(owner, q), /redirect/i);
});

test("a stale local owner cannot authorize after approval evidence changes", async t => {
  const { execFileSync } = await import("node:child_process");
  const { localOwner } = await import("../dist/lifecycle-journal.js");
  const root = mkdtempSync(join(tmpdir(), "local-action-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", root]);
  const owner = localOwner(root, "demo");
  const q = buildQueue(owner.scope, "apply", "before", [{ mode: "auto", title: "Sync", id: "update", instructions: "Check" }]);
  startQueue(owner, q);
  const event = { key: q.actions[0].key, from: "ready", to: "claimed", actor: "alice", revision: 0 };
  const token = previewAction(owner, event);
  writeFileSync(join(owner.stateDir, "demo.json"), "{}");
  assert.throws(() => appendAction(owner, event, token));
});

test("a later checkpoint reuses the operation and action ID without replaying consent", t => {
  const stateDir = mkdtempSync(join(tmpdir(), "hooks-"));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  const owner = { kind: "local", stateDir, scope: "demo" };
  const action = { id: "same", title: "Sync", mode: "suggest", instructions: "Sync" };
  const before = buildQueue(owner.scope, "apply", "before", [action]);
  const completed = buildQueue(owner.scope, "apply", "completed", [action]);
  startQueue(owner, before);
  assert.throws(() => startQueue(owner, completed));
  const answer = { key: before.actions[0].key, from: "offered", to: "declined", actor: "alice", revision: 0 };
  const token = previewAction(owner, answer);
  appendAction(owner, answer, token);
  startQueue(owner, completed);
  assert.throws(() => appendAction(owner, answer, token));
  const replay = startQueue(owner, before);
  assert.deepEqual(replay.actions.map(a => a.state), ["declined", "offered"]);
  assert.deepEqual(replay.actions[1].key, completed.actions[0].key);
});
