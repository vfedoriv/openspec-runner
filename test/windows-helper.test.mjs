import test from "node:test";
import assert from "node:assert/strict";
import { windowsHelper } from "../dist/windows-helper.js";
test("persistent Windows helper refreshes observations and survives rejected requests", { skip: process.platform !== "win32" }, () => {
  const self = () => windowsHelper({ operation: "processes", pid: process.pid });
  const first = self();
  assert.equal(first.length, 1);
  assert.equal(first[0].pid, process.pid);
  assert.throws(() => windowsHelper({ operation: "verify", sid: "wrong-identity" }), /identity/);
  assert.deepEqual(self(), first);
  assert.deepEqual(windowsHelper({ operation: "processes", pid: 2147483647 }), []);
});
