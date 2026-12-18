import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectChangeSignals } from "../dist/conflict-sources.js";
import { compareSignals } from "../dist/change-conflicts.js";

test("explicit overlaps exclude unrelated repositories and fenced examples", t => {
  const root = mkdtempSync(join(tmpdir(), "signals-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function fixture(name, body, repo = "one", capability = "api") {
    const dir = join(root, "openspec/changes", name, "specs", capability);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "spec.md"), body);
    return collectChangeSignals(root, name, repo);
  }
  const body = "### Requirement: API  access\nComponent: auth\n`src/User.ts` `db/migrations/001_user.sql`";
  const target = fixture("demo", body);
  const scan = peer => compareSignals(target, [peer]).matches;
  const matches = scan(fixture("peer", body.replace("  ", " ")));
  assert.deepEqual(new Set(matches.map(m => m.signal)),
    new Set(["requirement","capability","component","path","migration"]));
  assert.equal(scan(fixture("unrelated", body, "two")).length, 0);
  assert.equal(scan(fixture("fenced", "~~~md\n" + body + "\n~~~", "one", "other")).length, 0);
  assert.ok(matches.every(m => m.refs.length >= 2));
  assert.equal(scan(fixture("quoted", "> ~~~md\n> `src/User.ts`\n> ~~~", "one", "other")).length, 0);
  const wider = scan(fixture("wide", "`db/migrations/1_more.sql` `src/user.ts` `../src/User.ts`", "one", "other"));
  assert.deepEqual(wider.map(m => m.strength), ["possible"]);
});
