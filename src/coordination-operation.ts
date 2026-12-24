import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { coordinationJournalPath } from "./coordination-runtime.js";
import { existsSync } from "node:fs";
import { CoordinationStore, stableDigest, validateId, type CoordinationEvent } from "./coordination-state.js";
import type { MutationIdentity } from "./coordination.js";
import { atomic, clean, git, json, locked, repository, tryAcquireLock } from "./system.js";
import { withStoreSettingsMutation } from "./store-settings-mutation.js";
import { pendingStoreSettingsOperations } from "./store-settings-guards.js";

export interface OperationJournal<T> {
  paused?: { operationId: string; targetId: string; checkpoint: "before" | "completed"; scope: string };
  input: unknown; createdAt: string; expectedHead: string; data: T; pendingEvent?: CoordinationEvent; completed?: boolean;
}

/** A dedicated execution lease excludes duplicate side effects while short publication locks are released.
 * The Store settings lock serializes lease admission with migration confirmation, then releases before work.
 * Transactions reacquire the settings lock before the Store operation lock. No stale lease is removed or adopted.
 */
export function withCoordinationOperationLease<T>(store: CoordinationStore, action: string, operationId: string, work: () => T): T {
  const { version } = store.readManifest();
  for (const value of [store.featureId, action, operationId]) validateId({ value, version });
  const key = createHash("sha256").update(JSON.stringify([store.featureId, action, operationId])).digest("hex");
  const lease = resolve(repository(store.root).stateDir, "operation-leases", key);
  while (true) {
    const release = withStoreSettingsMutation(store.root, () => tryAcquireLock(lease));
    if (release) {
      try { return work(); }
      finally { release(); }
    }
    // Never wait for an existing long operation while holding the Store
    // settings gate. Once it releases, loop through admission again so a
    // migration confirmation can serialize ahead of this operation.
    locked(lease, () => {});
  }
}

export function storeOperationTransaction<T>(store: CoordinationStore, journalPath: string, work: (predecessors: string[]) => T,
  reconcile?: { submissionId: string; token: string; assignmentId: string }): T {
  return withStoreSettingsMutation(store.root, () => locked(repository(store.root).stateDir, () => {
    const pending = pendingStoreSettingsOperations(store.root, journalPath);
    const predecessors = reconcile ? pending.filter(path => {
      if (dirname(path) !== dirname(journalPath)) return false;
      const prior = json<any>(path);
      return prior.stage === "failed" && prior.running === undefined && !prior.pendingEvent && !prior.completed &&
        (!prior.supersededBy || prior.supersededBy === journalPath) && prior.input?.submissionId === reconcile.submissionId &&
        prior.input?.token === reconcile.token && prior.preview?.assignment?.id === reconcile.assignmentId &&
        prior.preview?.token === reconcile.token && prior.checkIndex > 0 && typeof prior.reason === "string" && prior.reason.startsWith("Required acceptance command failed:") &&
        !store.readRecord({ kind: "event", id: prior.input.id });
    }) : [];
    const blocked = pending.filter(path => !predecessors.includes(path));
    if (blocked.length) throw new Error(`Pending Store operation or uncertain worker requires reconciliation: ${blocked.join(", ")}`);
    return work(predecessors);
  }));
}

/** Reserve exact inputs, execute outside publication locks, and publish every journal/event in a short transaction. */
export function coordinationOperation<T, R>(options: {
  store: CoordinationStore; input: MutationIdentity; action: string;
  initialize: () => T; execute: (context: {
    journal: OperationJournal<T>; save: () => void;
    write: (options: { id: string; operationId: string; payload: object }) => ReturnType<CoordinationStore["writeRecord"]>;
  }) => R;
}): R {
  const { store, input } = options;
  return withCoordinationOperationLease(store, options.action, input.operationId, () => {
    const manifest = store.readManifest();
    validateId({ value: input.id, version: manifest.version });
    const path = coordinationJournalPath({ store, area: options.action, operationId: input.operationId });
    const digest = (value: unknown) => stableDigest({ value: JSON.parse(JSON.stringify(value)) });
    const transaction = <V>(work: () => V) => storeOperationTransaction(store, path, work);
    const tx = transaction(() => {
      let journal = existsSync(path) ? json<OperationJournal<T>>(path) : undefined;
      if (journal && digest(journal.input) !== digest(input)) throw new Error("Immutable operation identity differs");
      if (git(store.root, "branch", "--show-current") !== manifest.coordinationBranch) throw new Error("Mutation requires declared coordination branch");
      if (!journal) {
        if (store.readSnapshot().head !== input.expectedHead || !clean(store.root)) throw new Error("Mutation requires expected head and clean Store checkout");
        journal = { input: structuredClone(input), createdAt: input.createdAt ?? new Date().toISOString(), expectedHead: input.expectedHead, data: options.initialize() };
        atomic(path, journal);
      }
      if (journal.pendingEvent) {
        const result = store.writeRecord({ record: journal.pendingEvent, expectedHead: journal.expectedHead });
        journal.expectedHead = result.head; delete journal.pendingEvent; atomic(path, journal);
      }
      if (journal.completed) journal.expectedHead = store.readSnapshot().head;
      if (store.readSnapshot().head !== journal.expectedHead) throw new Error("Coordination head changed since durable intent; reconcile history");
      return journal;
    });
    const fresh = () => {
      const current = json<OperationJournal<T>>(path);
      if (digest(current.input) !== digest(input)) throw new Error("Immutable operation identity differs");
      if (store.readSnapshot().head !== tx.expectedHead) throw new Error("Coordination head changed since durable intent; reconcile history");
      if (git(store.root, "branch", "--show-current") !== manifest.coordinationBranch || !clean(store.root)) throw new Error("Mutation requires clean declared coordination branch");
    };
    const save = () => transaction(() => { fresh(); atomic(path, tx); });
    const write = (entry: { id: string; operationId: string; payload: object }) => transaction(() => {
      fresh();
      const previous = store.readRecord({ kind: "event", id: entry.id });
      const record = { version: manifest.version, kind: "event", featureId: store.featureId, createdAt: tx.createdAt,
        sequence: previous?.kind === "event" ? previous.sequence : Math.max(0, ...store.readSnapshot().records.filter((r): r is CoordinationEvent => r.kind === "event").map(r => r.sequence)) + 1, ...entry.payload,
        id: entry.id, operationId: entry.operationId } as CoordinationEvent;
      if (previous) {
        if (digest(previous) !== digest(record)) throw new Error("Immutable operation event identity differs");
        return { path: `${store.directory}/events/${entry.id}.json`, created: false, head: tx.expectedHead, operationId: entry.operationId };
      }
      tx.pendingEvent = record; atomic(path, tx);
      const result = store.writeRecord({ record, expectedHead: tx.expectedHead });
      tx.expectedHead = result.head; delete tx.pendingEvent; atomic(path, tx); return result;
    });
    const result = options.execute({ journal: tx, save, write });
    tx.completed = !tx.paused; save(); return result;
  });
}
