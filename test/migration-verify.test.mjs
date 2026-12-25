import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { migrationFixture } from "./helpers/migration-fixture.mjs";
import { encodeReceipt } from "../dist/migration-evidence.js";
import { prepareCleanup } from "../dist/migration-cleanup.js";
import { prepareImport } from "../dist/migration-plan.js";
import { resolveScope, resolveSelectionScope } from "../dist/migration-selection.js";
import { verifyImport, verifyTree, verifiedInventory } from "../dist/migration-verify.js";
import { openIntent } from "../dist/migration-journal.js";
import { stableDigest } from "../dist/coordination-state.js";

test("restoring edited receipts does not restore trust", t => {
  const f = migrationFixture(t, ["pkg"]);
  const ref = f.seedImport();
  f.deliver(f.store, ref);
  const key = "runner/migrations/" + f.lookup.id + "/import.json";
  const bytes = readFileSync(join(f.store, key));
  f.commit(f.store, { [key]: "{}" });
  f.commit(f.store, { [key]: bytes });
  assert.ok(verifyImport(f.lookup).findings.some(x => x.code === "receipt_rewritten"));
});

test("independent replay and the read-only inventory agree on pinned source evidence", t => {
  const f = migrationFixture(t, ["pkg"]);
  f.commit(f.roots.pkg, {
    "openspec/changes/read-only/tasks.md": "# Tasks\n\n- [x] Preserve the first state\n- [ ] Keep the second state\n",
  });
  const first = prepareImport(f.input);
  const second = prepareImport(f.input);
  assert.deepEqual(first.evidence.inventories, second.evidence.inventories);

  const ref = f.seedImport();
  f.deliver(f.store, ref);
  const proof = verifyImport(f.lookup);
  assert.deepEqual(proof.verifiedComponentIds, ["pkg"]);
  const view = verifiedInventory(proof, proofStore(f));
  assert.deepEqual(view.components.map(x => x.id), ["pkg"]);
  assert.equal(view.version, 1);
  assert.deepEqual(view.components[0].capabilities, ["pkg"]);
  assert.deepEqual(view.components[0].changes, [{ id: "read-only", state: "active" }]);
  assert.deepEqual(view.components[0].taskSummaries[0], {
    changeId: "read-only", path: "changes/read-only/tasks.md", total: 2, complete: 1, incomplete: 1,
    tasks: [{ index: 1, complete: true }, { index: 2, complete: false }],
  });
  assert.ok(view.components[0].files.some(item => item.path === "specs/pkg.md"));
  assert.ok(!JSON.stringify(view).includes(f.dir));
  assert.throws(() => verifiedInventory({ ...proof, verifiedComponentIds: [] }, proofStore(f)));
  assert.throws(() => verifiedInventory({ ...proof, receipt: { ...proof.receipt, storeId: "tampered" } }, proofStore(f)));
});

test("candidate and delivered proofs survive a squash and a partial checkout", t => {
  const f = migrationFixture(t, ["docs", "pkg"]);
  const ref = f.seedImport();
  const candidate = verifyImport({ ...f.lookup, candidate: true });
  assert.deepEqual(candidate.verifiedComponentIds, ["docs", "pkg"]);
  f.git(f.store, "update-ref", ref, f.git(f.store, "rev-parse", "HEAD"));
  assert.throws(() => verifyImport({ ...f.lookup, candidate: true }), /receipt/i);
  f.git(f.store, "update-ref", ref, candidate.revision);
  assert.deepEqual(verifyImport({ ...f.lookup, candidate: true }).verifiedComponentIds, ["docs", "pkg"]);
  assert.throws(() => verifyImport(f.lookup), /not delivered/i);

  f.deliver(f.store, ref, "squash");
  f.git(f.store, "branch", "ordinary-work");
  assert.deepEqual(verifyImport(f.lookup).verifiedComponentIds, ["docs", "pkg"]);
  const map = JSON.parse(readFileSync(f.mapPath, "utf8"));
  delete map[f.selection.components.docs.repository];
  writeFileSync(f.mapPath, JSON.stringify(map, null, 2) + "\n");
  const scoped = verifyImport({ ...f.lookup, component: "pkg" });
  assert.deepEqual(scoped.verifiedComponentIds, ["pkg"]);
  const scope = resolveSelectionScope(f.input, scoped.receipt && {
    version: 1,
    id: scoped.receipt.migrationId,
    store: { id: scoped.receipt.storeId, repository: scoped.receipt.storeRepository, branch: scoped.receipt.storeBranch },
    components: scoped.receipt.components,
  }, ["pkg"]);
  assert.deepEqual(verifyTree(scope, f.git(f.store, "rev-parse", "HEAD"), "delivered", "pkg").verifiedComponentIds, ["pkg"]);
});

