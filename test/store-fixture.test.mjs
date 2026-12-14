import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { storePlanningFixture, git } from "./helpers/store-planning-fixture.mjs";
test("Store fixture seeds preserve independent refs config index and working files", t => {
  const first = storePlanningFixture(t);
  writeFileSync(join(first.code, "private.txt"), "first");
  git(first.code, "add", ".");
  git(first.code, "commit", "-m", "Private mutation");
  git(first.code, "config", "openspec-runner.repository", "private");
  first.write("components/api/guidance.md", "changed");
  const second = storePlanningFixture(t);
  assert.equal(existsSync(join(second.code, "private.txt")), false);
  assert.notEqual(git(first.code, "rev-parse", "HEAD"), git(second.code, "rev-parse", "HEAD"));
  assert.equal(git(second.code, "status", "--porcelain"), "");
  assert.match(readFileSync(join(second.storeRoot, "components/api/guidance.md"), "utf8"), /Rules/);
  assert.doesNotMatch(readFileSync(join(second.code, ".git/config"), "utf8"), /private/);
});
