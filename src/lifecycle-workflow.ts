import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { atomic, json, locked } from "./system.js";
import { buildQueue, hashParts, pending, reference, type ActionKey } from "./lifecycle-actions.js";
import { directory, histories, localOwner, safe, startQueue, type LifecycleOwner } from "./lifecycle-journal.js";
import { decodeInstructions, readOpenSpecJson, type OperationInstructions } from "./openspec-instructions.js";
import { samePath } from "./platform-paths.js";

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
  return { status: "pending", operationId, key: current.key, next: `openspec-runner lifecycle history ${change} --json` };
}

export function creation(owner: LifecycleOwner, cwd: string, operationId: string, start: boolean,
  selection: Selection, outcome?: string, confirm?: string) {
  if (owner.kind !== "local" || !owner.change || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(owner.change)) throw new Error("Expected local kebab-case change");
  const change = owner.change;
  const prior = existsSync(path(owner, operationId)) ? load(owner, operationId) : undefined;
  if (start === !!prior || prior && prior.kind !== "create") throw new Error("Use advance for an existing creation or start with a fresh ID");
  if (selection.preset && selection.schema || !start && (selection.preset || selection.schema)) throw new Error("Choose one creation selector at start");
  const { preset, schema } = prior?.selection ?? selection;
  if (preset) reference(preset);
  if (schema) reference(schema);
  if (outcome && (prior?.phase !== "issued" || !["created", "failed"].includes(outcome))) throw new Error("Unexpected creation outcome");
  const verify = (raw: Record<string, any>) => {
    if (raw.root !== undefined && (typeof raw.root?.path !== "string" || !samePath(raw.root.path, cwd))) throw new Error("Wrong creation project");
  };
  let workflow = prior;
  if (!prior || prior.phase === "before") {
    if (existsSync(resolve(cwd, "openspec/changes", change))) throw new Error("Existing change requires inspection");
    const raw = readOpenSpecJson(cwd, ["instructions", "create", ...(preset ? ["--preset", preset] : schema ? ["--schema", schema] : []), "--json"]);
    verify(raw);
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
  const token = () => hashParts(owner.scope, cwd, frozen, outcome, revision());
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

import type { Runner } from "./runner.js";
import { readFeature } from "./feature-state.js";
import { assertCommitted, readiness } from "./plan.js";
import { readQueue } from "./lifecycle-journal.js";
import type { InstructionSnapshot } from "./openspec-snapshot.js";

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

export function workflowStatus(cwd: string, change: string, snapshot?: InstructionSnapshot): { lifecycle?: { operationId?: string; pending: ActionKey[] } } {
  if (!hasActions(snapshot?.apply) && !hasActions(snapshot?.archive)) return {};
  const owner = localOwner(cwd, change);
  const operation = active(owner);
  return { lifecycle: { operationId: operation?.operationId,
    pending: histories(owner).flatMap(({ queue }) => pending(queue)?.key ?? []) } };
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
  const done = plan.tasks.every(t => state ? runner.satisfied(state, t.id) : t.completed);
  if (!done && raw.state === "all_done") throw new Error("Apply completion lacks integrated tasks");
  if (!snapshot || !hasActions(snapshot.apply)) return { status: "clear", token: hashParts(owner.scope, operationId, plan.fingerprint) };
  const digest = hashParts(plan.fingerprint, snapshot.digest);
  const token = () => hashParts(owner.scope, digest, operationId, start, done, state?.head, active(owner),
    histories(owner).map(h => [h.queue.operationId, h.queue.revision]));
  if (!confirm) return { token: token(), operationId, state: done ? "all_done" : "ready",
    before: done ? [] : snapshot.apply.before.map(a => a.title), completed: snapshot.apply.completed.map(a => a.title) };
  locked(folder(owner), () => {
    if (confirm !== token()) throw new Error("Stale Apply confirmation");
    const previous = active(owner);
    if (start) {
      if (previous && histories(owner).some(h => h.queue.operationId === previous.operationId && pending(h.queue)))
        throw new Error("Resolve pending lifecycle actions before a new Apply");
      if (existsSync(path(owner, operationId))) throw new Error("Use a fresh operation ID");
      reserve(owner, { operationId, kind: "apply", input: snapshot.apply, phase: "before" });
      atomic(activePath(owner), { operationId, digest, allDone: done });
    } else if (previous?.operationId !== operationId || previous.digest !== digest) throw new Error("Stale Apply operation");
  });
  if (!active(owner)!.allDone && snapshot.apply.before.length) {
    const gate = checkpoint(owner, operationId, "before");
    if (gate.status === "pending") return gate;
  }
  return applyGate(owner, change, digest, done ? "all_done" : "ready");
}

export function isApply(owner: LifecycleOwner, id: string) {
  return active(owner)?.operationId === id;
}

import type { ApprovalRecord, CoordinationEvent, CoordinationSnapshot, CoordinationStore } from "./coordination-state.js";
import { replayFacts, type Fact } from "./lifecycle-actions.js";
import { sharedOwner } from "./lifecycle-journal.js";

function scopeId(approval: ApprovalRecord, component?: string) {
  return "apply-" + hashParts(approval.id, component, (component ? approval.components[component] : approval).instructions?.digest);
}

export function portableWorkflows(snapshot: CoordinationSnapshot) {
  const facts = snapshot.records.filter((r): r is CoordinationEvent & Fact => r.kind === "event" &&
    (r.type === "lifecycle-started" || r.type === "lifecycle-transition")).sort((a, b) => a.sequence - b.sequence);
  return replayFacts(facts);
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
