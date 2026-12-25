import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { dashboardChild, dashboardChildTimeoutMs } from "./dashboard-action-runner.js";
import type { Location, Result } from "./migration-types.js";

type Approval = { dryRun: true; confirm?: never } | { confirm: string; dryRun?: never };
export type MigrationRequest =
  | { action: "plan"; file: string }
  | { action: "import"; file: string; confirm: string }
  | { action: "status"; id: string; component?: string }
  | ({ action: "verify"; id: string } & ({ candidate?: false; delivery?: boolean; component?: string; reviewRef?: never } | { candidate: true; component?: never; delivery?: never; reviewRef?: never } | { component: string; reviewRef: string; candidate?: never; delivery?: never }))
  | ({ action: "finalize"; id: string; component: string; supersede?: string } & Approval)
  | ({ action: "recover"; id: string; operation: string; abandon?: boolean } & Approval);

/** Closed argv construction: values remain individual arguments, including paths with spaces. */
export function migrationArgs(location: Location, request: MigrationRequest): string[] {
  const allowed: Record<string, string[]> = {
    plan: ["file"], import: ["file", "confirm"], status: ["id", "component"],
    verify: ["id", "component", "candidate", "delivery", "reviewRef"],
    finalize: ["id", "component", "supersede", "dryRun", "confirm"],
    recover: ["id", "operation", "abandon", "dryRun", "confirm"],
  };
  if (!allowed[request.action] || Object.keys(request).some(key => key !== "action" && !allowed[request.action].includes(key))) throw new Error("Unsupported migration option");
  const text = (value: unknown, label: string): string => {
    if (typeof value !== "string" || !value || /[\0\r\n]/.test(value)) throw new Error(`Require migration ${label}`);
    return value;
  };
  const args = ["store", "migrate", request.action];
  if ("id" in request) args.push(text(request.id, "ID"));
  args.push("--store", text(location.store, "Store"), "--map", text(location.map, "map"), "--json");
  if (request.action === "plan" || request.action === "import") args.push("--file", text(request.file, "selection file"));
  if ("component" in request && request.component !== undefined) args.push("--component", text(request.component, "component"));
  if (request.action === "verify") {
    if (request.candidate && (request.delivery || request.component || request.reviewRef) || request.delivery && request.reviewRef) throw new Error("Conflicting verification options");
    if (request.reviewRef) {
      text(request.component, "component");
      args.push("--review-ref", text(request.reviewRef, "review ref"));
    }
    if (request.candidate) args.push("--candidate");
    if (request.delivery) args.push("--delivery");
  }
  if (request.action === "finalize" || request.action === "recover") {
    if (Boolean(request.dryRun) === Boolean(request.confirm)) throw new Error("Choose preview or confirmation");
    if (request.action === "finalize") {
      text(request.component, "component");
      if (request.supersede) args.push("--supersede", text(request.supersede, "superseded ref"));
    } else {
      args.push("--operation", text(request.operation, "operation"));
      if (request.abandon) args.push("--abandon");
    }
    if (request.dryRun) args.push("--dry-run");
  }
  if ("confirm" in request && request.confirm !== undefined) args.push("--confirm", text(request.confirm, "confirmation"));
  return args;
}

/** Validate before retaining approval material or showing a result. Never repair partial JSON. */
export function validateMigrationResponse(stdout: string, stderr: string, request: MigrationRequest): Result {
  if (Buffer.byteLength(stdout) > 1024 * 1024 || /Output truncated/.test(stderr)) throw new Error("Migration output exceeds dashboard limits; use the CLI to inspect the complete result");
  let value: Result;
  try { value = JSON.parse(stdout); } catch { throw new Error("Migration output is incomplete or invalid"); }
  if (!value || value.version !== 1 || typeof value.migrationId !== "string" || !value.migrationId || typeof value.state !== "string" ||
      !value.components || typeof value.components !== "object" || Array.isArray(value.components) ||
      !value.observedHeads || typeof value.observedHeads !== "object" ||
      ![value.findings, value.nextActions, value.effects, value.scope, value.verifiedComponentIds].every(Array.isArray)) throw new Error("Invalid migration response version or envelope");
  if (value.action !== request.action) throw new Error("Migration response action differs from request");
  if ("id" in request && value.migrationId !== request.id) throw new Error("Migration response ID differs from request");
  if ("component" in request && request.component && (value.scope.length !== 1 || value.scope[0] !== request.component || Object.keys(value.components).some(id => id !== request.component))) throw new Error("Migration response component scope differs from request");
  if (![...value.scope, ...value.verifiedComponentIds, ...value.nextActions].every(item => typeof item === "string") || new Set(value.scope).size !== value.scope.length || value.verifiedComponentIds.some(id => !value.scope.includes(id))) throw new Error("Invalid migration response scope");
  return value;
}

const approvals = new Map<string, string>();
const uncertainLocations = new Set<string>();
function approvalKey(location: Location, request: MigrationRequest): string {
  const { action, ...fields } = request;
  const normalized = { ...fields } as Record<string, unknown>;
  delete normalized.confirm; delete normalized.dryRun;
  return JSON.stringify([resolve(location.store), resolve(location.map), action === "plan" ? "import" : action,
    Object.entries(normalized).sort(([a], [b]) => a.localeCompare(b))]);
}

export async function runDashboardMigration(location: Location, request: MigrationRequest, signal: AbortSignal): Promise<Result> {
  // Snapshot all inputs before awaiting: a caller changing the selection cannot retarget a result.
  location = { ...location }; request = { ...request };
  if (signal.aborted) throw new Error("Migration action cancelled");
  const args = migrationArgs(location, request);
  const confirmation = "confirm" in request ? request.confirm : undefined;
  const key = approvalKey(location, request);
  const locationKey = JSON.stringify([resolve(location.store), resolve(location.map)]);
  if (confirmation && uncertainLocations.has(locationKey)) throw new Error("Previous confirmation outcome is unknown; inspect status or recovery before another write");
  if (confirmation && approvals.get(confirmation) !== key) throw new Error("Confirmation requires the original dashboard preview for this selection and action");
  if (confirmation) approvals.delete(confirmation);
  try {
    const output = await dashboardChild(process.execPath, [fileURLToPath(new URL("../bin/openspec-runner.js", import.meta.url)), ...args],
      process.cwd(), signal, Boolean(confirmation), undefined, true, dashboardChildTimeoutMs, true);
    if (signal.aborted) throw new Error("Migration action cancelled; discarded obsolete result");
    const result = validateMigrationResponse(output.stdout, output.stderr, request);
    if (request.action === "status" || request.action === "recover") uncertainLocations.delete(locationKey);
    if (!confirmation && result.token && !result.findings.some(finding => finding.severity === "blocker")) approvals.set(result.token, key);
    return result;
  } catch (error) {
    if (confirmation) uncertainLocations.add(locationKey);
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(confirmation ? `${detail}. Confirmation outcome is unknown; inspect status or recover before another write. No automatic retry.` : /exceeded 1 MiB/.test(detail) ? `${detail}; use the CLI for complete output` : detail);
  }
}
