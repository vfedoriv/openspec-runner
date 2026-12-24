import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { migrationFixture } from "./helpers/migration-fixture.mjs";
import { stableDigest } from "../dist/coordination-state.js";
import { prepareImport } from "../dist/migration-plan.js";
import { resolveScope } from "../dist/migration-selection.js";
import { advanceJournal, openIntent, pendingMigrations, verifiedCommitMetadata } from "../dist/migration-journal.js";
import { pendingStoreSettingsOperations } from "../dist/store-settings-guards.js";

function metadata(f) {
  const identity = { name: f.metadata.name, email: f.metadata.email, timestamp: f.metadata.date };
  return { author: identity, committer: identity, message: "Import managed Store projects" };
}

function intent(t, ids = ["a"]) {
  const f = migrationFixture(t, ids);
  const store = resolveScope(f.input).store;
  const candidate = prepareImport(f.input).candidate;
  return { f, store, candidate, journal: openIntent(store, candidate, metadata(f)) };
}

test("pending intent blocks other publications", t => {
  const f = migrationFixture(t, ["a"]);
  const store = resolveScope(f.input).store;
  const journal = openIntent(store, prepareImport(f.input).candidate, metadata(f));
  assert.equal(pendingMigrations(f.store).length, 1);
  assert.deepEqual(pendingMigrations(f.store, journal), []);
  assert.ok(pendingStoreSettingsOperations(f.store).some(path => path.endsWith(`${journal.operationId}.json`)));
  assert.ok(!pendingStoreSettingsOperations(f.store, undefined, journal).some(path => path.endsWith(`${journal.operationId}.json`)));
  assert.throws(() => advanceJournal(journal, { ...journal, stage: "completed" }), /transition|generation/i);
});

test("production metadata freezes the verified local Git identities", t => {
  const f = migrationFixture(t, ["a"]);
  const metadata = verifiedCommitMetadata(resolveScope(f.input).store, "Import managed Store projects");
  assert.equal(metadata.author.name, "Migration fixture");
  assert.equal(metadata.author.email, "migration@example.invalid");
  assert.equal(metadata.committer.name, "Migration fixture");
  assert.ok(Number.isFinite(Date.parse(metadata.author.timestamp)) || /^\d{1,12} [+-]\d{4}$/.test(metadata.author.timestamp));
  assert.equal(metadata.message, "Import managed Store projects");
});

test("journal opens are exclusive and stale generations cannot replace current state", t => {
  const { f, store, candidate, journal } = intent(t);
  assert.throws(() => openIntent(store, candidate, metadata(f)), /exist|already|journal/i);
  const path = join(journal.target.common, "openspec-runner", "migrations", journal.id, `${journal.operationId}.json`);
  assert.doesNotMatch(readFileSync(path, "utf8"), /Fixture specification/);

  const revision = f.git(f.store, "rev-parse", "HEAD");
  const built = advanceJournal(journal, {
    ...journal,
    generation: journal.generation + 1,
    stage: "built",
    tree: revision,
    commit: revision,
  });
  assert.equal(built.stage, "built");
  assert.throws(() => advanceJournal(journal, {
    ...journal,
    generation: journal.generation + 1,
    stage: "built",
    tree: revision,
    commit: revision,
  }), /stale|changed|digest|generation/i);
});

test("an operation name cannot be reused with a different scope", t => {
  const { f, store, candidate } = intent(t);
  const changed = structuredClone(candidate);
  changed.guardScope.selection.components.a.repository = "different-source";
  assert.throws(() => openIntent(store, changed, metadata(f)), /scope|identity|candidate/i);
});

