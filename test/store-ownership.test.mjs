import { join } from "node:path";
import { existsSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { storePlanningFixture, git } from "./helpers/store-planning-fixture.mjs";
import { pinStorePlan } from "../dist/planning-source.js";
import { resolveExecutionContext } from "../dist/execution-context.js";
import { assertStoreOwnership, releaseStoreOwnership, withStoreOwnership } from "../dist/store-ownership.js";

test("Store code-clone ownership survives reflog maintenance and releases idle leases", t => {
  const f = storePlanningFixture(t), source = pinStorePlan(f.input());
  const context = resolveExecutionContext({ implementationRoot: f.code, change: "demo",
    store: { storeRoot: f.storeRoot, featureId: "feature", componentId: "api", assignmentId: "assignment", source } });
  withStoreOwnership(context, git(f.code, "rev-parse", "HEAD"), () => {});
  assertStoreOwnership(context);
  git(f.code, "reflog", "expire", "--expire=now", "--all");
  assertStoreOwnership(context);
  releaseStoreOwnership(context);
  assert.throws(() => assertStoreOwnership(context), /ownership/i);
});

test("two planning checkouts cannot transfer a running execution lease", t => {
  const f = storePlanningFixture(t), source = pinStorePlan(f.input());
  const other = join(f.dir, "other"), linked = join(f.dir, "linked");
  git(f.storeRoot, "worktree", "add", "--detach", other);
  git(f.code, "worktree", "add", "--detach", linked);
  const context = (implementationRoot, storeRoot) => resolveExecutionContext({ implementationRoot, change: "demo",
    store: { storeRoot, featureId: "feature", componentId: "api", assignmentId: "assignment", source } });
  const first = context(f.code, f.storeRoot), second = context(linked, other);
  assert.notEqual(first.store.storeRoot, second.store.storeRoot);
  assert.equal(first.implementation.common, second.implementation.common);
  const head = git(f.code, "rev-parse", "HEAD");
  withStoreOwnership(first, head, () => {});
  let allowed = false;
  assert.throws(() => withStoreOwnership(second, head, () => { allowed = true; }), /another Store/);
  assert.equal(allowed, false);
  assertStoreOwnership(first);
  for (const root of [linked, f.code]) assert.equal(existsSync(join(root, "openspec")), false);
  releaseStoreOwnership(first);
});
