import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { atomic, attempt, git, json, locked, shellCommand } from "./system.js";
import { buildQueue, hashParts, pending, reference, replayFacts, type Fact, type ActionKey } from "./lifecycle-actions.js";
import { directory, histories, localOwner, readQueue, safe, sharedOwner, startQueue, type LifecycleOwner } from "./lifecycle-journal.js";
import { creationInstructions, decodeInstructions, readOpenSpecJson, type OperationInstructions } from "./openspec-instructions.js";
import { samePath } from "./platform-paths.js";
import type { Runner } from "./runner.js";
import { readFeature, implementationGate, featureActive } from "./feature-state.js";
import { assertCommitted, readiness, tasksFrom } from "./plan.js";
import type { InstructionSnapshot } from "./openspec-snapshot.js";
import type { ApprovalRecord, CoordinationEvent, CoordinationSnapshot, CoordinationStore } from "./coordination-state.js";

type Checkpoint = "before" | "completed";
type WorkflowKind = "create" | "apply" | "archive";
export type Gate = { status: "clear" } | { status: "pending"; operationId: string; key: ActionKey; next: string };
type Selection = { preset?: string; schema?: string };
type Workflow = {
  kind: WorkflowKind; operationId: string; input: OperationInstructions; selection?: Selection;
  phase: "before" | "issued" | "failed" | "completed" | "settled";
};

function folder(owner: LifecycleOwner) {
  return safe(directory(owner), "workflows");
}

function path(owner: LifecycleOwner, id: string) {
  reference(id);
  return safe(folder(owner), hashParts(id) + ".json");
}

function save(owner: LifecycleOwner, workflow: Workflow) {
  atomic(path(owner, workflow.operationId), { workflow, checksum: hashParts(owner.scope, workflow) });
}

function load(owner: LifecycleOwner, id: string) {
  const { workflow, checksum } = json<{ workflow: Workflow; checksum: string }>(path(owner, id));
  if (workflow.operationId !== id || checksum !== hashParts(owner.scope, workflow)) throw new Error("Invalid workflow evidence");
  return workflow;
}

function reserve(owner: LifecycleOwner, workflow: Workflow) {
  const { operationId, kind, input } = workflow;
  if (existsSync(path(owner, operationId))) {
    const prior = load(owner, operationId);
    if (kind !== prior.kind || hashParts(input) !== hashParts(prior.input)) throw new Error("Frozen workflow differs");
    return prior;
  }
  if (histories(owner).some(h => h.queue.operationId === operationId)) throw new Error("Operation ID already used");
  save(owner, workflow);
  return workflow;
}

export function beginWorkflow(owner: LifecycleOwner, kind: WorkflowKind, operationId: string, input: OperationInstructions): Gate {
  locked(folder(owner), () => reserve(owner, { kind, operationId, input, phase: "before" }));
  return checkpoint(owner, operationId, "before");
}

export function checkpoint(owner: LifecycleOwner, operationId: string, at: Checkpoint): Gate {
  const workflow = load(owner, operationId);
  const actions = workflow.input[at];
  if (!actions.length) return { status: "clear" };
  const hook = `change.${workflow.kind}.${at}`;
  const current = pending(startQueue(owner, buildQueue(owner.scope, operationId, hook, actions)));
  if (!current) return { status: "clear" };
  const change = owner.kind === "local" ? owner.change : owner.store.readManifest().sharedChange;
  const args = ["openspec-runner", "lifecycle", "history", change!, "--json"];
  if (owner.kind === "shared") args.push("--store", owner.store.root, "--feature", owner.store.featureId,
    "--expected-head", owner.store.readSnapshot().head);
  return { status: "pending", operationId, key: current.key, next: shellCommand(args) };
}

