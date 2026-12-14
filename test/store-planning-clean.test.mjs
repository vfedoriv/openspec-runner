import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { storePlanningFixture, git } from "./helpers/store-planning-fixture.mjs";
import { assertStorePlanningClean } from "../dist/store-settings-guards.js";

test("planning cleanliness catches hidden edits and reads fresh committed content", t => {
  const f = storePlanningFixture(t), scope = "components/api/openspec";
  const path = `${scope}/changes/demo/tasks.md`;
  assertStorePlanningClean(f.storeRoot, scope);
  git(f.storeRoot, "update-index", "--assume-unchanged", path);
  writeFileSync(join(f.storeRoot, path), "Hidden edit\n");
  assert.throws(() => assertStorePlanningClean(f.storeRoot, scope), /committed/);
  git(f.storeRoot, "update-index", "--no-assume-unchanged", path);
  git(f.storeRoot, "add", path);
  git(f.storeRoot, "commit", "-m", "Updated planning");
  assertStorePlanningClean(f.storeRoot, scope);
});
