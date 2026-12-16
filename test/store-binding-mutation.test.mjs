import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../dist/system.js";
import { fixture } from "./helpers/store-binding.mjs";
import { editStoreBinding } from "../dist/store-bindings.js";
import { storeConnectionArguments } from "../dist/store-connections.js";

function scenario(t) {
  const f = fixture(t), mutations = [];
  const op = { kind: "bind", project: f.project, path: f.path };
  const read = f.execute;
  const execute = request => {
    const { cwd, args } = request;
    assert.equal(cwd, f.project);
    if (args[0] === "--version") return "2.4.0";
    if (args.includes("--help")) return "Usage: openspec store " + args[1] + " [options]" + (args[1] === "bind" ? " <path>" : "") + "\n--json";
    if (!["bind", "unbind"].includes(args[1])) return read(request);
    mutations.push(args);
    if (args[1] === "bind") f.bind();
    else rmSync(f.binding);
    return f.malformed ? "{}" : JSON.stringify({ project: f.project, path: f.path, status: [],
      ...(args[1] === "bind" ? { store: "team", binding: f.binding, changed: true } : { removed: true }) });
  };
  const edit = (token, operation = op) => editStoreBinding(operation, token, execute);
  return Object.assign(f, { mutations, op, edit, execute, unbind: { kind: "unbind", project: f.project } });
}

test("stale project evidence rejects a second bind before invoking OpenSpec", t => {
  const f = scenario(t);
  const preview = f.edit();
  appendFileSync(f.config, "# changed\n");
  assert.throws(() => f.edit(preview.token), /stale/);
  assert.equal(f.mutations.length, 0);
  const fresh = f.edit();
  assert.equal(f.edit(fresh.token).applied, true);
  assert.throws(() => f.edit(fresh.token), /bound|unbind/);
  assert.deepEqual(f.mutations, [["store", "bind", f.path, "--json"]]);
  const removal = f.edit(undefined, f.unbind);
  appendFileSync(f.binding, "\n");
  assert.throws(() => f.edit(removal.token, f.unbind), /stale/);
  f.malformed = true;
  const uncertain = f.edit(f.edit(undefined, f.unbind).token, f.unbind);
  assert.equal(uncertain.partialEffects, true);
  assert.equal(uncertain.applied, false);
  assert.equal(existsSync(join(f.path, ".openspec-store/store.yaml")), true);
  assert.equal(f.mutations.length, 2);
});

test("dirty changes, missing targets, active clone leases and invalid operations fail closed", t => {
  const f = scenario(t);
  assert.throws(() => storeConnectionArguments({ ...f.op, force: true }));
  assert.throws(() => f.edit(undefined, { ...f.op, path: f.registered }), /registered/);
  const dirty = join(f.path, "draft");
  writeFileSync(dirty, "one");
  const preview = f.edit();
  assert.match(JSON.stringify(preview.before), /draft/);
  writeFileSync(dirty, "two");
  assert.throws(() => f.edit(preview.token), /stale/);
  const owner = "refs/openspec-runner/store-owners/" + "a".repeat(64);
  const head = git(f.path, "rev-parse", "HEAD");
  git(f.project, "fetch", f.path, head);
  git(f.project, "update-ref", owner, head);
  assert.throws(() => f.edit(), /owner|active/i);
  assert.equal(git(f.project, "rev-parse", owner), head);
  git(f.project, "update-ref", "-d", owner);
  rmSync(f.path, { recursive: true });
  assert.throws(() => f.edit(preview.token));
  assert.equal(f.mutations.length, 0);
});

test("both dedicated command contracts are required", t => {
  const f = scenario(t);
  for (const bad of ["--version", "bind", "unbind"]) {
    assert.throws(() => editStoreBinding(f.op, undefined, r => r.args.includes(bad) ? "2.3.0" : f.execute(r)), /2.4|capability/);
  }
});

test("concurrent confirmation cannot invoke a second mutation under the same clone lock", t => {
  const f = scenario(t);
  const { token } = f.edit();
  let blocked = false;
  const result = editStoreBinding(f.op, token, r => {
    if (r.args[1] === "bind" && r.args.includes("--json")) {
      assert.throws(() => f.edit(token), /lock/i);
      blocked = true;
    }
    return f.execute(r);
  });
  assert.equal(blocked, true);
  assert.equal(result.applied, true);
  assert.equal(f.mutations.length, 1);
});
