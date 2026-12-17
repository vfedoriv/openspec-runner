import { runnerOperation, eventQueue, observedEvents, offerRunnerEvent, nextRunnerEvent } from "./runner-hooks.js";
import { Runner } from "./runner.js";
import { creation, localApply, isApply, recoverCompletion } from "./lifecycle-workflow.js";
import { parseArgs } from "node:util";
import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CoordinationStore, stableDigest } from "./coordination-state.js";
import { closed, pending, reference, type ActionEvent, type Queue } from "./lifecycle-actions.js";
import { appendAction, histories, localOwner, previewAction, readQueue, sharedOwner, type LifecycleOwner } from "./lifecycle-journal.js";

function describe(queue: Queue, head?: string) {
  const { operationId, revision } = queue;
  const current = pending(queue);
  if (!current) return { operationId, revision, pending: null };
  const { key, action, state } = current;
  const options = state === "offered" ? ["accept", "decline"] : state === "ready" ? ["claim"]
    : [...(state === "claimed" ? ["done", "failed"] : []), "confirm-done", "skip", "retry"];
  const token = stableDigest({ value: [key, revision, state, head ?? null] });
  return { operationId, revision, pending: { key, revision, state, title: action.title, description: action.description, mode: action.mode, options, token } };
}

function request(verb: string, path: string, queue: Queue): ActionEvent {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > 16384) throw new Error("Expected a small JSON input file");
  const input = JSON.parse(readFileSync(path, "utf8"));
  const current = pending(queue);
  if (!current) throw new Error("Lifecycle operation already settled");
  const common = ["key", "actor", "revision"];
  const { key, actor, revision } = input;
  if (key?.operationId !== queue.operationId) throw new Error("Wrong lifecycle operation");
  const from = current.state;
  const base = { key, actor, revision, from };
  if (verb === "decide" && from === "offered") {
    closed(input, [...common, "decision"]);
    if (input.decision === "accept" || input.decision === "decline") {
      return { ...base, to: input.decision === "accept" ? "ready" : "declined" };
    }
  } else if (verb === "claim" && from === "ready") {
    closed(input, common);
    return { ...base, to: "claimed" };
  } else if (verb === "report" && from === "claimed") {
    closed(input, [...common, "outcome", "evidence"]);
    if (input.outcome === "done" || input.outcome === "failed") return { ...base, to: input.outcome, evidence: input.evidence };
  } else if (verb === "recover" && ["claimed", "failed", "uncertain"].includes(from)) {
    closed(input, [...common, "resolution", "evidence", "reason"]);
    const { resolution, evidence, reason } = input;
    reference(reason);
    reference(evidence);
    if (["confirm-done", "skip", "retry"].includes(resolution)) {
      return { ...base, to: resolution === "retry" ? "ready" : resolution === "skip" ? "skipped" : "done", evidence, reason };
    }
  }
  throw new Error("Invalid lifecycle request for current state; inspect history before recovery");
}

