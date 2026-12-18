import { collectDeliveryReport } from "../dist/delivery-report.js";
import { delegatedContextTest as test } from "./helpers/native-support.mjs";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { coordinationFixture } from "./helpers/coordination-fixture.mjs";
import { git } from "./helpers/feature-fixture.mjs";
import { collectSharedSummary, collectComponentSummary } from "../dist/summary-shared.js";

import { completed } from "./helpers/delivery-fixture.mjs";

test("shared summary binds completed merged tuple without local worker runtime", async t => {
  const f = (await completed(t));
  const before = git(f.storeRoot, "rev-parse", "HEAD");
  const bundle = collectSharedSummary({ cwd: f.root, featureId: "feature", store: f.storeRoot, map: f.map });
  assert.equal(bundle.evidence.lifecycle, "shared-completed");
  const report = collectDeliveryReport({ cwd: f.root, featureId: "feature", store: f.storeRoot, map: f.map });
  for (const id of ["receipt", "accept", "merge", "complete", "final-review"]) assert.ok(report.references.some(r => r.recordId === id), id);
  assert.deepEqual(bundle.evidence.source.tuple, { api: f.a.base });
  assert.equal(bundle.evidence.source.completionEventId, "complete");
  assert.ok(bundle.evidence.gaps.some(x => /local/i.test(x)));
  assert.ok(bundle.evidence.facts.some(x => x.category === "intent"));
  assert.equal(git(f.storeRoot, "rev-parse", "HEAD"), before);
  assert.ok(bundle.evidence.facts.some(x => x.category === "delivery" && /pending/i.test(x.text)));
});

test("shared archive facts reference the revision that contains them", async t => {
  const f = (await completed(t));
  const scope = { componentIds: ["api"], includeStore: false };
  let p = f.c.archivePreview({ scope });
  f.c.approveArchive({ scope, token: p.token, approvedBy: "user", expectedHead: p.head, id: "archive-approval", operationId: "op-archive-approval" });
  p = f.c.archivePreview({ scope });
  f.c.prepareArchive({ scope, token: p.token, expectedHead: p.head, id: "archive", operationId: "op-archive" });
  const bundle = collectSharedSummary({ cwd: f.root, featureId: "feature", store: f.storeRoot, map: f.map });
  assert.equal(bundle.evidence.source.storeRevision, git(f.storeRoot, "rev-parse", "HEAD"));
  const archive = f.c.snapshot().records.find(r => r.type === "archive-prepared");
  assert.ok(archive);
  assert.ok(bundle.evidence.references.some(r => r.recordId === archive.id));
});

test("incomplete shared feature cannot produce a completion summary", t => {
  const f = coordinationFixture(t);
  const map = join(f.dir, "map.json"); writeFileSync(map, JSON.stringify(f.c.repositories));
  assert.throws(() => collectSharedSummary({ cwd: f.root, featureId: "feature", store: f.storeRoot, map }), /complet/i);
});

test("independent Store clone reconstructs the same evidence and renewed authority invalidates completion", async t => {
  const f = (await completed(t));
  const original = collectSharedSummary({ cwd: f.root, featureId: "feature", store: f.storeRoot, map: f.map });
  const clone = join(f.dir, "independent-store"); git(f.dir, "clone", "--local", f.storeRoot, clone);
  git(clone, "config", "openspec-runner.repository", "contracts");
  const map = join(f.dir, "clone-map.json"); writeFileSync(map, JSON.stringify({ ...f.c.repositories, contracts: clone }));
  const reconstructed = collectSharedSummary({ cwd: f.root, featureId: "feature", store: clone, map });
  assert.equal(reconstructed.digest, original.digest);
  (await f.approve("renewed"));
  assert.throws(() => collectSharedSummary({ cwd: f.root, featureId: "feature", store: f.storeRoot, map: f.map }), /complet/i);
});

test("component summary validates receipt bytes rather than trusting runtime record", async t => {
  const f = coordinationFixture(t);
  const { component, input } = (await f.imported());
  const p = await component.inspect(input);
  await component.import({ ...input, token: p.token });
  const directory = join(component.repo.stateDir, "submissions");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "forged.json"), JSON.stringify({ record: {
    assignmentId: "assignment", outcome: "completed", result: { commit: "forged" }, verification: [] }, bytes: "{}" }));
  assert.throws(() => collectComponentSummary({ cwd: f.root, change: "demo" }), /record|submission|identity|version/i);
  const a = component.readBinding({ change: "demo" }).assignment;
  for (const [id, day] of [["receipt-a", "28"], ["receipt-b", "29"]]) {
    const record = { version: 1, kind: "submission", featureId: "feature", id, operationId: `op-${id}`, createdAt: `2026-10-${day}T12:00:00Z`,
      assignmentId: a.id, owner: a.owner, repository: a.repository, change: a.change, outcome: "completed", base: a.base,
      planFingerprint: a.planFingerprint, contractFingerprint: a.contract.fingerprint, result: { branch: "main", commit: a.base },
      tasks: [{ id: "1.1", completed: true }], review: { commit: a.base, findings: [] }, verification: [] };
    writeFileSync(join(directory, `${id}.json`), JSON.stringify({ record, bytes: JSON.stringify(record) }));
  }
  // An unrelated malformed file must not block this subject.
  writeFileSync(join(directory, "forged.json"), JSON.stringify({ record: { assignmentId: "other" }, bytes: "{}" }));
  const exact = collectComponentSummary({ cwd: f.root, change: "demo", submissionId: "receipt-a" });
  assert.ok(exact.evidence.references.some(r => r.recordId === "receipt-a"));
  const current = collectComponentSummary({ cwd: f.root, change: "demo" });
  const report = collectDeliveryReport({ cwd: f.root, change: "demo" });
  assert.ok(report.references.some(r => r.recordId === "receipt-b"));
  assert.ok(!JSON.stringify(report).includes("receipt-a"));
  assert.ok(current.evidence.references.some(r => r.recordId === "receipt-b"));
  assert.ok(current.evidence.facts.some(f => f.category === "work"));
  assert.ok(current.evidence.facts.some(f => f.category === "review"));
});
