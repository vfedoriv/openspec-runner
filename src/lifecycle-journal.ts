import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { resolve, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { readFeature } from "./feature-state.js";
import { decodeState } from "./runner.js";
import { atomic, clean, git, json, locked, repository } from "./system.js";
import { stableDigest, type CoordinationStore, type CoordinationEvent } from "./coordination-state.js";
import { coordinationJournalPath } from "./coordination-runtime.js";
import type { MutationIdentity } from "./coordination.js";
import { pendingStoreSettingsOperations } from "./store-settings-guards.js";
import { coordinationOperation, storeOperationTransaction, withCoordinationOperationLease } from "./coordination-operation.js";
import { buildQueue, checkpoints, extendQueue, closed, hashParts, portableQueue, portableStart, publication, reference, replayFacts,
  transition, validateEvent, type ActionEvent, type Fact, type Queue } from "./lifecycle-actions.js";

type Local = { underRunnerLock?: boolean; kind: "local"; stateDir: string; scope: string; change?: string };
type Shared = {
  write?: (entry: { id: string; operationId: string; payload: object }) => { head: string }; kind: "shared"; store: CoordinationStore; scope: string; expectedHead: string; component?: string; assignment?: string };
export type LifecycleOwner = Local | Shared;
type Journal = {
  version: 1; initial: Queue; events: ActionEvent[]; checksum: string;
  checkout?: string; epoch?: string;
  released?: { destination: string; head: string; epoch: string; complete: boolean };
};
type History = { queue: Queue; events: ActionEvent[] };

export function localOwner(cwd: string, change: string): Local {
  reference(change);
  const { stateDir } = repository(cwd);
  return { kind: "local", stateDir, change, scope: localScope(stateDir, change) };
}

function localScope(stateDir: string, change: string) {
  const feature = readFeature(stateDir, change);
  if (feature?.delegated) throw new Error("Delegated actions require the coordinator Store");
  const path = safe(stateDir, change + ".json");
  const state = existsSync(path) ? decodeState(json(path)) : undefined;
  // Before creation the reserved operation ID distinguishes creation attempts.
  if (!feature && state?.instructions && (state.instructions.apply.before.length || state.instructions.apply.completed.length)) return hashParts(stateDir, change, undefined, undefined, undefined);
  // Reconciliation can add tasks while retaining the same integrated attempts.
  // Bind hook receipts to approval and pinned instructions across those edits.
  const fingerprint = state?.instructions?.runnerHooks ? undefined : state?.fingerprint;
  return hashParts(stateDir, change, feature?.approval?.token, fingerprint, state?.instructions?.digest);
}

export function sharedOwner(store: CoordinationStore, expectedHead: string, component?: string, assignment?: string): Shared {
  const { manifest, head } = store.readSnapshot();
  if (head !== expectedHead) throw new Error("Stale Store HEAD");
  const status = store.status();
  if (!!component !== !!assignment || component && (!Object.hasOwn(status.components, component) ||
      status.components[component].assignmentId !== assignment)) throw new Error("Inactive lifecycle assignment");
  const scope = hashParts(manifest.storeId, manifest.featureId, component ? manifest.components[component].change : manifest.sharedChange,
    status.approvalId, component, assignment);
  return { kind: "shared", store, scope, expectedHead, component, assignment };
}

function checkAuthority(owner: Shared) {
  const { store, expectedHead, component, assignment } = owner;
  if (sharedOwner(store, expectedHead, component, assignment).scope !== owner.scope) throw new Error("Stale lifecycle authority");
  if (!clean(store.root) || git(store.root, "branch", "--show-current") !== store.readManifest().coordinationBranch) {
    throw new Error("Expected clean declared Store coordination branch");
  }
}

export function safe(root: string, ...parts: string[]) {
  let path = resolve(root);
  for (const part of ["", ...parts]) {
    path = resolve(path, part);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && (stat.isSymbolicLink() || !stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) {
      throw new Error("Redirected lifecycle evidence");
    }
  }
  return path;
}

export function directory(owner: LifecycleOwner) {
  const root = owner.kind === "local" ? owner.stateDir : repository(owner.store.root).stateDir;
  return safe(root, "openspec-actions", hashParts(owner.scope));
}

function file(owner: LifecycleOwner, id: string) {
  reference(id);
  return safe(directory(owner), hashParts(id) + ".json");
}

function load(owner: LifecycleOwner, id: string) {
  const path = file(owner, id);
  if (!existsSync(path)) return;
  const journal = json<Journal>(path);
  closed(journal, ["version", "initial", "events", "checkout", "epoch", "released", "checksum"]);
  const { checksum, ...body } = journal;
  const { initial, events } = journal;
  if (journal.version !== 1 || checksum !== stableDigest({ value: body }) || !Array.isArray(events) ||
      initial.operationId !== id || initial.actions[0]?.key.scope !== owner.scope) throw new Error("Invalid lifecycle journal");
  const groups = checkpoints(initial);
  for (const group of groups) verify(group);
  if (initial.revision !== 0 || new Set(groups.map(g => g.actions[0].key.hook)).size !== groups.length ||
      groups.some(g => g.actions[0].key.scope !== owner.scope)) throw new Error("Invalid lifecycle checkpoints");
  let queue = initial;
  for (const event of events) {
    validateEvent(event);
    queue = transition(queue, event);
  }
  return { journal, queue, events };
}

function starts(queue: Queue) {
  return checkpoints(queue).map(portableStart);
}

function verify(initial: Queue) {
  const start = portableStart(initial);
  portableQueue(start);
  const rebuilt = buildQueue(start.scope, start.operationId, start.hook, initial.actions.map(a => a.action));
  if (!isDeepStrictEqual(rebuilt, initial)) throw new Error("Invalid pinned lifecycle input");
}

function save(owner: LifecycleOwner, body: Omit<Journal, "checksum">) {
  atomic(file(owner, body.initial.operationId), { ...body, checksum: stableDigest({ value: body }) });
}

function portable(owner: Shared) {
  const { records, head } = owner.store.readSnapshot();
  if (head !== owner.expectedHead) throw new Error("Stale Store HEAD");
  owner.store.status();
  return replayFacts(records.filter((r): r is CoordinationEvent & Fact => r.kind === "event" &&
    (r.type === "lifecycle-started" || r.type === "lifecycle-transition")).sort((a, b) => a.sequence - b.sequence));
}

function inspect(owner: LifecycleOwner, id: string, requireOwner = false): History | undefined {
  const published = owner.kind === "shared" ? portable(owner).get(hashParts(owner.scope, id)) : undefined;
  const local = load(owner, id);
  if (owner.kind === "local") return local;
  if (!local || local.journal.checkout !== hashParts(owner.store.root) || local.journal.released) {
    if (requireOwner && (published || local)) throw new Error("Selected coordinator checkout required");
    return published;
  }
  if (!published || !isDeepStrictEqual(starts(local.queue), starts(published.queue)) ||
      !isDeepStrictEqual(local.events, published.events)) throw new Error("Uncertain lifecycle publication; reconcile history");
  return local;
}

export function readQueue(owner: LifecycleOwner, operationId: string): Queue {
  const result = inspect(owner, operationId);
  if (!result) throw new Error("Unknown lifecycle operation");
  return result.queue;
}

export function histories(owner: LifecycleOwner): History[] {
  const ids = new Set<string>();
  if (owner.kind === "shared") {
    for (const { queue } of portable(owner).values()) if (queue.actions[0].key.scope === owner.scope) ids.add(queue.operationId);
  }
  const dir = directory(owner);
  if (existsSync(dir)) for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json") || name === "lock.json") continue;
    const path = safe(dir, name);
    const id = json<Journal>(path).initial.operationId;
    if (file(owner, id) !== path) throw new Error("Foreign lifecycle journal");
    ids.add(id);
  }
  return [...ids].sort().map(id => {
    const result = inspect(owner, id);
    if (!result) throw new Error("Uncertain lifecycle history");
    return { queue: result.queue, events: result.events };
  });
}

