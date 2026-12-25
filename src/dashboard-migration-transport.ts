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

type Check = (value: unknown) => boolean;
const string: Check = value => typeof value === "string";
const number: Check = value => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const boolean: Check = value => typeof value === "boolean";
const literal = (...values: unknown[]): Check => value => values.includes(value);
const array = (check: Check): Check => value => Array.isArray(value) && value.every(check);
const nullable = (check: Check): Check => value => value === null || check(value);
const dictionary = (check: Check): Check => value => object(value) && Object.entries(value).every(([key, item]) => !["__proto__", "prototype", "constructor"].includes(key) && check(item));
function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
function record(required: Record<string, Check>, optional: Record<string, Check> = {}): Check {
  return value => object(value) && Object.keys(value).every(key => Object.hasOwn(required, key) || Object.hasOwn(optional, key)) &&
    Object.entries(required).every(([key, check]) => Object.hasOwn(value, key) && check(value[key])) &&
    Object.entries(optional).every(([key, check]) => !Object.hasOwn(value, key) || check(value[key]));
}
const states = literal("planned", "blocked", "pending", "import_prepared", "store_verified", "cleanup_prepared", "cleanup_preview", "transitioned", "withdrawn", "closed_with_withdrawals", "partially_delivered", "uncertain", "unobserved", "unassessed", "delivery_ready", "recovery_required", "recovery_blocked", "recovery_preview", "abandoned");
const strings = array(string), revisions = dictionary(string);
const finding = record({ code: string, severity: literal("blocker", "warning", "info"), phase: string, scope: string, remediation: string },
  Object.fromEntries(["component", "path", "destination", "sourceRepository", "originRevision", "handling"].map(key => [key, string])));
const observation = record({ componentId: string, repository: string, branch: string, state: states, observedRevisions: revisions, findings: array(finding), nextActions: strings });
const counts = record({ specs: number, active: number, archived: number, trackedFiles: number });
const entry = record({ sourcePath: nullable(string), targetPath: nullable(string), sourceMode: nullable(string), targetMode: nullable(string), sourceBytes: nullable(number), targetBytes: nullable(number), sourceDigest: nullable(string), targetDigest: nullable(string), disposition: literal("copy", "rename", "convert", "generate", "reuse"), reason: string });
const inventory = record({ schemaVersion: literal(1), projectionVersion: literal(1), componentId: string, sourceRepository: string, sourceBranch: string, sourceCommit: string, sourceTree: string, destinationRoot: string, counts, entries: array(entry), conversionRuleIds: strings }, { priorWithdrawalDigest: string });
const receipt = record({ schemaVersion: literal(1), projectionVersion: literal(1), migrationId: string, storeId: string, storeRepository: string, storeBranch: string, previousStoreTip: string, components: dictionary(record({ repository: string, branch: string })), sharedOutputs: array(entry), inventoryDigests: revisions, findings: array(finding), planDigest: string });
const preview = record({ files: array(record({ path: string, beforeMode: nullable(string), afterMode: nullable(string), beforeBytes: nullable(number), afterBytes: nullable(number), beforeDigest: nullable(string), afterDigest: nullable(string), reason: string })), diffs: array(record({ path: string, text: string, truncated: boolean })), observations: array(observation) },
  { migrationId: string, findings: array(finding), scope: strings, observedHeads: revisions, receiptDigest: string, token: string,
    evidence: record({ complete: boolean, inventories: dictionary(inventory), inventoryDigests: revisions, totals: counts, unscannedScopes: array(record({ component: string, scope: literal("source", "destination") })) }, { receipt }) });
const resultSchema = record({ version: literal(1), action: literal("plan", "import", "verify", "status", "finalize", "recover"), migrationId: string, state: states, components: dictionary(observation), findings: array(finding), nextActions: strings, observedHeads: revisions, effects: array(record({ repository: string, branch: string, head: string }, { ref: string })), scope: strings, verifiedComponentIds: strings },
  { operationId: string, preview, token: string, receiptDigest: string });

