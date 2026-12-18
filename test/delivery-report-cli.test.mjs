import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { delegatedContextTest } from "./helpers/native-support.mjs";
import { integratedFixture, completed } from "./helpers/delivery-fixture.mjs";
import { git } from "./helpers/feature-fixture.mjs";
import * as store from "../dist/summary-store.js";
import { resolveSummary } from "../dist/summary-service.js";
import { deliveryReportDigest } from "../dist/delivery-report.js";

const cli = fileURLToPath(new URL("../bin/openspec-runner.js", import.meta.url));
const run = (f, ...args) => execFileSync(process.execPath, [cli, ...(f.map ?
  ["coordination", "summary", "feature", "--store", f.storeRoot, "--map", f.map] : ["summary", "demo"]),
  "--delivery-report", ...args], { cwd: f.root, encoding: "utf8", stdio: "pipe" });

test("repeated exports are stable and exclude command values and host paths", t => {
  const f = integratedFixture(t);
  const state = f.r.read("demo");
  state.attempts[0].report.verification = ["https://secret@example.test " + f.root + "\x1b[31m --token=secret"];
  f.r.save(state);
  const first = JSON.parse(run(f, "--json"));
  assert.deepEqual(JSON.parse(run(f, "--json")), first);
  const directory = join(f.dir, "report");
  const repeated = JSON.parse(run(f, "--export", directory, "--json"));
  assert.equal(first.digest, repeated.digest);
  const markdown = readFileSync(join(directory, "delivery.md"), "utf8");
  assert.equal(markdown, run(f));
  assert.match(markdown, /Coverage gaps/);
  assert.match(markdown, /Reference index/);
  assert.deepEqual(JSON.parse(readFileSync(join(directory, "delivery.json"))), first);
  for (const file of ["delivery.md", "delivery.json", "provenance.json"]) {
    const text = readFileSync(join(directory, file), "utf8");
    assert.ok(!text.includes(f.root) && !text.includes("secret"));
  }
  assert.throws(() => run(f, "--export", directory), /exists/);
  assert.throws(() => run(f, "--refresh"), /exclusive/);
  const target = join(f.dir, "new");
  assert.throws(() => store.exportDeliveryReport({ report: first, directory: target, currentSource: () => "changed" }), /stale/);
  assert.ok(!existsSync(target));
  assert.throws(() => deliveryReportDigest({ ...first, references: first.references.concat(first.references[0]) }), /Duplicate/);
  symlinkSync(directory, target, "junction");
  assert.throws(() => run(f, "--export", join(target, "child")), /symlink|redirect/i);
});

delegatedContextTest("later archive delivery changes the report independently of the saved narrative", async t => {
  const f = await completed(t);
  const scope = { componentIds: ["api"], includeStore: false };
  let p = f.c.archivePreview({ scope });
  f.c.approveArchive({ scope, token: p.token, approvedBy: "user", expectedHead: p.head, id: "archive-approval", operationId: "op-archive-approval" });
  p = f.c.archivePreview({ scope });
  f.c.prepareArchive({ scope, token: p.token, expectedHead: p.head, id: "archive", operationId: "op-archive" });
  const prepared = JSON.parse(run(f, "--json"));
  assert.match(run(f), /archive-prepared/);
  const selected = resolveSummary({ cwd: f.root, featureId: "feature", store: f.storeRoot, map: f.map });
  store.saveSummary(selected);
  const sections = Object.fromEntries(["problem", "behavior", "implementation", "verification", "limitations", "delivery"].map(k => [k, []]));
  const old = store.publishNarrative({ ...selected, currentSource: () => selected.bundle.digest,
    narrative: { version: 1, sourceDigest: selected.bundle.digest, sections } });
  const bytes = readFileSync(old.paths.narrative, "utf8");
  const event = f.c.snapshot().records.find(r => r.type === "archive-prepared");
  git(f.root, "checkout", "--detach");
  git(f.root, "branch", "-f", "main", event.commit);
  const input = { preparedEventId: event.id, deliveryCommit: event.commit };
  p = f.c.archiveDeliveryPreview(input);
  f.c.recordArchiveDelivery({ ...input, token: p.token, expectedHead: p.head, id: "delivered", operationId: "op-delivered" });
  const delivered = JSON.parse(run(f, "--json"));
  assert.notEqual(delivered.digest, prepared.digest);
  const stage = delivered.rows.find(r => r.claim === "archive-delivered");
  for (const id of ["archive-approval", event.id, "delivered"]) {
    assert.ok(delivered.references.some(r => r.recordId === id && stage.refs.includes(r.id)), id);
  }
  assert.match(run(f), /archive-delivered/);
  assert.equal(old.sourceDigest, prepared.summaryDigest);
  assert.equal(readFileSync(old.paths.narrative, "utf8"), bytes);
  for (const row of delivered.rows) for (const id of row.refs) assert.ok(delivered.references.some(r => r.id === id));
});