export function creation(owner: LifecycleOwner, cwd: string, operationId: string, start: boolean,
  selection: Selection, outcome?: string, confirm?: string) {
  if (owner.kind !== "local" || !owner.change || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(owner.change)) throw new Error("Expected local kebab-case change");
  const change = owner.change;
  if (readFeature(owner.stateDir, change)?.approval) throw new Error("Creation requires a planned change, before approval");
  const prior = existsSync(path(owner, operationId)) ? load(owner, operationId) : undefined;
  if (start === !!prior || prior && prior.kind !== "create") throw new Error("Use advance for an existing creation or start with a fresh ID");
  if (selection.preset && selection.schema || !start && (selection.preset || selection.schema)) throw new Error("Choose one creation selector at start");
  const { preset, schema } = prior?.selection ?? selection;
  if (preset) reference(preset);
  if (schema) reference(schema);
  if (outcome && (prior?.phase !== "issued" || !["created", "failed"].includes(outcome))) throw new Error("Unexpected creation outcome");
  const verify = (raw: Record<string, any>) => {
    if (raw.changeRoot !== undefined && (typeof raw.changeRoot !== "string" ||
        !samePath(resolve(cwd, raw.changeRoot), resolve(cwd, "openspec/changes", change)))) throw new Error("Wrong creation directory");
    if (raw.planningHome !== undefined && (typeof raw.planningHome?.root !== "string" ||
        !samePath(raw.planningHome.root, cwd))) throw new Error("Wrong creation planning root");
    if (raw.root !== undefined && (typeof raw.root?.path !== "string" || !samePath(raw.root.path, cwd))) throw new Error("Wrong creation project");
  };
  let workflow = prior;
  if (!prior || prior.phase === "before") {
    if (existsSync(resolve(cwd, "openspec/changes", change))) throw new Error("Existing change requires inspection");
    const raw = creationInstructions(cwd, preset, schema);
    verify(raw);
    if (raw.preset !== undefined && preset && raw.preset !== preset ||
        raw.schemaName !== undefined && schema && raw.schemaName !== schema) throw new Error("Creation selection differs from request");
    const input = decodeInstructions(raw);
    if (prior && hashParts(input) !== hashParts(prior.input)) throw new Error("Creation instructions changed");
    workflow = { kind: "create", operationId, input, phase: "before", selection: { preset: preset ?? raw.preset, schema: schema ?? raw.schemaName } };
  }
  if (!workflow) throw new Error("Missing creation evidence");
  if (outcome === "created") {
    const raw = readOpenSpecJson(cwd, ["status", "--change", change, "--json"]);
    verify(raw);
    if (raw.changeName !== change || !raw.schemaName || schema && raw.schemaName !== schema || raw.preset !== preset) throw new Error("Wrong created change identity");
  }
  const frozen = workflow;
  const revision = () => histories(owner).find(h => h.queue.operationId === operationId)?.queue.revision;
  const token = () => hashParts(owner.scope, cwd, frozen, outcome, revision(), git(cwd, "rev-parse", "HEAD"));
  const next = `openspec-runner lifecycle advance ${change} --operation ${operationId} --dry-run --json`;
  if (!confirm) return { token: token(), operationId, phase: frozen.phase, before: frozen.input.before.map(a => a.title), completed: frozen.input.completed.map(a => a.title) };
  return locked(folder(owner), () => {
    const current = existsSync(path(owner, operationId)) ? load(owner, operationId) : undefined;
    if (hashParts(current) !== hashParts(prior) || confirm !== token()) throw new Error("Stale creation confirmation");
    if (!current) {
      for (const name of readdirSync(folder(owner))) {
        if (name === "lock.json") continue;
        const other = load(owner, json<{ workflow: Workflow }>(safe(folder(owner), name)).workflow.operationId);
        if (other.kind === "create" && !["failed", "settled"].includes(other.phase))
          throw new Error("Resume existing creation with lifecycle advance --operation " + other.operationId);
      }
      reserve(owner, frozen);
    }
    if (outcome) {
      frozen.phase = outcome === "created" ? "completed" : "failed";
      save(owner, frozen);
    }
    if (frozen.phase === "failed") return { status: "failed", next: "Inspect partial work before starting a fresh operation" };
    if (frozen.phase === "issued") return { status: "inspect", next: next + " --outcome created|failed" };
    if (frozen.phase === "settled") return { status: "clear" };
    const gate = checkpoint(owner, operationId, frozen.phase);
    if (gate.status === "pending") return gate;
    frozen.phase = frozen.phase === "before" ? "issued" : "settled";
    save(owner, frozen);
    return frozen.phase === "issued" ? { status: "create", change, selection: frozen.selection, next } : gate;
  });
}

export function hasActions(input?: OperationInstructions): input is OperationInstructions {
  return !!input && !!(input.before.length || input.completed.length);
}

