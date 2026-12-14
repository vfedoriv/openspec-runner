import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, unlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setImmediate as nextTurn } from "node:timers/promises";
import { waitForClaudeObservation } from "./helpers/claude-fixture-sync.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "claude-fixture-sync-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const statePath = join(dir, "state.json"), lockPath = join(dir, "lock.json");
  const entry = { id: "attempt", agent: "claude", path: dir, role: "review", phase: "manual", expectedSession: "reserved", worker: { pid: 123, token: "worker" } };
  const save = () => writeFileSync(statePath, JSON.stringify(entry));
  save();
  const options = { read: () => JSON.parse(readFileSync(statePath, "utf8")), lockPath, attemptId: "attempt", session: "reserved", role: "review", cwd: dir, workerPid: 123 };
  return { entry, save, options, lockPath };
}

test("synthetic Claude begin joins observed identity and observer lock release exactly once", async t => {
  const f = fixture(t);
  writeFileSync(f.lockPath, JSON.stringify({ pid: process.pid }));
  let begins = 0;
  const pending = waitForClaudeObservation(f.options).then(() => { begins++; });
  await nextTurn();
  assert.equal(begins, 0, "reserved session intent is not an observation acknowledgment");
  f.entry.observedSession = "reserved"; f.save();
  await nextTurn();
  assert.equal(begins, 0, "matching observation also requires confirmed identity");
  f.entry.identityConfirmed = true; f.save();
  await nextTurn();
  assert.equal(begins, 0, "persisted acknowledgment must join the observer lock release");
  unlinkSync(f.lockPath);
  await pending;
  assert.equal(begins, 1);
});

test("synthetic Claude acknowledgment rejects another session or current worker", async t => {
  const f = fixture(t);
  f.entry.observedSession = "other"; f.entry.identityConfirmed = true; f.save();
  await assert.rejects(waitForClaudeObservation(f.options), /binding mismatch.*"observedSession":"other"/);
  f.entry.observedSession = "reserved"; f.entry.worker.pid = 456; f.save();
  await assert.rejects(waitForClaudeObservation(f.options), /binding mismatch.*"pid":456/);
});

test("synthetic Claude deadline describes the confirmed session and unreleased observer lock", async t => {
  const f = fixture(t);
  f.entry.observedSession = "reserved"; f.entry.identityConfirmed = true; f.save();
  writeFileSync(f.lockPath, JSON.stringify({ pid: process.pid }));
  await assert.rejects(waitForClaudeObservation({ ...f.options, timeoutMs: 20 }), /deadline expired.*"observedSession":"reserved".*"locked":true/);
});