/** Validate before retaining approval material or showing a result. Never repair partial JSON. */
export function validateMigrationResponse(stdout: string, stderr: string, request: MigrationRequest): Result {
  if (Buffer.byteLength(stdout) > 1024 * 1024 || /Output truncated/.test(stderr)) throw new Error("Migration output exceeds dashboard limits; use the CLI to inspect the complete result");
  let value: Result;
  try { value = JSON.parse(stdout); } catch { throw new Error("Migration output is incomplete or invalid"); }
  if (!resultSchema(value) || !value.migrationId) throw new Error("Invalid migration response version, enum or closed envelope");
  if (Object.entries(value.components).some(([id, observation]) => observation.componentId !== id) ||
      value.preview?.observations.some(observation => !Object.hasOwn(value.components, observation.componentId)) ||
      value.preview?.migrationId !== undefined && value.preview.migrationId !== value.migrationId ||
      value.preview?.token !== undefined && value.preview.token !== value.token) throw new Error("Migration response contains inconsistent nested scope or approval material");
  if (value.action !== request.action) throw new Error("Migration response action differs from request");
  if ("id" in request && value.migrationId !== request.id) throw new Error("Migration response ID differs from request");
  if ("component" in request && request.component && (value.scope.length !== 1 || value.scope[0] !== request.component || Object.keys(value.components).some(id => id !== request.component))) throw new Error("Migration response component scope differs from request");
  if (![...value.scope, ...value.verifiedComponentIds, ...value.nextActions].every(item => typeof item === "string") || new Set(value.scope).size !== value.scope.length || value.verifiedComponentIds.some(id => !value.scope.includes(id))) throw new Error("Invalid migration response scope");
  return value;
}

const approvals = new Map<string, string>();
const previewScopes = new Map<string, Uncertain>();
type Uncertain = { id: string; component?: string; operation?: string };
const uncertainLocations = new Map<string, Uncertain>();
// Survives panel unmounts: cancellation may discard output while publication still runs.
const inFlightLocations = new Set<string>();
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
  if (confirmation && inFlightLocations.has(locationKey)) throw new Error("Previous confirmation is still in flight; wait for its outcome before another write");
  const pending = uncertainLocations.get(locationKey);
  const repairsPending = request.action === "recover" && pending?.id === request.id && pending.operation === request.operation;
  if (confirmation && pending && !repairsPending) throw new Error("Previous confirmation outcome is unknown; inspect status or recovery before another write");
  if (confirmation && approvals.get(confirmation) !== key) throw new Error("Confirmation requires the original dashboard preview for this selection and action");
  const uncertainScope = confirmation ? previewScopes.get(confirmation) : undefined;
  if (confirmation) { approvals.delete(confirmation); previewScopes.delete(confirmation); }
  if (confirmation) inFlightLocations.add(locationKey);
  try {
    const output = await dashboardChild(process.execPath, [fileURLToPath(new URL("../bin/openspec-runner.js", import.meta.url)), ...args],
      process.cwd(), signal, Boolean(confirmation), undefined, true, dashboardChildTimeoutMs, true);
    if (signal.aborted) throw new Error("Migration action cancelled; discarded obsolete result");
    const result = validateMigrationResponse(output.stdout, output.stderr, request);
    const uncertain = uncertainLocations.get(locationKey);
    if (uncertain && "id" in request && request.id === uncertain.id) {
      const relevantStatus = request.action === "status" && (!request.component || request.component === uncertain.component) &&
        (uncertain.component ? result.components[uncertain.component] && !["uncertain", "unobserved"].includes(result.components[uncertain.component].state) : !["uncertain", "unobserved"].includes(result.state)) && !result.findings.some(item => item.severity === "blocker");
      const relevantRecovery = request.action === "recover" && request.operation === uncertain.operation && ["abandoned", "import_prepared", "cleanup_prepared"].includes(result.state) && !result.findings.some(item => item.severity === "blocker");
      if (relevantStatus || relevantRecovery) uncertainLocations.delete(locationKey);
    }
    if (!confirmation && result.token && !result.findings.some(finding => finding.severity === "blocker")) {
      approvals.set(result.token, key);
      previewScopes.set(result.token, { id: result.migrationId, ...("component" in request && request.component ? { component: request.component } : {}), ...(result.operationId ? { operation: result.operationId } : {}) });
    }
    return result;
  } catch (error) {
    if (confirmation && uncertainScope) uncertainLocations.set(locationKey, uncertainScope);
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(confirmation ? `${detail}. Confirmation outcome is unknown; inspect status or recover before another write. No automatic retry.` : /exceeded 1 MiB/.test(detail) ? `${detail}; use the CLI for complete output` : detail);
  } finally {
    if (confirmation) inFlightLocations.delete(locationKey);
  }
}