function activePath(owner: LifecycleOwner) {
  return safe(directory(owner), "active-apply");
}

type Active = { operationId: string; digest: string; allDone: boolean };
function active(owner: LifecycleOwner) {
  const file = activePath(owner);
  return existsSync(file) ? json<Active>(file) : undefined;
}

export function workflowStatus(cwd: string, change: string, snapshot?: InstructionSnapshot, done = false): {
  lifecycle?: { operationId?: string; pending: ActionKey[]; next?: string };
} {
  if (!snapshot?.runnerHooks && !hasActions(snapshot?.apply) && !hasActions(snapshot?.archive)) return {};
  const owner = localOwner(cwd, change);
  const operation = active(owner);
  const queues = histories(owner).map(history => history.queue);
  const actions = queues.flatMap(queue => pending(queue)?.key ?? []);
  const missing = done && operation && snapshot?.apply.completed.length &&
    !queues.some(q => q.operationId === operation.operationId && q.actions.some(a => a.key.hook === "change.apply.completed"));
  return { lifecycle: { operationId: operation?.operationId, pending: actions,
    ...(missing ? { next: `openspec-runner lifecycle advance ${change} --operation ${operation.operationId} --dry-run --json` } : {}) } };
}

export function applyGate(owner: LifecycleOwner, change: string, digest: string, state: "ready" | "all_done"): Gate {
  const current = active(owner);
  if (!current || current.digest !== digest) throw Object.assign(new Error("Start an approved lifecycle Apply operation"), {
    gate: { status: "required", next: `openspec-runner lifecycle start ${change} --kind apply --operation ID --dry-run --json` },
  });
  const { operationId, allDone } = current;
  const workflow = load(owner, operationId);
  if (workflow.kind !== "apply" || allDone && state === "ready") throw new Error("Start a fresh Apply operation after rollback");
  if (!allDone && workflow.input.before.length) {
    const entry = pending(readQueue(owner, operationId));
    if (entry) return { status: "pending", operationId, key: entry.key, next: `openspec-runner lifecycle history ${change} --json` };
  }
  if (state === "ready") {
    if (workflow.phase !== "before") throw new Error("Apply is complete; start a fresh operation");
    return { status: "clear" };
  }
  if (workflow.phase === "before") {
    workflow.phase = "completed";
    save(owner, workflow);
  }
  return checkpoint(owner, operationId, "completed");
}

export function requireClear(gate: Gate) {
  if (gate.status === "pending") throw Object.assign(new Error("Pending lifecycle action. " + gate.next), { gate });
}

