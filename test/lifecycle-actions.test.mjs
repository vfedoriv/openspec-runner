import test from "node:test";
import assert from "node:assert/strict";
import { buildQueue, pending, transition } from "../dist/lifecycle-actions.js";

const first = { id: "first", title: "Check", mode: "suggest", instructions: "Check tracker" };
const second = { ...first, id: "second", mode: "auto" };
const queue = buildQueue("scope", "session", "before", [first, second, first]);
function move(q, to, extra = {}) {
  const { key, state } = pending(q);
  return transition(q, { key, from: state, to, revision: q.revision, actor: "alice", ...extra });
}

test("an interrupted claim cannot be repeated by a retry", () => {
  const ready = move(queue, "ready");
  const claimed = move(ready, "claimed");
  const uncertain = move(claimed, "uncertain");
  assert.deepEqual([queue, ready, claimed, uncertain].map(q => pending(q).state), ["offered", "ready", "claimed", "uncertain"]);
  assert.throws(() => move(uncertain, "claimed"), /recover/);
  assert.notEqual(queue.actions[0].key.index, queue.actions[2].key.index);
  assert.equal(pending(move(queue, "declined")).action.id, "second");
  assert.throws(() => move(uncertain, "ready"));
  assert.equal(move(uncertain, "ready", { evidence: "issue-5", reason: "absent" }).revision, 4);
  assert.throws(() => move(claimed, "done", { actor: "bob", evidence: "issue-5" }));
  const failed = move(claimed, "failed", { evidence: "issue-5" });
  assert.throws(() => move(failed, "skipped", { evidence: "issue-5" }));
  assert.equal(pending(move(failed, "skipped", { evidence: "issue-5", reason: "optional" })).action.id, "second");
});

test("consent is specific to one position and revision", () => {
  assert.throws(() => move(queue, "claimed"));
  assert.throws(() => move(queue, "ready", { key: queue.actions[2].key }));
  assert.throws(() => move(queue, "ready", { revision: 1 }));
  assert.throws(() => buildQueue("scope", "session", "before", [{ ...first, mode: "unknown" }]));
});
