import { decodeInstructionSnapshot, instructionDigest, type InstructionSnapshot } from "./openspec-snapshot.js";
import { run } from "./system.js";
import { isAbsolute, join } from "node:path";
import { samePath } from "./platform-paths.js";
import type { OpenSpecExecutor } from "./openspec-context.js";
import { assertSupportedOpenSpecDeclarations } from "./openspec-capabilities.js";

export type Action = { id: string; mode: "auto" | "suggest"; title: string; description?: string; instructions: string };
export type OperationInstructions = { before: Action[]; completed: Action[]; guidance: string[]; handling?: string };
const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === "object" && !Array.isArray(value);
function invalid(field: string): never { throw Object.assign(new Error(`Invalid OpenSpec instructions: ${field}`), { code: "openspec_invalid_output" }); }
/** Preserve structured upstream errors, including null-root failures on nonzero exit. */
export function assertOpenSpecResponse(raw: unknown): asserts raw is Record<string, any> {
  if (!object(raw)) invalid("expected an object");
  const diagnostics = Array.isArray(raw.status) ? raw.status.filter((item: unknown) => object(item) && item.severity === "error") : [];
  if (diagnostics.length) {
    const problem = diagnostics[0];
    const error = new Error(`OpenSpec structured error: ${[problem.message, problem.fix].filter(Boolean).join("\n")}`);
    Object.assign(error, { code: problem.code ?? "openspec_error", fix: problem.fix, upstream: true });
    throw error;
  }
  for (const key of ["error", "lifecycleError"]) if (raw[key] !== undefined) {
    const problem = raw[key];
    if (!object(problem) || typeof problem.message !== "string" ||
        (problem.issues !== undefined && (!Array.isArray(problem.issues) || problem.issues.some((issue: unknown) => typeof issue !== "string"))) ||
        (problem.fix !== undefined && typeof problem.fix !== "string")) invalid(key);
    const error = new Error([problem.message, ...(problem.issues ?? []), problem.fix].filter(Boolean).join("\n"));
    Object.assign(error, { code: typeof problem.code === "string" ? problem.code : "openspec_error", fix: problem.fix, upstream: true });
    throw error;
  }
}
export function decodeInstructions(raw: unknown): OperationInstructions {
  assertOpenSpecResponse(raw);
  const guidance = raw.operationGuidance === undefined ? [] : raw.operationGuidance;
  if (!Array.isArray(guidance) || guidance.some(item => typeof item !== "string")) invalid("operationGuidance");
  if (raw.actions !== undefined) invalid("unexpected actions");
  if (raw.lifecycle === undefined) return { before: [], completed: [], guidance };
  if (!object(raw.lifecycle)) invalid("lifecycle");
  const lifecycle = raw.lifecycle;
  if (typeof lifecycle.handling !== "string" || !lifecycle.handling.trim()) invalid("lifecycle.handling");
  const actions = (checkpoint: string): Action[] => {
    const items = lifecycle[checkpoint] === undefined ? [] : lifecycle[checkpoint];
    if (!Array.isArray(items)) invalid(`lifecycle.${checkpoint}`);
    return items.map(item => {
      if (!object(item) || typeof item.id !== "string" || !item.id.trim() || !["auto", "suggest"].includes(item.mode) ||
          typeof item.title !== "string" || !item.title.trim() || typeof item.instructions !== "string" || !item.instructions.trim() ||
          (item.description !== undefined && typeof item.description !== "string")) invalid(`lifecycle.${checkpoint} action`);
      return { id: item.id, mode: item.mode, title: item.title, ...(item.description === undefined ? {} : { description: item.description }), instructions: item.instructions };
    });
  };
  return { before: actions("before"), completed: actions("completed"), guidance, handling: lifecycle.handling };
}
function errorPayload(error: unknown): unknown {
  const failure = error as { stdout?: unknown; message?: string };
  const output = failure?.stdout?.toString();
  if (output) { try { return JSON.parse(output); } catch { /* inspect wrapped command error below */ } }
  const message = failure?.message ?? "";
  for (let index = message.indexOf("{"); index >= 0; index = message.indexOf("{", index + 1)) {
    try { return JSON.parse(message.slice(index)); } catch { /* preceding stderr can contain braces */ }
  }
}
export function readOpenSpecJson(cwd: string, args: string[], execute: OpenSpecExecutor = request => run(request.command, request.args, request.cwd)): Record<string, any> {
  let output: string;
  try { output = execute({ command: "openspec", args, cwd }); }
  catch (error) { const payload = errorPayload(error); if (payload !== undefined) assertOpenSpecResponse(payload); throw error; }
  if (!output?.trim()) throw new Error(`openspec ${args.join(" ")} returned empty stdout`);
  let raw: unknown;
  try { raw = JSON.parse(output); } catch { throw new Error(`openspec ${args.join(" ")} returned invalid JSON`); }
  assertOpenSpecResponse(raw);
  return raw;
}
export function assertTaskTracking(raw: Record<string, unknown>, cwd: string, change?: string): void {
  const files = raw.trackingFiles;
  // Before 2.5 the CLI did not report tracking paths.
  if (raw.taskTrackingConfigured === false || (files !== undefined && (
    !change || !Array.isArray(files) || files.length !== 1 || typeof files[0] !== "string" ||
    !isAbsolute(files[0]) || !samePath(files[0], join(cwd, "openspec", "changes", change, "tasks.md"))
  ))) {
    throw Object.assign(new Error("Unsupported task source; use a schema with apply.tracks: tasks.md and numbered checkboxes"), { code: "unsupported-task-source" });
  }
}