export function localApply(owner: LifecycleOwner, runner: Runner, change: string, operationId: string, start: boolean, confirm?: string) {
  if (owner.kind !== "local" || runner.execution) throw new Error("Apply requires local coordinator authority");
  const root = runner.repo.root, plan = runner.plan(change), state = runner.read(change);
  const feature = readFeature(owner.stateDir, change);
  if (feature && (!feature.approval || feature.invalidated || feature.delegated || feature.archive ||
      feature.approval.fingerprint !== plan.fingerprint) || state && (state.transaction || state.fingerprint !== plan.fingerprint))
    throw new Error("Resolve the current plan and approval before Apply");
  assertCommitted(root, plan);
  const snapshot = runner.resolveInstructions(change);
  if (feature && feature.approval?.instructions?.digest !== snapshot?.digest || state && state.instructions?.digest !== snapshot?.digest)
    throw new Error("Effective instructions changed; renew approval");
  const raw = readiness(root, change, snapshot).instructions;
  if (!start && (active(owner)?.operationId !== operationId || active(owner)?.digest !== hashParts(plan.fingerprint, snapshot?.digest)))
    throw new Error("Stale Apply operation");
  const done = plan.tasks.every(t => state ? runner.satisfied(state, t.id) : t.completed);
  if (!done && raw.state === "all_done") throw new Error("Apply completion lacks integrated tasks");
  if (!snapshot || !hasActions(snapshot.apply)) {
    const token = hashParts(owner.scope, operationId, plan.fingerprint, done, start);
    if (confirm && confirm !== token) throw new Error("Stale Apply confirmation");
    return { status: "clear", token };
  }
  if (!done) implementationGate(owner.stateDir, plan);
  if (start && (state?.attempts.some(a => ["preparing", "manual", "launching", "running"].includes(a.phase)) ||
      feature?.jobs.some(featureActive))) throw new Error("Cannot replace Apply with an active worker");
  if (state && done && (git(state.integration.path, "rev-parse", "HEAD") !== state.head ||
      git(state.integration.path, "status", "--porcelain") ||
      !runner.plan(change, undefined, state.integration.path).tasks.every(t => t.completed)))
    throw new Error("Apply completion requires verified integration checkboxes");
  const identity = runner.actionIdentity(change);
  const digest = hashParts(plan.fingerprint, snapshot.digest);
  const token = () => hashParts(owner.scope, digest, operationId, start, done, identity, active(owner),
    histories(owner).map(h => [h.queue.operationId, h.queue.revision]));
  if (!confirm) return { token: token(), operationId, state: done ? "all_done" : "ready",
    before: done ? [] : snapshot.apply.before.map(a => a.title), completed: snapshot.apply.completed.map(a => a.title) };
  return runner.lock(() => {
    if (identity !== runner.actionIdentity(change) || runner.resolveInstructions(change)?.digest !== snapshot.digest ||
        localOwner(root, change).scope !== owner.scope || confirm !== token()) throw new Error("Stale Apply confirmation");
    const previous = active(owner);
    if (start) {
      if (previous && done && previous.digest === digest && workflowStatus(root, change, snapshot, true).lifecycle?.next)
        throw new Error("Advance the current Apply operation to release its pending completion first");
      if (previous && histories(owner).some(h => h.queue.operationId === previous.operationId && pending(h.queue)))
        throw new Error("Resolve pending lifecycle actions before a new Apply");
      if (existsSync(path(owner, operationId))) throw new Error("Use a fresh operation ID");
      reserve(owner, { operationId, kind: "apply", input: snapshot.apply, phase: "before" });
      atomic(activePath(owner), { operationId, digest, allDone: done });
    } else if (previous?.operationId !== operationId || previous.digest !== digest) throw new Error("Stale Apply operation");
    const authority = { ...owner, underRunnerLock: true };
    if (!active(owner)!.allDone && snapshot.apply.before.length) {
      const gate = checkpoint(authority, operationId, "before");
      if (gate.status === "pending") return gate;
    }
    return applyGate(authority, change, digest, done ? "all_done" : "ready");
  });
}

export function isApply(owner: LifecycleOwner, id: string) {
  return active(owner)?.operationId === id;
}

function scopeId(approval: ApprovalRecord, component?: string) {
  return "apply-" + hashParts(approval.id, component, (component ? approval.components[component] : approval).instructions?.digest);
}

export function portableWorkflows(snapshot: CoordinationSnapshot) {
  const facts = snapshot.records.filter((r): r is CoordinationEvent & Fact => r.kind === "event" &&
    (r.type === "lifecycle-started" || r.type === "lifecycle-transition")).sort((a, b) => a.sequence - b.sequence);
  return replayFacts(facts);
}

// Canonical acceptance and queue publication are separate commits. Status
// reconstructs the gap without reading mutable upstream instructions.
export function missingCompletions(store: CoordinationStore, snapshot: CoordinationSnapshot, approval: ApprovalRecord) {
  const { manifest, records, head } = snapshot;
  const scope = hashParts(manifest.storeId, manifest.featureId, manifest.sharedChange, approval.id, undefined, undefined);
  const workflows = portableWorkflows(snapshot);
  const missing = [];
  for (const component of [undefined, ...Object.keys(approval.components)]) {
    const input = (component ? approval.components[component] : approval).instructions?.apply;
    if (!input?.completed.length) continue;
    const operationId = scopeId(approval, component);
    const queue = workflows.get(hashParts(scope, operationId))?.queue;
    if (queue?.actions.some(entry => entry.key.hook === "change.apply.completed")) continue;
    if (input.before.length && (!queue || pending(queue))) continue;
    if (component) {
      const accepted = records.some(event => event.kind === "event" && event.type === "accepted" &&
        event.componentId === component && records.some(record => record.kind === "assignment" &&
          record.id === event.assignmentId && record.approvalId === approval.id));
      if (!accepted) continue;
    } else {
      const file = approval.contract.files.find(file => file.path.endsWith(`/changes/${manifest.sharedChange}/tasks.md`));
      if (!file || !records.some(event => event.kind === "event" && (event.type === "merged" ||
          event.type === "reviewed" && event.stage === "final" && event.approvalId === approval.id))) continue;
      const content = attempt(() => git(store.root, "show", head + ":" + file.path));
      if (!content || !tasksFrom(content).every(task => task.completed)) continue;
    }
    const next = shellCommand(["openspec-runner", "lifecycle", "advance", manifest.sharedChange, "--operation", operationId,
      "--store", store.root, "--feature", store.featureId, "--expected-head", head, "--dry-run", "--json"]);
    missing.push({ operationId, component, next });
  }
  return missing;
}

