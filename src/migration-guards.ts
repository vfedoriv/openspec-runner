import { hostname } from "node:os";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CoordinationStore, stableDigest } from "./coordination-state.js";
import { pendingStoreSettingsOperations } from "./store-settings-guards.js";
import { withStoreSettingsMutation } from "./store-settings-mutation.js";
import { attempt, gitRaw, locked } from "./system.js";
import { canonicalPath } from "./platform-paths.js";
import { resolveScope } from "./migration-selection.js";
import { prepareImport } from "./migration-plan.js";
import type { Checkout, Finding, Scope } from "./migration-types.js";

import type { Journal } from "./migration-journal.js";
let exemptJournal: (() => Journal | undefined) | undefined;

const heldLocks = new Set<string>();
const bytewise = (a: string, b: string) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));

function finding(code: string, scope: "store" | "component", component: string | undefined, remediation: string): Finding {
  return { code, severity: "blocker", phase: "guard", scope, ...(component ? { component } : {}), remediation };
}

function uniqueFindings(items: Finding[]): Finding[] {
  const unique = new Map<string, Finding>();
  for (const item of items) unique.set(JSON.stringify([item.code, item.scope, item.component ?? "", item.path ?? ""]), item);
  return [...unique.values()].sort((a, b) => bytewise(a.component ?? "", b.component ?? "") ||
    bytewise(a.path ?? "", b.path ?? "") || bytewise(a.code, b.code));
}

function worktreeRoots(checkout: Checkout): string[] {
  return gitRaw(checkout.root, "worktree", "list", "--porcelain", "-z").split("\0")
    .filter(field => field.startsWith("worktree ")).map(field => field.slice("worktree ".length));
}

function scopedRuntimeDirs(checkout: Checkout): string[] {
  const dirs = new Set<string>();
  for (const root of worktreeRoots(checkout)) {
    const owners = resolve(root, ".openspec-runner");
    const stat = lstatSync(owners, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("Redirected owner-scoped runner runtime");
    for (const owner of readdirSync(owners)) {
      const ownerPath = resolve(owners, owner), ownerStat = lstatSync(ownerPath);
      if (ownerStat.isSymbolicLink() || !ownerStat.isDirectory()) throw new Error("Malformed owner-scoped runner runtime");
      const runtime = resolve(ownerPath, "runtime"), runtimeStat = lstatSync(runtime, { throwIfNoEntry: false });
      if (!runtimeStat) continue;
      if (runtimeStat.isSymbolicLink() || !runtimeStat.isDirectory()) throw new Error("Redirected owner runtime state");
      dirs.add(runtime);
    }
  }
  return [...dirs].sort(bytewise);
}

function processOwns(lockPath: string): boolean {
  const owner = JSON.parse(readFileSync(lockPath, "utf8"));
  if (!owner || typeof owner !== "object" || !Number.isSafeInteger(owner.pid) || owner.pid < 1 || typeof owner.host !== "string")
    throw new Error("Malformed runner lock owner");
  if (owner.host !== hostname()) return false;
  return attempt(() => { process.kill(owner.pid, 0); return true; }) ?? false;
}

function observeLocks(checkout: Checkout, scope: "store" | "component", component?: string): Finding[] {
  const state = resolve(checkout.common, "openspec-runner");
  const candidates = [resolve(state, "lock.json")];
  const leases = resolve(state, "operation-leases");
  const leaseStat = lstatSync(leases, { throwIfNoEntry: false });
  if (leaseStat) {
    if (leaseStat.isSymbolicLink() || !leaseStat.isDirectory())
      return [finding("malformed_runtime", scope, component, "Repair redirected or malformed runner lease state, then rerun the migration plan.")];
    for (const name of readdirSync(leases)) {
      const path = resolve(leases, name), stat = lstatSync(path);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        return [finding("malformed_runtime", scope, component, "Repair redirected or malformed runner lease state, then rerun the migration plan.")];
      }
      candidates.push(resolve(path, "lock.json"));
    }
  }
  try { candidates.push(...scopedRuntimeDirs(checkout).map(path => resolve(path, "lock.json"))); }
  catch {
    return [finding("malformed_runtime", scope, component, "Repair redirected or malformed owner-scoped runtime state, then rerun the migration plan.")];
  }
  const findings: Finding[] = [];
  for (const path of candidates) {
    if (heldLocks.has(path)) continue;
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile() || stat.isSymbolicLink()) {
      findings.push(finding("malformed_runtime", scope, component, "Repair redirected or malformed runner lock evidence, then rerun the migration plan."));
      continue;
    }
    let live = false;
    try { live = processOwns(path); }
    catch { /* Invalid owners are uncertain stale locks and remain untouched. */ }
    findings.push(finding(live ? "active_work" : "stale_lock", scope, component,
      live ? "Wait for the active runner operation to finish, then rerun the migration plan." :
        "Reconcile the existing runner lock explicitly; migration will not remove stale locks."));
  }
  return findings;
}