/** Raw readiness fields remain unchanged; decoding only validates operation data. */
export function readInstructionResponse(cwd: string, kind: "apply" | "archive" | "create", change?: string, execute?: OpenSpecExecutor, approved?: InstructionSnapshot): Record<string, any> {
  if (approved) decodeInstructionSnapshot(approved);
  assertSupportedOpenSpecDeclarations(cwd, change, !!approved);
  let raw: Record<string, any>;
  try { raw = readOpenSpecJson(cwd, ["instructions", kind, ...(change ? ["--change", change] : []), "--json"], execute); }
  catch (error) {
    // Only the verified legacy CLI may lack an archive instruction read. Local
    // declarations were checked above; structured failures never use fallback.
    if (kind !== "archive" || (error as { code?: string }).code) throw error;
    const version = (execute ?? (request => run(request.command, request.args, request.cwd)))({ command: "openspec", args: ["--version"], cwd }).trim();
    if (version !== "2.1.1") throw error;
    return {};
  }
  const decoded = decodeInstructions(raw);
  if (raw.root !== undefined && (!object(raw.root) || typeof raw.root.path !== "string" || !isAbsolute(raw.root.path) || !samePath(raw.root.path, cwd))) throw new Error("OpenSpec instruction root does not match selected project");
  if (raw.changeName !== undefined && change !== undefined && raw.changeName !== change) throw new Error("OpenSpec instruction change does not match selected change");
  if (raw.preset !== undefined && raw.preset !== approved?.preset?.name) throw new Error("Configured presets are unsupported for new runner operations; renew approval after removing the preset");
  if (approved && (raw.preset !== approved.preset?.name || raw.schemaName !== undefined && raw.schemaName !== approved.schema || instructionDigest(decoded) !== instructionDigest(approved[kind === "create" ? "apply" : kind]))) throw new Error("OpenSpec instructions changed since approval; renew approval");
  if (!approved && (decoded.before.length || decoded.completed.length)) throw new Error("Lifecycle actions are unsupported for new runner operations; resolve through upstream OpenSpec and renew approval");
  if (kind === "apply") assertTaskTracking(raw, cwd, change);
  if (kind === "apply" && !["ready", "all_done"].includes(raw.state)) throw new Error(`OpenSpec is not ready: ${raw.instruction ?? raw.state}`);
  return raw;
}
export function readOperation(cwd: string, kind: "apply" | "archive" | "create", change?: string, execute?: OpenSpecExecutor, approved?: InstructionSnapshot): OperationInstructions {
  return decodeInstructions(readInstructionResponse(cwd, kind, change, execute, approved));
}

/** 2.1.1 treats "create" as an artifact name and demands an existing change. */
export function creationInstructions(cwd: string, preset?: string, schema?: string) {
  const args = ["instructions", "create", ...(preset ? ["--preset", preset] : schema ? ["--schema", schema] : []), "--json"];
  try {
    return readOpenSpecJson(cwd, args);
  } catch (error) {
    if (preset || (error as { code?: string }).code !== "change_error" ||
        !/Missing required option --change|No changes found/.test(String(error)) ||
        run("openspec", ["--version"], cwd) !== "2.1.1") throw error;
    assertSupportedOpenSpecDeclarations(cwd);
    return {};
  }
}