export function recoverCompletion(owner: LifecycleOwner, operationId: string, confirm?: string) {
  if (owner.kind !== "shared" || owner.component) throw new Error("Expected shared coordinator authority");
  const { store, expectedHead } = owner;
  const approvalId = store.status().approvalId;
  const snapshot = store.readSnapshot();
  const approval = snapshot.records.find((r): r is ApprovalRecord => r.kind === "approval" && r.id === approvalId);
  if (!approval || snapshot.head !== expectedHead) throw new Error("Stale coordination authority");
  const missing = missingCompletions(store, snapshot, approval).find(entry => entry.operationId === operationId);
  if (!missing) throw new Error("No outstanding canonical completion for this operation");
  const token = hashParts(owner.scope, store.root, expectedHead, operationId);
  if (!confirm) return { ...missing, token, checkpoint: "completed" };
  if (confirm !== token) throw new Error("Stale completion confirmation");
  return coordinatedApply(store, expectedHead, approval, missing.component, true);
}

export function assignmentEvidence(snapshot: CoordinationSnapshot, approval: ApprovalRecord, component: string) {
  const { storeId, featureId, sharedChange } = snapshot.manifest;
  const scope = hashParts(storeId, featureId, sharedChange, approval.id, undefined, undefined);
  const evidence = [];
  for (const id of [undefined, component]) {
    const input = (id ? approval.components[id] : approval).instructions?.apply;
    if (!hasActions(input)) continue;
    const operationId = scopeId(approval, id);
    if (input.before.length) {
      const queue = portableWorkflows(snapshot).get(hashParts(scope, operationId))?.queue;
      const required = buildQueue(scope, operationId, "change.apply.before", input.before);
      if (!queue || required.actions.some(({ key }, i) => queue.actions[i]?.key.digest !== key.digest ||
          queue.actions[i].key.hook !== key.hook || pending({ ...queue, actions: [queue.actions[i]] })))
        throw new Error("Missing approved Apply before evidence");
    }
    evidence.push({ operationId, scope });
  }
  return evidence;
}

export function coordinatedApply(store: CoordinationStore, expectedHead: string, approval: ApprovalRecord, component?: string, completed = false): Gate {
  const input = (component ? approval.components[component] : approval).instructions?.apply;
  if (!hasActions(input)) return { status: "clear" };
  const owner = sharedOwner(store, expectedHead);
  const id = scopeId(approval, component);
  if (!completed) return beginWorkflow(owner, "apply", id, input);
  if (!input.completed.length) return { status: "clear" };
  if (!existsSync(path(owner, id))) {
    // A successor with handed-off private receipts can rebuild from the approved snapshot.
    if (input.before.length && pending(readQueue(owner, id))) throw new Error("Pending Apply before checkpoint");
    save(owner, { kind: "apply", operationId: id, input, phase: "completed" });
  }
  return checkpoint(owner, id, "completed");
}

export function assertArchiveDestination(cwd: string, change: string) {
  const today = new Date().toISOString().slice(0, 10);
  const archive = safe(cwd, "openspec", "changes", "archive");
  if (existsSync(resolve(archive, today + "-" + change)) || existsSync(resolve(archive, change)))
    throw new Error("Archive destination collision; inspect the existing archive before proceeding");
}

export function archiveGate(owner: LifecycleOwner, targetId: string, operationId: string, at: Checkpoint, input: OperationInstructions): Gate {
  const id = "archive-" + hashParts(operationId, targetId);
  if (at === "before") return beginWorkflow(owner, "archive", id, input);
  if (load(owner, id).kind !== "archive") throw new Error("Missing archive reservation");
  return checkpoint(owner, id, "completed");
}
