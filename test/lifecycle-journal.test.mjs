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