function observeManifests(scope: Scope): Finding[] {
  if (!scope.store) return [];
  const entries = gitRaw(scope.store.root, "ls-tree", "-r", "-z", scope.store.head, "--", "runner/features")
    .split("\0").filter(Boolean);
  const findings: Finding[] = [];
  for (const entry of entries) {
    const tab = entry.indexOf("\t");
    if (tab < 0) throw new Error("Incomplete committed Store feature tree");
    const path = entry.slice(tab + 1), match = /^runner\/features\/([^/]+)\/manifest\.yaml$/.exec(path);
    if (!match) continue;
    const featureId = match[1];
    const store = new CoordinationStore({ root: scope.store.root, featureId });
    const snapshot = store.readSnapshot({ revision: scope.store.head });
    const status = store.status({ revision: scope.store.head });
    if (status.phase === "completed") continue;
    const declarations = Object.entries(snapshot.manifest.components).flatMap(([id, component]) => [
      { id, repository: component.repository },
      ...("planning" in component ? [{ id, repository: (component as { planning: { repository: string } }).planning.repository }] : []),
    ]);
    for (const selected of Object.entries(scope.selection.components)) {
      if (declarations.some(item => item.repository === selected[1].repository))
        findings.push(finding("active_manifest_reference", "component", selected[0],
          "Finish or explicitly retire the active Store feature that references this repository before migration."));
    }
  }
  return findings;
}

/** Read-only guard observation. No project setup, runtime repair or lock cleanup occurs here. */
export function observeMigration(scope: Scope): Finding[] {
  const findings: Finding[] = [];
  const repositories: Array<{ checkout: Checkout; scope: "store" | "component"; component?: string }> = [];
  if (scope.store) repositories.push({ checkout: scope.store, scope: "store" });
  for (const [component, checkout] of Object.entries(scope.components)) repositories.push({ checkout, scope: "component", component });
  for (const item of repositories) {
    try {
      const pending = pendingStoreSettingsOperations(item.checkout.root, undefined,
        item.scope === "store" ? exemptJournal?.() : undefined, { migration: true });
      if (pending.length) findings.push(finding("active_work", item.scope, item.component,
        "Finish or reconcile pending runner operations, leases, workers and transactions in the selected repository before migration."));
    } catch {
      findings.push(finding("malformed_runtime", item.scope, item.component,
        "Repair malformed or redirected runner runtime evidence before migration."));
    }
    findings.push(...observeLocks(item.checkout, item.scope, item.component));
  }
  try { findings.push(...observeManifests(scope)); }
  catch {
    findings.push(finding("malformed_runtime", "store", undefined,
      "Repair malformed committed Store coordination evidence before migration."));
  }
  return uniqueFindings(findings);
}