// Resolving a lost claim records uncertainty first. A crash between the
// two writes leaves a recoverable queue and invalidates the original answer.
function steps(event: ActionEvent): ActionEvent[] {
  if (event.from !== "claimed" || event.reason === undefined) return [event];
  return [
    { key: event.key, revision: event.revision, actor: event.actor, from: "claimed", to: "uncertain" },
    { ...event, from: "uncertain", revision: event.revision + 1 },
  ];
}

function tokenFor(owner: LifecycleOwner, queue: Queue, event: ActionEvent) {
  validateEvent(event);
  steps(event).reduce(transition, queue);
  return stableDigest({ value: { start: starts(queue), event,
    authority: owner.kind === "shared" ? [owner.expectedHead, hashParts(owner.store.root), load(owner, queue.operationId)!.journal.epoch] : hashParts(owner.stateDir) } });
}

export function previewAction(owner: LifecycleOwner, event: ActionEvent) {
  if (owner.kind === "shared") checkAuthority(owner);
  const current = inspect(owner, event.key.operationId, true);
  if (!current) throw new Error("Unknown lifecycle operation");
  return tokenFor(owner, current.queue, event);
}

// An intent is durable before publication. Only a fresh append can grant instructions.
function transact<T>(owner: LifecycleOwner, id: string, work: (intent?: string) => T): T {
  file(owner, id);
  if (owner.kind === "local" && owner.underRunnerLock) return work();
  if (owner.kind === "shared" && owner.write) {
    checkAuthority(owner);
    return work();
  }
  if (owner.kind === "local") return locked(owner.stateDir, () => {
    if (owner.change && localScope(owner.stateDir, owner.change) !== owner.scope) throw new Error("Stale approval identity");
    return work();
  });
  const { store, scope } = owner;
  const operationId = "workflow-" + hashParts(scope, id);
  return withCoordinationOperationLease(store, "lifecycle", operationId, () => {
    const path = coordinationJournalPath({ store, area: "lifecycle", operationId });
    const root = repository(store.root).stateDir;
    safe(root, ...relative(root, path).split(sep));
    return storeOperationTransaction(store, path, () => {
      checkAuthority(owner);
      return work(path);
    });
  });
}

