import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { CoordinationStore } from "./coordination-state.js";
import { attempt, git, gitRaw, repository } from "./system.js";
import type { SettingsImpact, SettingsTarget } from "./settings-types.js";
import { agentMayBeActive } from "./harnesses/lifecycle.js";
import type { Config } from "./plan.js";
import { committedBlobs, committedTreeEntries } from "./openspec-context.js";
import { pendingMigrations, type Journal } from "./migration-journal.js";

/** Include journals before their first immutable event, and fail closed on malformed evidence. */
export function pendingStoreSettingsOperations(storeRoot: string, except?: string, exceptMigrationOperation?: Journal,
  options: { migration?: boolean } = {}): string[] {
  const root = repository(storeRoot).stateDir, pending: string[] = pendingMigrations(storeRoot, exceptMigrationOperation);
  const states = new Set<string>(), features = new Set<string>(), bindings = new Set<string>();
  const walk = (path: string) => {
    if (!existsSync(path)) return;
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error("Redirected Store runtime evidence");
    if (stat.isDirectory()) {
      for (const entry of readdirSync(path, { withFileTypes: true })) if (!entry.isDirectory()) walk(resolve(path, entry.name));
    } else if (path.endsWith(".json") && !path.endsWith("lock.json") && path !== resolve(root, "repository.json") && path !== except) {
      if (!stat.isFile()) throw new Error("Expected ordinary Store runtime evidence");
      // A scoped v2 operation may retry its own established journal despite an unrelated legacy collision.
      if (except && dirname(dirname(path)) === root && basename(dirname(path)) === basename(dirname(except)) && basename(path) === basename(except)) return;
      const value = JSON.parse(readFileSync(path, "utf8"));
      if (states.has(dirname(path)) && !Array.isArray(value?.attempts) && !value?.transaction ||
          features.has(dirname(path)) && !Array.isArray(value?.jobs) && !value?.transaction ||
          bindings.has(dirname(path)) && (typeof value?.assignmentId !== "string" || !["reserved", "ready", "retiring", "retired"].includes(value.phase)))
        throw new Error(`Malformed expected Store execution state: ${path}`);
      if (value && typeof value === "object" && "input" in value && "expectedHead" in value && !value.completed) {
        if (value.supersededBy && dirname(value.supersededBy) === dirname(path) && value.stage === "failed" && value.running === undefined && !value.pendingEvent && existsSync(value.supersededBy)) {
          const successor = JSON.parse(readFileSync(value.supersededBy, "utf8"));
          if (successor.supersedes?.includes(path) && successor.input?.token === value.input?.token && successor.input?.submissionId === value.input?.submissionId &&
              successor.preview?.assignment?.id === value.preview?.assignment?.id && (successor.completed || except === value.supersededBy)) return;
        }
        // Older acceptance/review journals predate completed; only exact immutable finish evidence can close them.
        let finished = false;
        if (value.input?.operationId && value.running === undefined && ["verified", "failed"].includes(value.stage)) {
          const feature = /[\\/]coordination[\\/]features[\\/]([^\\/]+)[\\/]/.exec(path)?.[1];
          if (feature) {
            const store = new CoordinationStore({ root: storeRoot, featureId: feature });
            const event = store.readRecord({ kind: "event", id: `${value.input.id}-finished` });
            finished = event?.kind === "event" && event.type === "operation-finished" && event.targetOperationId === value.input.operationId && event.snapshotToken === value.input.token;
          }
        }
        if (!finished) pending.push(path);
      }
      const activeBinding = value?.assignmentId && (["reserved", "retiring"].includes(value.phase) || options.migration && value.phase === "ready");
      if (options.migration && value?.delegated || value?.transaction || value?.archive && !value.archive.completed || activeBinding ||
          [...(value?.attempts ?? []), ...(value?.jobs ?? [])].some((entry: any) =>
            ["preparing", "manual", "launching", "running"].includes(entry.phase) || agentMayBeActive(entry) ||
            entry.phase === "completed" && entry.report?.outcome === "completed" && (!entry.role || entry.role === "repair"))) pending.push(path);
    }
  };
  const scanRuntime = (path: string) => {
    states.add(path); features.add(resolve(path, "features")); bindings.add(resolve(path, "components"));
    walk(path); walk(resolve(path, "features")); walk(resolve(path, "components"));
  };
  scanRuntime(root);
  const areas = ["lifecycle", "acceptance", "review", "archive", "merge", "completion", "archive-approval", "archive-delivery"];
  for (const area of areas) walk(resolve(root, area));
  const coordinated = resolve(root, "coordination", "features");
  if (existsSync(coordinated)) {
    if (lstatSync(coordinated).isSymbolicLink()) throw new Error("Redirected coordinator runtime");
    for (const feature of readdirSync(coordinated)) {
      if (lstatSync(resolve(coordinated, feature)).isSymbolicLink()) throw new Error("Redirected coordinator runtime");
      for (const area of areas) walk(resolve(coordinated, feature, area));
    }
  }
  // Operation leases are lock files outside the ordinary journal directories.
  // A present lease is uncertain work until its owner or operator reconciles it.
  const leases = resolve(root, "operation-leases");
  if (existsSync(leases)) {
    if (lstatSync(leases).isSymbolicLink() || !lstatSync(leases).isDirectory()) throw new Error("Redirected Store operation leases");
    for (const name of readdirSync(leases)) {
      const lease = resolve(leases, name), stat = lstatSync(lease);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("Malformed Store operation lease");
      const lock = resolve(lease, "lock.json"), lockStat = lstatSync(lock, { throwIfNoEntry: false });
      if (lockStat) {
        if (!lockStat.isFile() || lockStat.isSymbolicLink()) throw new Error("Malformed Store operation lease lock");
        let ownedHere = false;
        try {
          const owner = JSON.parse(readFileSync(lock, "utf8"));
          ownedHere = owner?.host === hostname() && owner?.pid === process.pid;
        } catch { /* Unreadable lease evidence stays pending. */ }
        if (!ownedHere) pending.push(lock);
      }
    }
  }
  const checkouts = gitRaw(storeRoot, "worktree", "list", "--porcelain", "-z").split("\0")
    .filter(field => field.startsWith("worktree ")).map(field => field.slice("worktree ".length));
  for (const checkout of checkouts) {
    const scopes = resolve(checkout, ".openspec-runner");
    if (existsSync(scopes)) {
      if (lstatSync(scopes).isSymbolicLink()) throw new Error("Redirected Store execution runtime");
      for (const owner of readdirSync(scopes)) {
        if (lstatSync(resolve(scopes, owner)).isSymbolicLink()) throw new Error("Redirected Store execution runtime");
        scanRuntime(resolve(scopes, owner, "runtime"));
      }
    }
  }
  return [...new Set(pending)].sort();
}

