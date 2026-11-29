import test from "node:test";
import assert from "node:assert/strict";
import { createDashboardConnectionOwner } from "../dist/dashboard-client.js";
test("connection owner clears authority before close, drops late responses and survives switch/quit races", async () => {
  const children = [], states = [];
  const start = (options, receive, fail) => {
    let closed; const done = new Promise(resolve => closed = resolve);
    const child = { options, receive, fail, finish: closed, closes: 0, refresh() {}, readActivity() { return Promise.resolve({}); }, close() { child.closes++; return done; } };
    children.push(child); return child;
  };
  const owner = createDashboardConnectionOwner({ cwd: "/code", store: "/old", map: "/old.json" }, state => states.push(state), start);
  children[0].receive({ marker: "old" }); assert.equal(owner.state().snapshot.marker, "old");
  const oldSignal = owner.state().signal;
  const first = owner.change({ store: "/middle", map: "/middle.json" });
  assert.equal(owner.state().snapshot, undefined); assert.equal(oldSignal.aborted, true); assert.equal(children[0].closes, 1);
  children[0].receive({ marker: "late" }); children[0].fail("late failure");
  assert.equal(owner.state().snapshot, undefined); assert.equal(owner.state().failure, undefined);
  const second = owner.change({ store: "/new", map: "/new.json" });
  assert.equal(children.length, 1); children[0].finish(); await Promise.all([first, second]);
  assert.equal(children.length, 2); assert.equal(children[1].options.store, "/new");
  children[1].fail("new failure"); assert.equal(owner.state().snapshot, undefined); assert.equal(owner.state().failure, "new failure");
  children[1].receive({ marker: "new" }); assert.equal(owner.state().snapshot.marker, "new");
  const third = owner.change({ store: "/never" }); const closing = owner.close();
  children[1].finish(); await Promise.all([third, closing]); assert.equal(children.length, 2);
  children[1].receive({ marker: "after close" }); assert.equal(owner.state().snapshot, undefined);
});

test("connection owner starts a fresh actual collector with no retained old feature authority", async t => {
  const { EventEmitter } = await import("node:events"), childProcess = (await import("node:child_process")).default;
  const children = [];
  t.mock.method(childProcess, "fork", () => {
    const child = new EventEmitter(); child.connected = true; child.requests = [];
    child.send = request => child.requests.push(request); child.kill = () => { child.connected = false; child.emit("exit", 0); };
    children.push(child); return child;
  });
  const owner = createDashboardConnectionOwner({ cwd: "/code", store: "/old", map: "/old.json" }, () => {});
  t.after(() => owner.close());
  const initial = { version: 1, collectedAt: "old", repository: {}, features: [{ id: "local:old" }], tasks: [], sessions: [], assignments: [], attention: [], errors: [], sources: { "local:old": { collectedAt: "old", stale: false } } };
  const old = children[0]; old.emit("message", { version: 1, id: old.requests[0].id, snapshot: initial });
  assert.equal(owner.state().snapshot.features[0].id, "local:old");
  await owner.change({ store: "/new", map: "/new.json" });
  assert.equal(old.connected, false); assert.equal(children.length, 2); assert.equal(owner.state().snapshot, undefined);
  const current = children[1], request = current.requests[0];
  assert.equal(request.options.store, "/new"); assert.equal(request.options.map, "/new.json");
  old.emit("message", { version: 1, id: old.requests[0].id, snapshot: initial }); assert.equal(owner.state().snapshot, undefined);
  current.emit("message", { version: 1, id: request.id, snapshot: { ...initial, collectedAt: "new", features: [], sources: {}, errors: [{ source: "local:old", message: "missing", stale: false }] } });
  assert.deepEqual(owner.state().snapshot.features, []);
  await owner.close(); assert.equal(current.connected, false);
});

test("production owner waits for delayed child exit and blocks replacement on termination timeout", async t => {
  const { EventEmitter } = await import("node:events"), childProcess = (await import("node:child_process")).default;
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const children = [];
  t.mock.method(childProcess, "fork", () => {
    const child = new EventEmitter(); child.connected = true; child.requests = []; child.killCalls = 0;
    child.unrefs = 0; child.disconnects = 0; child.unref = () => { child.unrefs++; }; child.disconnect = () => { child.disconnects++; child.connected = false; };
    child.send = request => child.requests.push(request); child.kill = () => { child.killCalls++; return true; };
    children.push(child); return child;
  });
  const owner = createDashboardConnectionOwner({ cwd: "/code" }, () => {});
  const switching = owner.change({ store: "/new" }); await Promise.resolve();
  assert.equal(children[0].killCalls, 1); assert.equal(children.length, 1);
  children[0].emit("exit", 0); await switching; assert.equal(children.length, 2);
  const failed = owner.change({ store: "/never" }); t.mock.timers.tick(5000); await failed;
  assert.equal(children.length, 2); assert.match(owner.state().failure, /termination|exit/i);
  assert.equal(children[1].disconnects, 1); assert.equal(children[1].unrefs, 1);
  await assert.rejects(owner.close(), /termination|exit/i);
});