type Intent = { journal: Omit<Journal, "checksum">; input: CoordinationEvent & Fact; expectedHead: string; completed: boolean };

function publish(owner: Shared, path: string, journal: Omit<Journal, "checksum">, fact: Fact) {
  const { store, expectedHead } = owner;
  if (owner.write) {
    save(owner, journal);
    return owner.write({ ...publication(store.featureId, fact), payload: fact }).head;
  }
  const { manifest, records } = store.readSnapshot();
  const sequence = 1 + Math.max(0, ...records.map(r => r.kind === "event" ? r.sequence : 0));
  const input = { ...publication(store.featureId, fact), ...fact, sequence, version: manifest.version,
    kind: "event" as const, featureId: store.featureId, createdAt: new Date().toISOString() };
  const intent = { journal, input, expectedHead, completed: false };
  atomic(path, intent);
  save(owner, journal);
  const result = store.writeRecord({ record: input, expectedHead });
  atomic(path, { input, expectedHead, completed: true });
  return result.head;
}

function assertSettled(path?: string) {
  if (path && existsSync(path) && json<Intent>(path).completed !== true) throw new Error("Uncertain publication; reconcile first");
}

export function startQueue(owner: LifecycleOwner, initial: Queue) {
  verify(initial);
  if (initial.actions[0].key.scope !== owner.scope) throw new Error("Wrong lifecycle scope");
  return transact(owner, initial.operationId, path => {
    assertSettled(path);
    const existing = inspect(owner, initial.operationId, true);
    const start = portableStart(initial);
    const prior = load(owner, initial.operationId)?.journal;
    if (existing) {
      const previous = starts(existing.queue).find(item => item.hook === start.hook);
      if (previous) {
        if (!isDeepStrictEqual(previous, start)) throw new Error("Frozen lifecycle inputs differ");
        return existing.queue;
      }
    } else if (owner.kind === "shared" && !owner.store.isLifecycleCoordinator()) {
      throw new Error("Selected coordinator checkout required to start a workflow");
    }
    const queue = existing ? extendQueue(existing.queue, initial) : initial;
    const pinned = prior ? { ...prior.initial, actions: [...prior.initial.actions, ...initial.actions] } : initial;
    const body = { version: 1 as const, initial: pinned, events: existing?.events ?? [] };
    if (owner.kind === "shared") publish(owner, path!, { ...body, checkout: hashParts(owner.store.root), epoch: prior?.epoch ?? randomUUID() },
      { type: "lifecycle-started", start });
    else save(owner, body);
    return queue;
  });
}

export function appendAction(owner: LifecycleOwner, event: ActionEvent, token: string): Queue {
  // A paused archive owns all Store writes, including decisions. Re-enter its
  // original lease and immutable input. Never exempt unrelated operations.
  if (owner.kind === "shared" && !owner.write && event.key.hook.startsWith("change.archive.")) {
    const store = owner.store;
    for (const path of pendingStoreSettingsOperations(store.root)) {
      const saved = json<{ input: MutationIdentity; paused?: { operationId: string } }>(path);
      if (saved.paused?.operationId !== event.key.operationId ||
          path !== coordinationJournalPath({ store, area: "archive", operationId: saved.input.operationId })) continue;
      return coordinationOperation({ store, action: "archive", input: saved.input,
        initialize: () => { throw new Error("Missing paused archive"); },
        execute: ({ journal, write }) => {
          if (journal.completed || journal.expectedHead !== owner.expectedHead || journal.paused?.scope !== owner.scope ||
              journal.paused.operationId !== event.key.operationId || event.key.hook !== "change.archive." + journal.paused.checkpoint)
            throw new Error("Stale archive action authority");
          return appendAction({ ...owner, write }, event, token);
        },
      });
    }
  }
  return transact(owner, event.key.operationId, path => {
    assertSettled(path);
    const prior = inspect(owner, event.key.operationId, true);
    if (!prior || tokenFor(owner, prior.queue, event) !== token) throw new Error("Invalid lifecycle confirmation");
    let queue = prior.queue;
    const { initial, epoch } = load(owner, queue.operationId)!.journal;
    const events = [...prior.events];
    let authority = owner;
    for (const step of steps(event)) {
      queue = transition(queue, step);
      events.push(step);
      const body = { version: 1 as const, initial, events };
      if (authority.kind === "shared") {
        const expectedHead = publish(authority, path!, { ...body, checkout: hashParts(authority.store.root), epoch },
          { type: "lifecycle-transition", event: step });
        authority = { ...authority, expectedHead };
      } else save(authority, body);
    }
    return queue;
  });
}

