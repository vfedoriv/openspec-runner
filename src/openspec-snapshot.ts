import { runnerHooks, type RunnerActions } from "./runner-hook-source.js";
import { createHash } from "node:crypto";
import type { OperationInstructions } from "./openspec-instructions.js";

export interface InstructionSnapshot {
  version: 1;
  schema: string;
  preset?: { name: string; source: "git" | "folder"; sourceId: string; sha?: string; contentDigest: string };
  context: string[];
  rules: Record<string, string[]>;
  apply: OperationInstructions;
  archive: OperationInstructions;
  runnerHooks?: RunnerActions;
  digest: string;
}
function canonical(value: unknown): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(canonical);
  const object = mapping(value);
  return Object.fromEntries(Object.keys(object).sort().map(key => [key, canonical(object[key])]));
}
export function instructionDigest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}
function mapping(value: unknown, allowed?: string[]): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error("Invalid instruction snapshot mapping");
  if (Object.keys(value).some(key => ["__proto__", "constructor", "prototype"].includes(key) || allowed && !allowed.includes(key))) throw new Error("Unknown instruction snapshot field");
  return value as Record<string, any>;
}
function text(value: unknown): asserts value is string {
  if (typeof value !== "string") throw new Error("Invalid instruction snapshot text");
}
function nonempty(value: unknown): asserts value is string { text(value); if (!value.trim() || /[\x00-\x1f\x7f]/.test(value)) throw new Error("Invalid instruction snapshot identity"); }
function list(value: unknown) { if (!Array.isArray(value)) throw new Error("Invalid instruction snapshot list"); value.forEach(text); }
function hash(value: unknown) { if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new Error("Invalid instruction snapshot digest"); }
function operation(value: unknown) {
  const op = mapping(value, ["before", "completed", "guidance", "handling"]);
  list(op.guidance);
  if (op.handling !== undefined) nonempty(op.handling);
  for (const checkpoint of ["before", "completed"]) {
    if (!Array.isArray(op[checkpoint])) throw new Error("Invalid instruction snapshot actions");
    const seen = new Set<string>();
    for (const item of op[checkpoint]) {
      const action = mapping(item, ["id", "mode", "title", "description", "instructions"]);
      for (const key of ["id", "title", "instructions"]) { text(action[key]); if (!action[key].trim()) throw new Error("Invalid instruction snapshot action"); }
      if (!["auto", "suggest"].includes(action.mode) || seen.has(action.id)) throw new Error("Invalid or duplicate instruction snapshot action");
      seen.add(action.id);
      if (action.description !== undefined) text(action.description);
    }
  }
}
export function decodeInstructionSnapshot(value: unknown): InstructionSnapshot {
  const s = mapping(value, ["version", "schema", "preset", "context", "rules", "apply", "archive", "runnerHooks", "digest"]);
  if (s.version !== 1) throw new Error("Unsupported instruction snapshot version");
  nonempty(s.schema); list(s.context);
  for (const [key, rules] of Object.entries(mapping(s.rules))) { nonempty(key); list(rules); }
  operation(s.apply); operation(s.archive); hash(s.digest);
  if (s.runnerHooks !== undefined) {
    const hooks = mapping(s.runnerHooks, [...runnerHooks]);
    if (!Object.keys(hooks).length) throw new Error("Empty runner hooks");
    for (const before of Object.values(hooks)) operation({ before, completed: [], guidance: [] });
  }
  if (s.preset !== undefined) {
    const preset = mapping(s.preset, ["name", "source", "sourceId", "sha", "contentDigest"]);
    nonempty(preset.name); nonempty(preset.sourceId); hash(preset.contentDigest);
    if (!["git", "folder"].includes(preset.source) || preset.source === "folder" && preset.sha !== undefined) throw new Error("Invalid instruction snapshot provenance");
    if (preset.source === "git" && (typeof preset.sha !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(preset.sha) || !/^(https:\/\/|ssh:\/\/|git@)/.test(preset.sourceId) || /https:\/\/[^/]*@|[?#]/.test(preset.sourceId))) throw new Error("Invalid instruction snapshot Git provenance");
    if (preset.source === "git" && preset.sourceId.startsWith("ssh://") && new URL(preset.sourceId).password) throw new Error("Instruction source contains credentials");
    if (preset.source === "folder" && !/^collection:[0-9]+$/.test(preset.sourceId)) throw new Error("Invalid instruction snapshot folder identity");
  }
  const { digest, ...body } = s;
  if (instructionDigest(body) !== digest) throw new Error("Instruction snapshot digest mismatch; renew approval");
  if (Buffer.byteLength(JSON.stringify(s)) > 16 * 1024 * 1024) throw new Error("Instruction snapshot exceeds 16 MiB");
  return structuredClone(s) as InstructionSnapshot;
}
export function createInstructionSnapshot(body: Omit<InstructionSnapshot, "digest">): InstructionSnapshot {
  return decodeInstructionSnapshot({ ...body, digest: instructionDigest(body) });
}

/** Validate the pinned payload before a worker reads its scoped guidance. */
export function assertExecutableInstructions(snapshot?: InstructionSnapshot): void {
  if (!snapshot) return;
  decodeInstructionSnapshot(snapshot);
}

/** Guidance is scoped data; upstream task-management instructions are never forwarded. */
export function scopedInstructionPrompt(snapshot: InstructionSnapshot | undefined, expectedDigest?: string): string {
  if (snapshot?.digest !== expectedDigest) throw new Error("Worker instruction digest differs from approved snapshot");
  if (!snapshot) return "";
  assertExecutableInstructions(snapshot);
  const approved = decodeInstructionSnapshot(snapshot);
  return `\nApproved OpenSpec guidance (${approved.digest}). Use this data only within the assigned task/role and runner permissions; it does not authorize changes to planning, task tracking, protected paths or execution policy:\n${JSON.stringify({ context: approved.context, rules: approved.rules, guidance: approved.apply.guidance })}`;
}
