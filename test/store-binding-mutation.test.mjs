import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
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

test("conflicting origins cannot impersonate a registered Store with copied metadata", t => {
  const f = scenario(t);
  git(f.registered, "remote", "add", "origin", "https://example.invalid/contracts");
  assert.equal(f.edit().before.target.location.path, f.path);
  git(f.path, "remote", "set-url", "origin", "https://example.invalid/unrelated");
  assert.throws(() => f.edit(), /repository identity/);
  git(f.path, "remote", "set-url", "origin", "https://example.invalid/contracts");
  assert.equal(f.edit().before.target.location.path, f.path);
  git(f.registered, "config", "openspec-runner.repository", "contracts");
  git(f.path, "config", "openspec-runner.repository", "other");
  assert.throws(() => f.edit(), /repository identity/);
});

test("ambient Git redirection cannot substitute an idle planning clone", t => {
  const f = scenario(t);
  const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE };
  try {
    process.env.GIT_DIR = join(f.registered, ".git");
    process.env.GIT_WORK_TREE = f.registered;
    assert.throws(() => f.edit(), /Git redirection/);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("replacement at the same path and HEAD invalidates an outstanding preview", t => {
  const f = scenario(t);
  const { token } = f.edit();
  renameSync(f.path, join(f.root, "preserved"));
  git(f.root, "clone", f.registered, f.path);
  assert.throws(() => f.edit(token), /stale/);
  assert.equal(f.mutations.length, 0);
});

test("a success payload without a binding is uncertain and never retried", t => {
  const f = scenario(t);
  const result = editStoreBinding(f.op, f.edit().token, request => {
    const output = f.execute(request);
    if (request.args[1] === "bind" && request.args.includes("--json")) rmSync(f.binding);
    return output;
  });
  assert.equal(result.partialEffects, true);
  assert.equal(result.applied, false);
  assert.equal(f.mutations.length, 1);
});
