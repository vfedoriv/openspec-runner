import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { atomic, json, locked } from "./system.js";
import { buildQueue, hashParts, pending, reference, type ActionKey } from "./lifecycle-actions.js";
import { directory, histories, safe, startQueue, type LifecycleOwner } from "./lifecycle-journal.js";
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
