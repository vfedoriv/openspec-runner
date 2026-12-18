import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Action } from "./openspec-instructions.js";

export type ActionKey = { scope: string; operationId: string; hook: string; index: number; digest: string };
export type ActionState = "offered" | "ready" | "claimed" | "done" | "declined" | "failed" | "uncertain" | "skipped";
export type ActionEvent = {
  key: ActionKey; from: ActionState; to: ActionState; actor: string;
  revision: number; evidence?: string; reason?: string;
};
export type Queue = {
  operationId: string; revision: number;
  actions: { key: ActionKey; action: Action; state: ActionState; claimant?: string }[];
};

export function hashParts(...parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function buildQueue(scope: string, operationId: string, hook: string, actions: Action[]): Queue {
  return { operationId, revision: 0, actions: actions.map((action, index) => {
    const { id, mode, title, description, instructions } = action;
    if (!["auto", "suggest"].includes(mode) || ![scope, operationId, hook, id, title, instructions].every(
      value => typeof value === "string" && value.trim()) || (description !== undefined && typeof description !== "string")) {
      throw new Error("Invalid lifecycle action or mode");
    }
    const digest = hashParts(id, mode, title, description, instructions);
    return { key: { scope, operationId, hook, index, digest }, action: { ...action }, state: mode === "auto" ? "ready" : "offered" };
  }) };
}

export function pending(queue: Queue) {
  return queue.actions.find(entry => !["done", "declined", "skipped"].includes(entry.state));
}

export function reference(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._@#-]{0,95}$/.test(value)) {
    throw new Error("Expected a short lifecycle reference");
  }
}

export function transition(queue: Queue, event: ActionEvent): Queue {
  const current = pending(queue);
  const { key, from, to, actor, revision, evidence, reason } = event;
  if (!current || !isDeepStrictEqual(key, current.key) || from !== current.state || revision !== queue.revision) {
    throw new Error("Stale or out-of-order lifecycle event");
  }
  reference(actor);
  const recovery = from === "uncertain" || from === "failed";
  const report = from === "claimed" && (to === "done" || to === "failed");
  if (report && current.claimant !== actor) throw new Error("Only the claimant may report");
  if (!(from === "offered" && (to === "ready" || to === "declined") ||
        from === "ready" && to === "claimed" || report || from === "claimed" && to === "uncertain" ||
        recovery && ["done", "skipped", "ready"].includes(to))) {
    throw new Error("Invalid lifecycle transition; recover an interrupted claim first");
  }
  if (report || recovery) reference(evidence);
  else if (evidence !== undefined) throw new Error("Unexpected evidence");
  if (recovery) reference(reason);
  else if (reason !== undefined) throw new Error("Unexpected reason");
  return { ...queue, revision: revision + 1, actions: queue.actions.map(entry => entry === current
    ? { key: entry.key, action: entry.action, state: to, ...(to === "claimed" ? { claimant: actor } : {}) }
    : entry) };
}

export type Start = {
  scope: string; operationId: string; hook: string;
  entries: { mode: Action["mode"]; digest: string }[];
};
export type Fact = { type: "lifecycle-started"; start: Start } | { type: "lifecycle-transition"; event: ActionEvent };

export function portableStart(queue: Queue): Start {
  const first = queue.actions[0];
  if (!first) throw new Error("Cannot reserve an empty lifecycle queue");
  return { scope: first.key.scope, operationId: queue.operationId, hook: first.key.hook,
    entries: queue.actions.map(({ action, key }) => ({ mode: action.mode, digest: key.digest })) };
}

export function checkpoints(queue: Queue): Queue[] {
  const groups: Queue[] = [];
  for (const entry of queue.actions) {
    if (groups.at(-1)?.actions[0].key.hook !== entry.key.hook) groups.push({ operationId: queue.operationId, revision: 0, actions: [] });
    groups.at(-1)!.actions.push(entry);
  }
  return groups;
}

