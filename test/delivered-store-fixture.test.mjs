import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync, existsSync } from "node:fs";
import { deliveredStoreFixture } from "./helpers/store-coordination-fixture.mjs";
import { git } from "./helpers/feature-fixture.mjs";
test("delivered Store copies isolate Git evidence and rebuild runtime paths", async t => {
  let originalRoot, originalHead;
  await t.test("first consumer changes its copy after the seed is captured", async t => {
    const f = await deliveredStoreFixture(t, ["api"]);
    originalRoot = f.storeRoot; originalHead = f.head();
    writeFileSync(join(f.roots.api, "consumer-only"), "private");
    git(f.roots.api, "add", "."); git(f.roots.api, "commit", "-m", "Consumer only");
    git(f.storeRoot, "config", "user.name", "Private consumer");
  });
  await t.test("next consumer starts from independent delivered evidence", async t => {
    const f = await deliveredStoreFixture(t, ["api"]);
    assert.notEqual(f.storeRoot, originalRoot);
    assert.equal(f.head(), originalHead);
    assert.equal(f.contract.context.planningRoot, f.storeRoot);
    assert.equal(existsSync(join(f.roots.api, "consumer-only")), false);
    assert.notEqual(git(f.storeRoot, "config", "user.name"), "Private consumer");
    assert.equal(f.c.snapshot().records.some(record => record.type === "completed"), true);
    assert.equal(git(f.roots.api, "rev-parse", "HEAD"), f.commits.api);
  });
});