export function observeStoreSettings(target: SettingsTarget, proposed?: Config) {
  const root = target.selection.storeRoot, pending = pendingStoreSettingsOperations(root);
  const authorities: unknown[] = [];
  const warnings: string[] = [];
  const impacts: SettingsImpact[] = (target.references ?? []).map(reference => {
    const store = new CoordinationStore({ root, featureId: reference.featureId });
    const manifest = store.readManifest();
    const head = git(root, "rev-parse", `refs/heads/${manifest.coordinationBranch}^{commit}`);
    const snapshot = store.readSnapshot({ revision: head }), status = store.status({ revision: head });
    authorities.push({ featureId: reference.featureId, head, records: snapshot.records });
    const components = reference.componentId ? [status.components[reference.componentId]] : Object.values(status.components);
    if (components.some(component => !component)) throw new Error("Affected component authority is missing");
    const blockers = [
      ...components.filter(component => component.assignmentId && !component.mergedHistory?.some(history => history.assignmentId === component.assignmentId))
        .map(component => `Active assignment ${component.assignmentId}; revoke or retire it before editing defaults`),
      ...status.pendingOperations.map(operation => `Pending coordination operation ${operation}`),
      ...pending.map(path => `Pending operation or uncertain worker: ${path}`),
    ];
    if (proposed && snapshot.manifest.version === 2 && reference.componentId) {
      const settings = snapshot.manifest.components[reference.componentId].settings;
      for (const field of ["setup", "verifyIntegration"] as const) {
        if (JSON.stringify(proposed[field]) !== JSON.stringify(settings[field] ?? []))
          warnings.push(`${reference.featureId}/${reference.componentId}: runner ${field} disagrees with manifest settings; complete the ordered project/manifest edits before renewing approval`);
      }
    }
    return { ...reference, requiresCommit: true, requiresReapproval: true, blockers };
  });
  return { head: attempt(() => git(root, "rev-parse", "HEAD")) ?? null,
    branch: git(root, "branch", "--show-current") || null, authorities, pending, impacts, warnings };
}

/** Short fresh byte check; no harness or OpenSpec process is launched. */
export function assertStorePlanningClean(storeRoot: string, openspecRoot: string): void {
  if (git(storeRoot, "--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=all", "--", openspecRoot))
    throw new Error("Store planning bytes must be committed before reserving execution");
  const paths = git(storeRoot, "ls-files", "-z", "--", openspecRoot).split("\0").filter(Boolean);
  const entries = new Map(committedTreeEntries(storeRoot, "HEAD", openspecRoot === "." ? undefined : openspecRoot).map(entry => [entry.path, entry]));
  const objects = paths.map(path => {
    const entry = entries.get(path);
    if (!entry || entry.type !== "blob") throw new Error(`Store planning bytes must be committed: ${path}`);
    return entry.object;
  });
  const blobs = committedBlobs({ root: storeRoot, objects });
  for (const [index, path] of paths.entries()) {
    const actual = readFileSync(resolve(storeRoot, path), "utf8").replace(/\r\n/g, "\n");
    const expected = blobs[index].toString("utf8").replace(/\r\n/g, "\n");
    if (actual !== expected) throw new Error(`Store planning bytes must be committed: ${path}`);
  }
}