export function lifecycleCommand(args: string[], cwd: string): void {
  const { values: v, positionals, tokens } = parseArgs({ args, allowPositionals: true, tokens: true, options: {
    kind: { type: "string" }, outcome: { type: "string" }, preset: { type: "string" }, schema: { type: "string" },
    json: { type: "boolean" }, "dry-run": { type: "boolean" }, confirm: { type: "string" },
    operation: { type: "string" }, file: { type: "string" }, store: { type: "string" },
    feature: { type: "string" }, "expected-head": { type: "string" }, component: { type: "string" }, assignment: { type: "string" },
  } });
  const [verb, change] = positionals;
  if (positionals.length !== 2 || !v.json || tokens.filter(t => t.kind === "option").length !== Object.keys(v).length ||
      Object.values(v).includes("")) throw new Error("Expected lifecycle ACTION CHANGE with unique options and --json");
  reference(change);
  let owner: LifecycleOwner;
  if (v.store) {
    if (!v.feature || !v["expected-head"]) throw new Error("Shared lifecycle requires --feature and --expected-head");
    const root = resolve(cwd, v.store);
    const store = new CoordinationStore({ root, featureId: v.feature });
    if (store.root !== root) throw new Error("Expected canonical Store checkout root");
    owner = sharedOwner(store, v["expected-head"], v.component, v.assignment);
    const manifest = store.readManifest();
    if (change !== (v.component ? manifest.components[v.component].change : manifest.sharedChange)) throw new Error("Wrong lifecycle change");
  } else {
    if (v.feature || v.component || v.assignment || v["expected-head"]) throw new Error("Missing --store");
    owner = localOwner(cwd, change);
  }
  const head = () => owner.kind === "shared" ? owner.store.readSnapshot().head : undefined;
  const print = (result: object) => console.log(JSON.stringify(result, null, 2));
  if (verb === "start" || verb === "advance") {
    if (v.file || !v.operation || !!v.confirm === !!v["dry-run"] || (verb === "start" ? !["create", "apply"].includes(v.kind ?? "") : v.kind))
      throw new Error("Expected workflow kind at start, --operation and either --dry-run or --confirm");
    if (verb === "advance" && /^runner-[a-f0-9]{64}$/.test(v.operation)) {
      if (v.preset || v.schema || v.outcome) throw new Error("Unexpected runner event option");
      const event = nextRunnerEvent(owner, observedEvents(owner, cwd));
      if (!event || runnerOperation(event) !== v.operation) throw new Error("Stale or out-of-order runner event");
      const queue = histories(owner).find(h => h.queue.operationId === v.operation)?.queue ?? eventQueue(event);
      const token = stableDigest({ value: [owner.scope, queue.operationId, queue.revision, v["expected-head"] ?? null] });
      if (!v.confirm) return print({ ...describe(queue), evidenceId: event.evidenceId, token });
      if (v.confirm !== token) throw new Error("Stale runner event preview");
      return print({ ...offerRunnerEvent(owner, event), head: head() });
    }
    if (owner.kind === "shared") {
      if (verb !== "advance" || v.preset || v.schema || v.outcome) throw new Error("Shared Apply starts with assignment");
      return print({ ...recoverCompletion(owner, v.operation, v.confirm), head: head() });
    }
    const apply = v.kind === "apply" || verb === "advance" && isApply(owner, v.operation);
    if (apply && (v.preset || v.schema || v.outcome)) throw new Error("Unexpected Apply option");
    const result = apply ? localApply(owner, new Runner(cwd), change, v.operation, verb === "start", v.confirm) : creation(owner, cwd, v.operation, verb === "start", { preset: v.preset, schema: v.schema }, v.outcome, v.confirm);
    if ("status" in result && (result.status === "inspect" || result.status === "failed" ||
        "key" in result && result.key.hook.endsWith(".before"))) process.exitCode = 1;
    return print(result);
  }
  if (v.kind || v.outcome || v.schema || v.preset) throw new Error("Unexpected workflow option");
  if (verb === "list" || verb === "history") {
    if (v.file || v.operation || v.confirm || v["dry-run"]) throw new Error("Unexpected lifecycle read option");
    const observations = observedEvents(owner, cwd);
    const next = nextRunnerEvent(owner, observations);
    const runnerEvents = observations.map(event => {
      const { hook, evidenceId, digest, task } = event;
      return { hook, evidenceId, digest, task, operationId: runnerOperation(event), next: event === next,
        actions: event.actions.map(({ id, title, description, mode }) => ({ id, title, description, mode })) };
    });
    const operations = histories(owner).map(({ queue, events }) => ({
      ...describe(queue, v["expected-head"]), ...(verb === "history" ? { events } : {}),
    }));
    return print({ change, head: v["expected-head"], operations, ...(runnerEvents.length ? { runnerEvents } : {}) });
  }
  if (!v.operation || !v.file || !!v.confirm === !!v["dry-run"]) throw new Error("Expected --operation, --file and either --dry-run or --confirm");
  const queue = readQueue(owner, v.operation);
  const event = request(verb, resolve(cwd, v.file), queue);
  if (owner.kind === "local" && verb === "claim" && event.key.hook === "change.apply.before")
    localApply(owner, new Runner(cwd), change, v.operation, false);
  if (!v.confirm) {
    const token = previewAction(owner, event);
    return print({ ...describe(queue, v["expected-head"]), event, token });
  }
  const result = appendAction(owner, event, v.confirm);
  const updated = head();
  print({ ...describe(result, updated), head: updated, ...(verb === "claim" ? { instructions: pending(result)!.action.instructions } : {}) });
}