export function extendQueue(queue: Queue, next: Queue): Queue {
  if (pending(queue) || queue.actions.some(a => a.key.hook === next.actions[0].key.hook)) {
    throw new Error("Repeated or premature lifecycle checkpoint");
  }
  return { ...queue, actions: [...queue.actions, ...next.actions] };
}

export function closed(value: unknown, fields: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(k => !fields.includes(k))) {
    throw new Error("Unexpected lifecycle field");
  }
}

export function validateEvent(event: ActionEvent) {
  closed(event, ["key", "from", "to", "actor", "revision", "evidence", "reason"]);
  closed(event.key, ["scope", "operationId", "hook", "index", "digest"]);
  reference(event.key.operationId);
  reference(event.key.hook);
  reference(event.actor);
  if (event.reason !== undefined) reference(event.reason);
  if (event.evidence !== undefined) reference(event.evidence);
  const states = ["offered", "ready", "claimed", "done", "declined", "failed", "uncertain", "skipped"];
  if (!states.includes(event.from) || !states.includes(event.to) || !Number.isSafeInteger(event.revision) ||
      event.revision < 0 || !Number.isSafeInteger(event.key.index) || event.key.index < 0 ||
      typeof event.key.digest !== "string" || !/^[a-f0-9]{64}$/.test(event.key.digest)) throw new Error("Invalid lifecycle event");
}

export function portableQueue(start: Start): Queue {
  closed(start, ["scope", "operationId", "hook", "entries"]);
  reference(start.operationId);
  reference(start.hook);
  const { scope, operationId, hook, entries } = start;
  if (!Array.isArray(entries) || !entries.length) throw new Error("Invalid lifecycle start");
  return { operationId, revision: 0, actions: entries.map((entry, index) => {
    closed(entry, ["mode", "digest"]);
    const { mode, digest } = entry;
    if (!["auto", "suggest"].includes(mode) || typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new Error("Invalid lifecycle entry");
    }
    return { key: { scope, operationId, hook, index, digest }, state: mode === "auto" ? "ready" : "offered",
      action: { id: digest, mode, title: "Private coordinator action", instructions: "" } };
  }) };
}

export function publication(featureId: string, fact: Fact) {
  const start = fact.type === "lifecycle-started";
  const key = start ? fact.start : fact.event.key;
  const revision = start ? 0 : fact.event.revision + 1;
  const digest = hashParts(featureId, key.scope, key.operationId, key.hook, revision);
  return { id: "lc-" + digest, operationId: "publish-" + digest };
}

export function validateFact(record: Fact & { featureId: string; id: string; operationId: string }) {
  if (record.type === "lifecycle-started") portableQueue(record.start);
  else validateEvent(record.event);
  const key = record.type === "lifecycle-started" ? record.start : record.event.key;
  const ids = publication(record.featureId, record);
  if (typeof key.scope !== "string" || !/^[a-f0-9]{64}$/.test(key.scope) ||
      ids.id !== record.id || ids.operationId !== record.operationId || record.operationId === key.operationId) {
    throw new Error("Invalid lifecycle publication identity");
  }
}

export function replayFacts(facts: Fact[]) {
  const workflows = new Map<string, { queue: Queue; events: ActionEvent[] }>();
  for (const fact of facts) {
    const key = fact.type === "lifecycle-started" ? fact.start : fact.event.key;
    const id = hashParts(key.scope, key.operationId);
    const prior = workflows.get(id);
    if (fact.type === "lifecycle-started") {
      const next = portableQueue(fact.start);
      if (prior) prior.queue = extendQueue(prior.queue, next);
      else workflows.set(id, { queue: next, events: [] });
    } else {
      if (!prior) throw new Error("Missing lifecycle start");
      prior.queue = transition(prior.queue, fact.event);
      prior.events.push(fact.event);
    }
  }
  return workflows;
}
