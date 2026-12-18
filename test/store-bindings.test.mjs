import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { git } from "../dist/system.js";
import { fixture } from "./helpers/store-binding.mjs";
import { inspectBinding } from "../dist/store-bindings.js";

test("the selected checkout is checked independently of registration", t => {
  const f = fixture(t);
  const unbound = inspectBinding(f.project, f.execute);
  assert.equal(unbound.code, "store_checkout_unbound");
  assert.equal(unbound.path, undefined);
  assert.equal(unbound.fix, "Bind");
  f.bind();
  const bound = inspectBinding(f.project, f.execute);
  assert.equal(bound.path, f.path);
  assert.match(bound.identity, /^[a-f0-9]{64}$/);
  rmSync(f.binding);
  for (const pointer of ["team", "{id: team}", "{id: team, checkout: shared}"]) {
    writeFileSync(f.config, "store: " + pointer);
    const reference = inspectBinding(f.project, r => r.args[0] === "store" ? f.execute(r) :
      JSON.stringify({ root: { source: "declared", path: f.registered, store_id: "team" }, status: [] }));
    assert.equal(reference.path, f.registered);
  }
});

test("inspection refuses redirects, missing registration, invalid metadata and unsupported modes", t => {
  const f = fixture(t);
  f.bind();
  const inspect = () => inspectBinding(f.project, f.execute);
  assert.throws(() => inspectBinding(f.project, r => r.args[0] === "store" ? '{"stores":[]}' : f.execute(r)), /regist/i);
  f.bind(f.registered);
  assert.throws(inspect, /binding|checkout/i);
  f.bind();
  rmSync(f.path, { recursive: true });
  assert.throws(inspect);
  git(f.registered, "worktree", "add", "--detach", f.path);
  assert.equal(inspect().path, f.path);
  writeFileSync(join(f.path, ".openspec-store/store.yaml"), "version: 1\nid: other");
  assert.throws(inspect, /metadata/i);
  writeFileSync(f.config, "store: {id: team, checkout: other}");
  assert.throws(inspect, /checkout/i);
});