function scopeIdentity(scope: Scope): unknown {
  const checkout = (value?: Checkout) => value && ({
    root: value.root,
    common: value.common,
    repository: value.repository,
    branch: value.branch,
    head: value.head,
  });
  return {
    selection: scope.selection,
    mapPath: scope.mapPath,
    mapIdentity: scope.mapIdentity,
    store: checkout(scope.store),
    components: Object.fromEntries(Object.entries(scope.components).map(([id, value]) => [id, checkout(value)])),
  };
}

function withLocks<T>(dirs: string[], index: number, work: () => T): T {
  if (index >= dirs.length) return work();
  return locked(dirs[index], () => withLocks(dirs, index + 1, work));
}

function stateLockDirs(scope: Scope): string[] {
  const checkouts = [...(scope.store ? [scope.store] : []), ...Object.values(scope.components)];
  const dirs = new Map<string, { common: string; path: string }>();
  for (const checkout of checkouts) {
    const common = canonicalPath(checkout.common);
    const state = resolve(common, "openspec-runner"), stateStat = lstatSync(state, { throwIfNoEntry: false });
    if (stateStat?.isSymbolicLink() || stateStat && !stateStat.isDirectory()) throw new Error("Redirected runner execution state");
    const base = canonicalPath(state);
    dirs.set(base, { common, path: base });
    for (const runtime of scopedRuntimeDirs(checkout)) {
      const path = canonicalPath(runtime);
      dirs.set(path, { common, path });
    }
  }
  return [...dirs.values()].sort((a, b) => bytewise(a.common, b.common) || bytewise(a.path, b.path)).map(item => item.path);
}

/** Lock and revalidate an approved scope before running its short publication callback. */
export function withMigrationGuards<T>(scope: Scope, work: () => T, journal?: () => Journal | undefined): T {
  const previousExemption = exemptJournal;
  if (!scope.input) throw new Error("Migration guard scope has no original local inputs; rebuild the preview");
  if (!scope.store) throw new Error("Migration guard requires an available Store checkout");
  const migrationLock = resolve(scope.store.common, "openspec-runner", "migrations", scope.selection.id, "guard");
  const stateDirs = stateLockDirs(scope);
  const previousHeld = new Set(heldLocks);
  try {
    return withStoreSettingsMutation(scope.store.root, () => locked(migrationLock, () => withLocks(stateDirs, 0, () => {
      exemptJournal = journal;
      for (const dir of stateDirs) heldLocks.add(resolve(dir, "lock.json"));
      try {
        const current = scope.refreshScope ? scope.refreshScope() : resolveScope(scope.input!);
        if (stableDigest({ value: scopeIdentity(current) }) !== stableDigest({ value: scopeIdentity(scope) }))
          throw new Error("Migration scope or repository identity changed; review a fresh preview");
        if (stableDigest({ value: stateLockDirs(current) }) !== stableDigest({ value: stateDirs }))
          throw new Error("Linked worktree runtime scope changed; review a fresh preview");
        if (scope.previewToken) {
          const refreshed = prepareImport(scope.input!);
          if (refreshed.token !== scope.previewToken) throw new Error("Migration preview is stale; review again");
        } else if (observeMigration(current).some(item => item.severity === "blocker")) {
          throw new Error("Migration activity or runtime state changed; review a fresh preview");
        }
        if (scope.findings.some(item => item.severity === "blocker"))
          throw new Error("Migration preview contains blockers; resolve them and review a fresh preview");
        return work();
      } finally {
        heldLocks.clear();
        for (const path of previousHeld) heldLocks.add(path);
      }
    })));
  } finally {
    exemptJournal = previousExemption;
    heldLocks.clear();
    for (const path of previousHeld) heldLocks.add(path);
  }
}

/** Read-only observation exemption, authenticated by pendingMigrations against exact saved intent. */
export function withMigrationJournalObservation<T>(journal: Journal, work: () => T): T {
  const previous = exemptJournal;
  try { exemptJournal = () => journal; return work(); }
  finally { exemptJournal = previous; }
}
