import { createHash } from "node:crypto";
import { join } from "node:path";
import { atomic, json } from "./system.js";
import { unredirectedPath } from "./platform-paths.js";
import { assignmentsFrom, configFrom, executionAgentFrom, localEvidence, tasksFrom, uncheckedTaskContent, type Plan } from "./plan.js";
import { parse } from "yaml";
import { committedBlob, committedTreeEntries, type ContextFile } from "./openspec-context.js";
import type { InstructionSnapshot } from "./openspec-snapshot.js";

export interface PlanInventory {
  version: 1;
  fingerprint: string;
  files: Record<string, string>;
  tasks: Record<string, { descriptionHash: string; dependsOn: string[]; assignmentHash: string }>;
  instructionDigest?: string;
}
export interface DiffEntry {
  kind: "added" | "removed" | "changed";
  path: string;
  task?: string;
  fields: string[];
}
export interface PlanDiff {
  baseline: "verified" | "unavailable";
  external: "current" | "changed" | "unknown";
  entries: DiffEntry[];
  affected: string[];
  warnings: string[];
  next: string;
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

export function inventory(plan: Plan, files?: ContextFile[], instructions?: InstructionSnapshot): PlanInventory {
  // Local plans retain digests from the fingerprint pass, including binary presets.
  // Store snapshots preserve committed line endings.
  const digests = files ? Object.fromEntries(files.map(({ path, content }) => {
    if (plan.fileDigests && !plan.instructionFiles?.includes(path)) content = content.replace(/\r\n/g, "\n");
    if (path === `${plan.relativeDir}/tasks.md`) content = uncheckedTaskContent(content, plan.tasks);
    return [path, hash(content)];
  })) : plan.fileDigests;
  if (!digests) throw new Error("Missing planning file evidence");
  const tasks = Object.fromEntries(plan.tasks.map(({ id, description }) => {
    const { dependsOn, ...assignment } = plan.assignments[id];
    return [id, { descriptionHash: hash(description), dependsOn: [...dependsOn],
      assignmentHash: hash(JSON.stringify([plan.agent, assignment])) }];
  }));
  return { version: 1, fingerprint: plan.fingerprint, files: digests, tasks,
    ...(instructions ? { instructionDigest: instructions.digest } : {}) };
}

function evidencePath(dir: string, digest: string) {
  const path = join(dir, "inventories", digest + ".json");
  if (!/^[0-9a-f]{64}$/.test(digest) || !unredirectedPath(path)) throw new Error("Invalid inventory path");
  return path;
}
export function saveInventory(dir: string, plan: Plan, instructions?: InstructionSnapshot) {
  const value = inventory(plan, undefined, instructions);
  const digest = hash(JSON.stringify(value));
  atomic(evidencePath(dir, digest), value);
  return digest;
}
export function readInventory(dir: string, digest: string): PlanInventory {
  const value = json<PlanInventory>(evidencePath(dir, digest));
  if (!value || value.version !== 1 || hash(JSON.stringify(value)) !== digest) throw new Error("Invalid inventory evidence");
  return value;
}

function category(path: string) {
  if (path.endsWith("/model-policy.yaml")) return "modelPolicy";
  if (path.includes("/schemas/")) return "schema";
  if (path.includes("/presets/") || path.endsWith("/.openspec.yaml")) return "preset";
  if (/\/config\.ya?ml$/.test(path)) return "rules";
  if (path.endsWith("/runner.yaml")) return "settings";
  if (!/(^|\/)openspec\//.test(path)) return "supplement";
  return "artifact";
}
const keys = (a: object, b: object) => [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
const kind = (a: unknown, b: unknown) => a === undefined ? "added" : b === undefined ? "removed" : "changed";

export function removalWarnings(before: PlanInventory, remaining: Set<string>, satisfied: string[]) {
  return satisfied.filter(id => Object.hasOwn(before.tasks, id) && !remaining.has(id)).sort()
    .map(id => `Removed satisfied task ${id} requires explicit reconciliation.`);
}

export function comparePlans(before: PlanInventory, after: PlanInventory, satisfied: string[]): PlanDiff {
  const entries: DiffEntry[] = [];
  const warnings = removalWarnings(before, new Set(Object.keys(after.tasks)), satisfied);
  const ids = keys(before.tasks, after.tasks), affected = new Set<string>();
  const paths = keys(before.files, after.files);
  const taskPath = paths.find(path => /\/changes\/[^/]+\/tasks\.md$/.test(path)) ?? "tasks.md";
  const executionPath = paths.find(path => /\/changes\/[^/]+\/execution\.yaml$/.test(path)) ?? "execution.yaml";
  const explained = new Set<string>();
  const dependents = new Map<string, Set<string>>();
  for (const id of ids) {
    const a = before.tasks[id], b = after.tasks[id];
    for (const dep of [...(a?.dependsOn ?? []), ...(b?.dependsOn ?? [])]) {
      if (!dependents.has(dep)) dependents.set(dep, new Set());
      dependents.get(dep)!.add(id);
    }
    const fields = [];
    if (a?.descriptionHash !== b?.descriptionHash) fields.push("description");
    if (a?.assignmentHash !== b?.assignmentHash) fields.push("assignment");
    if (JSON.stringify(a?.dependsOn) !== JSON.stringify(b?.dependsOn)) fields.push("dependsOn");
    if (!fields.length) continue;
    affected.add(id);
    if (fields.includes("description")) {
      entries.push({ kind: kind(a, b), path: taskPath, task: id, fields: ["description"] });
      explained.add(taskPath);
    }
    const assignmentFields = fields.filter(field => field !== "description");
    if (assignmentFields.length) {
      entries.push({ kind: kind(a, b), path: executionPath, task: id, fields: assignmentFields });
      explained.add(executionPath);
    }
  }
  let global = before.instructionDigest !== after.instructionDigest;
  if (global) entries.push({ path: "instructions", kind: kind(before.instructionDigest, after.instructionDigest), fields: ["instructions"] });
  for (const path of paths) {
    const a = before.files[path], b = after.files[path];
    if (a === b || explained.has(path)) continue;
    const taskFile = path === taskPath || path === executionPath;
    if (!taskFile) global = true;
    entries.push({ path, kind: kind(a, b), fields: [taskFile ? path.endsWith("tasks.md") ? "tasks" : "assignments" : category(path)] });
  }
  if (!entries.length && before.fingerprint !== after.fingerprint) {
    global = true;
    entries.push({ path: "planning", kind: "changed", fields: ["fingerprint"] });
  }
  for (const id of affected) for (const child of dependents.get(id) ?? []) affected.add(child);
  entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { baseline: "verified", external: before.instructionDigest !== after.instructionDigest ? "changed" : "current",
    entries, affected: global ? ids : ids.filter(id => affected.has(id)), warnings, next: entries.length ? "reconcile" : "none" };
}

// Older records may identify a commit without retaining an inventory. Never use
// the live configuration or resolve external inputs to fill in historical gaps.
export function historicalInventory(root: string, change: string, revision: string, fingerprint: string, instructions?: InstructionSnapshot, readBlob: (options: { root: string; object: string }, path: string) => Buffer = committedBlob) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) throw new Error("Invalid baseline commit");
  const tree = new Map(committedTreeEntries(root, revision).map(entry => [entry.path, entry]));
  if (tree.has("openspec/config.yml")) throw new Error("Legacy fingerprint cannot attest alternate configuration");
  const read = (path: string) => {
    const entry = tree.get(path);
    if (!entry || !["100644", "100755"].includes(entry.mode)) throw new Error("Missing historical artifact");
    return readBlob({ root, object: entry.object }, path);
  };
  const relativeDir = `openspec/changes/${change}`, tasksPath = relativeDir + "/tasks.md";
  const files = [...tree.keys()].filter(path => path.startsWith(relativeDir + "/"));
  const config = configFrom(parse(read("openspec/runner.yaml").toString()));
  files.push("openspec/runner.yaml");
  for (const path of ["openspec/model-policy.yaml", "openspec/config.yaml"]) if (tree.has(path)) files.push(path);
  for (const agent of Object.values(config.agents)) if (agent.planningRules) files.push(agent.planningRules);
  const tasks = tasksFrom(read(tasksPath).toString());
  const execution = parse(read(relativeDir + "/execution.yaml").toString());
  const evidence = localEvidence(files, [], tasksPath, tasks, read);
  if (evidence.fingerprint !== fingerprint) throw new Error("Unverified historical artifacts");
  return inventory({ ...evidence, change, relativeDir, directory: relativeDir, files, tasks, config, modelPolicy: null,
    agent: executionAgentFrom(execution) || config.defaultAgent, assignments: assignmentsFrom(execution, tasks) }, undefined, instructions);
}