test("different receipts on other branches remain conflicting or ambiguous", t => {
  const f = migrationFixture(t, ["pkg"]);
  f.importAndDeliver();
  const path = `runner/migrations/${f.lookup.id}/import.json`;
  const receipt = JSON.parse(readFileSync(join(f.store, path), "utf8"));
  f.git(f.store, "branch", "conflicting-copy");
  f.rewriteRef("refs/heads/conflicting-copy", {
    [path]: encodeReceipt({ ...receipt, storeId: "another-store" }),
  });
  assert.throws(() => verifyImport(f.lookup), /conflicting.*branch/i);
  f.rewriteRef("refs/heads/conflicting-copy", {
    [path]: encodeReceipt({ ...receipt, storeBranch: "conflicting-copy" }),
  });
  assert.throws(() => verifyImport(f.lookup), /ambiguous.*branches/i);
});

test("a later import candidate permits verification and cleanup of a pending earlier component", t => {
  const f = migrationFixture(t, ["alpha", "beta"]);
  const components = { ...f.selection.components };
  f.selection.components = { alpha: components.alpha };
  writeFileSync(f.file, JSON.stringify(f.selection));
  f.importAndDeliver();
  f.selection.id = "later-group";
  f.selection.components = { beta: components.beta };
  writeFileSync(f.file, JSON.stringify(f.selection));
  const ref = f.seedImport();
  assert.equal(ref, "refs/heads/migration/later-group/import");
  assert.deepEqual(verifyImport(f.lookup).verifiedComponentIds, ["alpha"]);
  const cleanup = prepareCleanup({ ...f.lookup, component: "alpha" });
  assert.ok(cleanup.token);
  assert.ok(cleanup.candidate);
  assert.ok(!cleanup.findings.some(item => item.severity === "blocker"));
});

test("an undelivered candidate is not a delivered proof while historical branch pins remain verifiable", t => {
  const f = migrationFixture(t, ["pkg"]);
  const ref = f.seedImport();
  const candidate = verifyImport({ ...f.lookup, candidate: true });
  const scope = resolveSelectionScope(f.input, f.selection);
  assert.throws(() => verifyTree(scope, candidate.revision, "delivered"), /selected Store branch first-parent history/i);
  assert.throws(() => verifyTree(scope, "0".repeat(40), "delivered"));
  assert.throws(() => verifiedInventory(candidate, proofStore(f)), /delivered revision/i);

  f.deliver(f.store, ref);
  const delivered = f.git(f.store, "rev-parse", "HEAD");
  f.commit(f.store, { "unrelated-after-import.txt": "An unrelated later Store edit.\n" });
  const laterScope = resolveSelectionScope(f.input, f.selection);
  const historical = verifyTree(laterScope, delivered, "delivered");
  assert.deepEqual(historical.verifiedComponentIds, ["pkg"]);
  assert.equal(verifiedInventory(historical, proofStore(f)).storeRevision, delivered);
});

test("rebased delivery permits unrelated Store changes outside the imported scope", t => {
  const f = migrationFixture(t, ["pkg"]);
  const ref = f.seedImport();
  f.commit(f.store, { "unrelated-before-import.txt": "Existing Store work.\n" });
  const newParent = f.git(f.store, "rev-parse", "HEAD");
  f.rebaseRef(ref, newParent);
  f.deliver(f.store, ref);
  const proof = verifyImport(f.lookup);
  assert.deepEqual(proof.verifiedComponentIds, ["pkg"]);
  assert.ok(!proof.findings.some(item => item.severity === "blocker"));
});

test("fresh clones verify delivered Git evidence without local journals", t => {
  const f = migrationFixture(t, ["pkg"]);
  const ref = f.seedImport();
  f.deliver(f.store, ref);

  const freshStore = join(f.dir, "fresh store clone");
  const freshSource = join(f.dir, "fresh source clone");
  execFileSync("git", ["clone", "--no-hardlinks", f.store, freshStore], { stdio: "pipe", windowsHide: true });
  execFileSync("git", ["clone", "--no-hardlinks", f.roots.pkg, freshSource], { stdio: "pipe", windowsHide: true });
  f.git(freshStore, "config", "openspec-runner.repository", f.selection.store.repository);
  f.git(freshSource, "config", "openspec-runner.repository", f.selection.components.pkg.repository);
  const freshMap = join(f.dir, "fresh repositories.json");
  writeFileSync(freshMap, JSON.stringify({
    [f.selection.store.repository]: relative(f.dir, freshStore),
    [f.selection.components.pkg.repository]: relative(f.dir, freshSource),
  }, null, 2) + "\n");
  const proof = verifyImport({ store: freshStore, map: freshMap, id: f.selection.id });
  assert.deepEqual(proof.verifiedComponentIds, ["pkg"]);
  assert.deepEqual(verifiedInventory(proof, proofStore({ ...f, store: freshStore })).components.map(item => item.id), ["pkg"]);
});