// Acknowledge the exact committed fact or finish the original reservation at its
// original HEAD. Never return a payload, even if the interrupted write was a claim.
export function reconcilePublication(owner: Shared, id: string): void {
  transact(owner, id, path => {
    const intent = json<Intent>(path!);
    const { input, journal, expectedHead } = intent;
    if (intent.completed || journal.checkout !== hashParts(owner.store.root) || journal.initial.operationId !== id ||
        journal.initial.actions[0].key.scope !== owner.scope) throw new Error("Wrong lifecycle intent");
    for (const group of checkpoints(journal.initial)) verify(group);
    let queue = journal.initial;
    for (const event of journal.events) queue = transition(queue, event);
    const fact: Fact = input.type === "lifecycle-transition" ? { type: "lifecycle-transition", event: journal.events.at(-1)! }
      : { type: "lifecycle-started", start: starts(queue).at(-1)! };
    if (!isDeepStrictEqual(input, { ...input, ...fact, ...publication(owner.store.featureId, fact) })) throw new Error("Divergent intent");
    const previous = owner.store.readRecord({ kind: "event", id: input.id });
    if (previous ? !isDeepStrictEqual(previous, input) : owner.expectedHead !== expectedHead) {
      throw new Error("Uncertain lifecycle publication; divergent HEAD");
    }
    if (!previous) owner.store.writeRecord({ record: input, expectedHead });
    const refreshed = { ...owner, expectedHead: owner.store.readSnapshot().head };
    const published = portable(refreshed).get(hashParts(owner.scope, id));
    if (!published || !isDeepStrictEqual(published.events, journal.events) ||
        !isDeepStrictEqual(starts(published.queue), starts(queue))) throw new Error("Divergent lifecycle history");
    save(owner, journal);
    atomic(path!, { input, expectedHead, completed: true });
  });
}

// Retire first, then grant authority. A crash after retirement may resume
// only the same transfer at the same published revision and HEAD.
export function handoffQueue(source: Shared, destination: Shared, id: string, revision: number): void {
  if (source.scope !== destination.scope || source.expectedHead !== destination.expectedHead ||
      repository(source.store.root).common === repository(destination.store.root).common) throw new Error("Expected synchronized clones");
  transact(source, id, sourcePath => {
    assertSettled(sourcePath);
    const current = load(source, id);
    const checkout = hashParts(destination.store.root);
    const released = current?.journal.released;
    if (!current || current.journal.checkout !== hashParts(source.store.root) || current.queue.revision !== revision ||
        current.queue.actions.some(a => a.state === "claimed" || a.state === "uncertain") ||
        released && (released.complete || released.destination !== checkout || released.head !== source.expectedHead)) {
      throw new Error("Stale or unresolved handoff");
    }
    transact(destination, id, destinationPath => {
      assertSettled(destinationPath);
      const target = inspect(destination, id);
      if (!target || !isDeepStrictEqual(target.events, current.events) ||
          !isDeepStrictEqual(starts(target.queue), starts(current.queue))) throw new Error("Divergent lifecycle handoff");
      const body = { version: 1 as const, initial: current.journal.initial, events: current.events };
      const transfer = released ?? { destination: checkout, head: source.expectedHead, epoch: randomUUID(), complete: false };
      const retired = { ...body, checkout: current.journal.checkout, epoch: current.journal.epoch, released: transfer };
      const prior = load(destination, id)?.journal;
      if (prior && !prior.released && prior.epoch !== transfer.epoch) throw new Error("Conflicting coordinator authority");
      if (!released) save(source, retired);
      save(destination, { ...body, checkout, epoch: transfer.epoch });
      save(source, { ...retired, released: { ...transfer, complete: true } });
    });
  });
}
