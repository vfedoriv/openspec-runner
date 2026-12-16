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