test("local journals must match the portable receipt and reproduced operation", t => {
  const f = migrationFixture(t, ["pkg"]);
  const candidate = prepareImport(f.input).candidate;
  const ref = f.seedImport();
  const identity = { name: f.metadata.name, email: f.metadata.email, timestamp: f.metadata.date };
  const journal = openIntent(resolveScope(f.input).store, candidate, {
    author: identity, committer: identity, message: "Import managed Store projects",
  });
  f.deliver(f.store, ref);

  const verified = verifyImport(f.lookup);
  assert.deepEqual(verified.verifiedComponentIds, ["pkg"], JSON.stringify(verified.findings));
  assert.ok(!verified.findings.some(item => item.code.startsWith("local_journal_")));

  const path = join(journal.target.common, "openspec-runner", "migrations", journal.id, `${journal.operationId}.json`);
  const record = JSON.parse(readFileSync(path, "utf8"));
  record.receiptDigest = "f".repeat(64);
  const { digest, ...body } = record;
  record.digest = stableDigest({ value: body });
  writeFileSync(path, JSON.stringify(record, null, 2) + "\n");
  assert.ok(verifyImport(f.lookup).findings.some(item => item.code === "local_journal_mismatch"));
});

test("verification rejects malformed, unsupported, extra, missing, and aliased evidence", t => {
  const malformed = migrationFixture(t, ["pkg"]);
  const malformedRef = malformed.seedImport();
  const receiptPath = `runner/migrations/${malformed.lookup.id}/import.json`;
  malformed.rewriteRef(malformedRef, { [receiptPath]: "{}" });
  malformed.deliver(malformed.store, malformedRef, "squash");
  assert.throws(() => verifyImport(malformed.lookup));

  const unsupported = migrationFixture(t, ["pkg"]);
  const unsupportedRef = unsupported.seedImport();
  const unsupportedReceiptPath = `runner/migrations/${unsupported.lookup.id}/import.json`;
  const receipt = JSON.parse(execFileSync("git", ["show", `${unsupportedRef}:${unsupportedReceiptPath}`], { cwd: unsupported.store, encoding: "utf8" }));
  receipt.schemaVersion = 7;
  unsupported.rewriteRef(unsupportedRef, { [unsupportedReceiptPath]: JSON.stringify(receipt) });
  unsupported.deliver(unsupported.store, unsupportedRef, "squash");
  assert.throws(() => verifyImport(unsupported.lookup), /unsupported/i);

  for (const [name, edit, code] of [
    ["extra", { "components/pkg/openspec/extra.md": "Unexpected file.\n" }, "project_membership_mismatch"],
    ["missing", { "components/pkg/openspec/specs/pkg.md": null }, "project_membership_mismatch"],
    ["alias", { "components/PKG/openspec/extra.md": "Aliased component.\n" }, "component_path_alias"],
  ]) {
    const f = migrationFixture(t, ["pkg"], { id: `verify-${name}` });
    const candidateRef = f.seedImport();
    f.rewriteRef(candidateRef, edit);
    f.deliver(f.store, candidateRef, "squash");
    assert.ok(verifyImport(f.lookup).findings.some(item => item.code === code), `${name} evidence should be rejected`);
  }
});

test("current Store drift stays separate from the immutable import proof", t => {
  const f = migrationFixture(t, ["pkg"]);
  const ref = f.seedImport();
  f.deliver(f.store, ref);
  const pinned = verifyImport(f.lookup);
  const pinnedView = verifiedInventory(pinned, proofStore(f));
  f.commit(f.store, { "components/pkg/openspec/specs/pkg.md": "# Later edit\n" });
  const proof = verifyImport(f.lookup);
  assert.deepEqual(proof.verifiedComponentIds, ["pkg"]);
  assert.ok(proof.findings.some(item => item.code === "current_project_drift" && item.severity === "warning"));
  const view = verifiedInventory(proof, proofStore(f));
  assert.equal(view.storeRevision, pinned.revision);
  assert.deepEqual(view.components[0].files, pinnedView.components[0].files);
});

test("selection key order does not change replayed import identity", t => {
  const f = migrationFixture(t, ["zeta", "alpha"]);
  const first = prepareImport(f.input);
  f.selection.components = { alpha: f.selection.components.alpha, zeta: f.selection.components.zeta };
  writeFileSync(f.input.file, JSON.stringify(f.selection, null, 2) + "\n");
  const second = prepareImport(f.input);
  assert.equal(second.candidate.operationId, first.candidate.operationId);
  assert.deepEqual(second.edits, first.edits);
});

function proofStore(f) {
  const head = f.git(f.store, "rev-parse", "HEAD");
  const common = f.git(f.store, "rev-parse", "--path-format=absolute", "--git-common-dir");
  return { root: f.store, common, repository: f.selection.store.repository, branch: f.selection.store.branch, head };
}