test("redirected journal paths fail closed", t => {
  const f = migrationFixture(t, ["a"]);
  const common = f.git(f.store, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const state = join(common, "openspec-runner");
  const outside = join(f.dir, "redirected journals");
  mkdirSync(outside);
  symlinkSync(outside, state, "dir");
  assert.throws(() => openIntent(resolveScope(f.input).store, prepareImport(f.input).candidate, metadata(f)), /redirect|symlink|path/i);
});

test("truncated journal JSON blocks pending scans and terminal records remain retained", t => {
  const { f, journal } = intent(t);
  const path = join(journal.target.common, "openspec-runner", "migrations", journal.id, `${journal.operationId}.json`);
  writeFileSync(path, "{\"version\":1,\"stage\":\"intent\"");
  assert.throws(() => pendingMigrations(f.store), /JSON|journal|truncated|invalid/i);

  const complete = intent(t);
  const revision = complete.f.git(complete.f.store, "rev-parse", "HEAD");
  const built = advanceJournal(complete.journal, {
    ...complete.journal, generation: complete.journal.generation + 1, stage: "built", tree: revision, commit: revision,
  });
  const publishing = advanceJournal(built, { ...built, generation: built.generation + 1, stage: "publishing" });
  const published = advanceJournal(publishing, {
    ...publishing, generation: publishing.generation + 1, stage: "published",
    observations: [...publishing.observations, {
      at: complete.f.metadata.date, stage: "published", outcome: "published", ref: publishing.expectedAbsentRef, commit: revision, detail: "Ref observed.",
    }],
  });
  const terminal = advanceJournal(published, { ...published, generation: published.generation + 1, stage: "completed" });
  assert.equal(terminal.stage, "completed");
  assert.deepEqual(pendingMigrations(complete.f.store), []);

  const rejectedIntent = intent(t);
  const rejectedRevision = rejectedIntent.f.git(rejectedIntent.f.store, "rev-parse", "HEAD");
  const rejectedBuilt = advanceJournal(rejectedIntent.journal, {
    ...rejectedIntent.journal, generation: rejectedIntent.journal.generation + 1, stage: "built",
    tree: rejectedRevision, commit: rejectedRevision,
  });
  const rejectedPublishing = advanceJournal(rejectedBuilt, {
    ...rejectedBuilt, generation: rejectedBuilt.generation + 1, stage: "publishing",
  });
  const rejected = advanceJournal(rejectedPublishing, {
    ...rejectedPublishing, generation: rejectedPublishing.generation + 1, stage: "rejected",
    observations: [...rejectedPublishing.observations, {
      at: rejectedIntent.f.metadata.date, stage: "rejected", outcome: "rejected", ref: null, commit: null, detail: "Ref transaction rejected.",
    }],
  });
  assert.equal(rejected.stage, "rejected");
  assert.deepEqual(pendingMigrations(rejectedIntent.f.store), []);

  const abandonedIntent = intent(t);
  const abandoned = advanceJournal(abandonedIntent.journal, {
    ...abandonedIntent.journal, generation: abandonedIntent.journal.generation + 1, stage: "abandoned",
    observations: [...abandonedIntent.journal.observations, {
      at: abandonedIntent.f.metadata.date, stage: "abandoned", outcome: "not_attempted", ref: null, commit: null,
      detail: "No publication was started.",
    }],
  });
  assert.equal(abandoned.stage, "abandoned");
  assert.deepEqual(pendingMigrations(abandonedIntent.f.store), []);
});

test("finalize intents round trip with a source target and authenticate pending exemptions", t => {
  const f = migrationFixture(t, ["a"]);
  const store = resolveScope(f.input).store;
  const imported = prepareImport(f.input).candidate;
  const candidate = {
    ...imported, action: "finalize", component: "a",
    target: imported.guardScope.components.a,
    parent: imported.guardScope.components.a.head,
    expectedAbsentRef: `refs/heads/migration/${imported.id}/finalize/a`,
  };
  const journal = openIntent(store, candidate, metadata(f));
  assert.notEqual(journal.target.common, store.common);
  assert.equal(pendingMigrations(f.store).length, 1);
  assert.deepEqual(pendingMigrations(f.store, journal), []);
  assert.throws(() => pendingMigrations(f.store, journal.operationId), /authenticated|identity|journal/i);
  for (const change of [
    { receiptDigest: "a".repeat(64) },
    { target: store },
    { checkouts: { ...journal.checkouts, store: { ...store, root: `${store.root}-other` } } },
    { input: { ...journal.input, map: `${journal.input.map}-other` } },
    { selection: { ...journal.selection, id: "other-migration" } },
    { metadata: { ...journal.metadata, message: "Different intent" } },
  ]) {
    const changed = { ...journal, ...change };
    const { digest: _digest, ...body } = changed;
    changed.digest = stableDigest({ value: body });
    assert.throws(() => pendingMigrations(f.store, changed), /identity|digest|target|selection|journal/i);
  }
  const revision = f.git(candidate.target.root, "rev-parse", "HEAD");
  const built = advanceJournal(journal, {
    ...journal, generation: journal.generation + 1, stage: "built", tree: revision, commit: revision,
  });
  assert.equal(built.target.common, journal.target.common);
  assert.deepEqual(pendingMigrations(f.store, built), []);
});
