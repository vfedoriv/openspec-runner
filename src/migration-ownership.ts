import { parseDocument } from "yaml";
import { stableDigest } from "./coordination-state.js";
import { encodeInventory, encodeReceipt, migrationDigest } from "./migration-evidence.js";
import { readTree } from "./migration-git.js";
import { git } from "./system.js";
import type { Checkout, Finding, Inventory, Receipt } from "./migration-types.js";

export interface Withdrawal {
  schemaVersion: 1;
  migrationId: string;
  component: string;
  receiptDigest: string;
  repository: string;
  restorationCommit: string;
  restorationTree: string;
  priorStoreTree: string;
  reason: string;
  reconciliation: { path: string; beforeDigest: string | null; restoredDigest: string | null; reason: string }[];
}
export type Ownership = { kind: "direct" } | { kind: "active"; receipt: Receipt; introduction: string } |
  { kind: "withdrawn"; withdrawal: Withdrawal; digest: string; receipt: Receipt; introduction: string; inventory: Inventory } |
  { kind: "blocked"; findings: Finding[] };
const fail = (component: string, message: string): Finding => ({ code: "ownership_invalid", severity: "blocker", phase: "ownership", scope: "component", component, remediation: message });
const raw = (repo: Checkout, ...args: string[]) => git(repo.root, "--no-replace-objects", ...args).trim();
export const withdrawalDigest = (record: Withdrawal): string => stableDigest({ value: record as unknown as Record<string, unknown> });
function record<T>(bytes: Buffer): T {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (parseDocument(text, { uniqueKeys: true }).errors.length) throw new Error("Duplicate or invalid evidence fields");
  return JSON.parse(text) as T;
}
function validate(value: Withdrawal): void {
  const keys = ["schemaVersion", "migrationId", "component", "receiptDigest", "repository", "restorationCommit", "restorationTree", "priorStoreTree", "reason", "reconciliation"];
  if (!value || Object.keys(value).length !== keys.length || Object.keys(value).some(key => !keys.includes(key)) || value.schemaVersion !== 1)
    throw new Error("Invalid closed v1 withdrawal record");
  for (const key of ["migrationId", "component", "repository", "reason"] as const)
    if (typeof value[key] !== "string" || !value[key].trim() || /[\x00-\x1f]/.test(value[key])) throw new Error("Invalid withdrawal identity or reason");
  for (const key of ["restorationCommit", "restorationTree", "priorStoreTree"] as const)
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value[key])) throw new Error("Invalid withdrawal revision");
  if (!/^[a-f0-9]{64}$/.test(value.receiptDigest) || !Array.isArray(value.reconciliation)) throw new Error("Invalid withdrawal digest or reconciliation");
  const seen = new Set<string>();
  for (const entry of value.reconciliation) {
    if (!entry || Object.keys(entry).sort().join() !== "beforeDigest,path,reason,restoredDigest" || typeof entry.path !== "string" || !entry.path.startsWith("openspec/") || entry.path.split("/").some(part => !part || part === "." || part === "..") || seen.has(entry.path) || typeof entry.reason !== "string" || !entry.reason.trim()) throw new Error("Invalid reconciliation entry");
    for (const side of [entry.beforeDigest, entry.restoredDigest]) if (side !== null && !/^[a-f0-9]{64}$/.test(side)) throw new Error("Invalid reconciliation digest");
    seen.add(entry.path);
  }
}
/** Verify only the affected source's pinned restoration; no checkout mutation. */
export function verifyWithdrawal(value: Withdrawal, source: Checkout, inventory?: Inventory): Finding[] {
  try {
    validate(value);
    if (!inventory) throw new Error("Original inventory is required for complete withdrawal verification");
    if (source.repository !== value.repository) throw new Error("Withdrawal source identity differs");
    if (raw(source, "rev-parse", `${value.restorationCommit}:openspec`) !== value.restorationTree || !readTree(source, value.restorationCommit, "openspec").length) throw new Error("Restoration planning tree differs or is empty");
    raw(source, "merge-base", "--is-ancestor", value.restorationCommit, source.head);
    const restored = new Map(readTree(source, value.restorationCommit, "openspec").map(blob => [blob.path, blob]));
    for (const change of value.reconciliation) if ((restored.get(change.path)?.digest ?? null) !== change.restoredDigest) throw new Error("Reconciliation restoration digest differs");
    if (inventory) {
      const original = new Map(readTree(source, inventory.sourceCommit, "openspec").map(blob => [blob.path, blob]));
      const differences = [...new Set([...original.keys(), ...restored.keys()])].filter(path => original.get(path)?.digest !== restored.get(path)?.digest || original.get(path)?.mode !== restored.get(path)?.mode);
      if (differences.length !== value.reconciliation.length || differences.some(path => !value.reconciliation.some(change => change.path === path && change.beforeDigest === (original.get(path)?.digest ?? null) && change.restoredDigest === (restored.get(path)?.digest ?? null)))) throw new Error("Reconciliation must cover every restoration difference");
    }
    return [];
  } catch (error) { return [fail(value?.component ?? "unknown", error instanceof Error ? error.message : "Restoration unavailable")]; }
}
/** Replay immutable evidence in first-parent order, independently of runtime files. */
export function migrationOwner(store: Checkout, component: string, repository: string, source?: Checkout): Ownership {
  try {
    if (raw(store, "rev-parse", "--is-shallow-repository") !== "false") throw new Error("Complete Store history is required");
    const history = raw(store, "rev-list", "--first-parent", "--reverse", store.head).split(/\s+/).filter(Boolean);
    // Discover relevant intervals across history before replay, so tampering or deletion
    // of an owned receipt remains detectable without inspecting unrelated migrations.
    const relevantIds = new Set<string>();
    for (const revision of history) for (const blob of readTree(store, revision, "runner/migrations")) {
      if (!/^runner\/migrations\/[^/]+\/import\.json$/.test(blob.path)) continue;
      try {
        const receipt = record<Receipt>(blob.bytes);
        if (receipt.components && (Object.hasOwn(receipt.components, component) || Object.values(receipt.components).some(value => value.repository === repository))) relevantIds.add(blob.path.split("/")[2]);
      } catch { /* Relevant malformed replacements are rejected during replay below. */ }
    }
    let owner: Ownership = { kind: "direct" };
    const evidence = new Map<string, string>();
    const seenIds = new Set<string>();
    let previous: string | undefined;
    for (const revision of history) {
      const records = readTree(store, revision, "runner/migrations").filter(blob => relevantIds.has(blob.path.split("/")[2]) && (blob.path.endsWith("/import.json") || blob.path.endsWith(`/files/${component}.json`) || blob.path.endsWith(`/withdrawals/${component}.json`)));
      const current = new Map(records.map(blob => [blob.path, `${blob.mode}:${blob.digest}`]));
      for (const [path, digest] of evidence) if (current.get(path) !== digest) throw new Error("Migration evidence was changed or deleted");
      for (const blob of records) {
        if (evidence.has(blob.path)) continue;
        if (blob.mode !== "100644") throw new Error("Migration evidence has an unsupported mode");
        if (/^runner\/migrations\/[^/]+\/import\.json$/.test(blob.path)) {
          const receipt = record<Receipt>(blob.bytes);
          if (!encodeReceipt(receipt).equals(blob.bytes) || blob.path !== `runner/migrations/${receipt.migrationId}/import.json`) throw new Error("Invalid import receipt");
          if (Object.entries(receipt.components).some(([id, selected]) => id !== component && selected.repository === repository)) throw new Error("Repository identity was assigned to another component root");
          const selected = receipt.components[component];
          if (!selected) continue;
          if (selected.repository !== repository || owner.kind === "active" || seenIds.has(receipt.migrationId)) throw new Error("Conflicting component or repository ownership");
          if (!previous || raw(store, "merge-base", receipt.previousStoreTip, previous) !== receipt.previousStoreTip) throw new Error("Introduction has insufficient parent history");
          const inventoryBlob = records.find(item => item.path === `runner/migrations/${receipt.migrationId}/files/${component}.json`);
          if (!inventoryBlob) throw new Error("Missing component inventory");
          const inventory = record<Inventory>(inventoryBlob.bytes);
          if (!encodeInventory(inventory).equals(inventoryBlob.bytes) || migrationDigest("inventory", inventory) !== receipt.inventoryDigests[component] || inventory.componentId !== component || inventory.sourceRepository !== repository || inventory.destinationRoot !== `components/${component}/openspec`) throw new Error("Invalid owned component inventory");
          if (owner.kind === "withdrawn" ? inventory.priorWithdrawalDigest !== owner.digest : inventory.priorWithdrawalDigest !== undefined) throw new Error("Reimport must link the prior withdrawal digest");
          if (!readTree(store, revision, inventory.destinationRoot).length) throw new Error("Introduced component planning is missing");
          seenIds.add(receipt.migrationId);
          owner = { kind: "active", receipt, introduction: revision };
        }
      }
      for (const blob of records) {
        if (evidence.has(blob.path) || !blob.path.endsWith(`/withdrawals/${component}.json`)) continue;
        const withdrawal = record<Withdrawal>(blob.bytes);
        validate(withdrawal);
        if (owner.kind !== "active" || withdrawal.component !== component || withdrawal.repository !== repository || withdrawal.migrationId !== owner.receipt.migrationId || withdrawal.receiptDigest !== migrationDigest("receipt", owner.receipt) || blob.path !== `runner/migrations/${withdrawal.migrationId}/withdrawals/${component}.json` || !previous) throw new Error("Withdrawal does not match the active ownership interval");
        const root = `components/${component}/openspec`;
        if (raw(store, "rev-parse", `${previous}:${root}`) !== withdrawal.priorStoreTree || readTree(store, revision, `components/${component}`).length) throw new Error("Withdrawal must simultaneously remove the complete component project");
        const remaining = readTree(store, revision).filter(item => !item.path.startsWith("runner/migrations/") && !item.path.startsWith(".git"));
        if (remaining.some(item => {
          if (!/\.(?:yaml|yml|json)$/.test(item.path)) return false;
          const document = parseDocument(item.bytes.toString("utf8"), { uniqueKeys: true });
          if (document.errors.length) throw new Error("Cannot assess malformed reference record");
          const references = (value: unknown, field = ""): boolean => {
            if (typeof value === "string") return value.includes(`components/${component}/`) || (["component", "componentId", "components", "participants", "dependencies", "dependsOn"].includes(field) && value === component);
            if (Array.isArray(value)) return value.some(entry => references(entry, field));
            if (value && typeof value === "object") {
              const object = value as Record<string, unknown>;
              if (object.status === "retired" || object.state === "retired") return false;
              return Object.entries(object).some(([key, entry]) => references(entry, key) || (["components", "participants", "dependencies"].includes(key) && entry !== null && typeof entry === "object" && Object.hasOwn(entry, component)));
            }
            return false;
          };
          return references(document.toJS());
        })) throw new Error("Retire active component references before withdrawal");
        const inventoryBlob = records.find(item => item.path === `runner/migrations/${withdrawal.migrationId}/files/${component}.json`)!;
        const inventory = record<Inventory>(inventoryBlob.bytes);
        const original = new Map(inventory.entries.filter(entry => entry.sourcePath).map(entry => [entry.sourcePath, entry.sourceDigest]));
        for (const change of withdrawal.reconciliation) if ((original.get(change.path) ?? null) !== change.beforeDigest) throw new Error("Reconciliation before digest differs from original inventory");
        owner = { kind: "withdrawn", withdrawal, digest: withdrawalDigest(withdrawal), receipt: owner.receipt, introduction: owner.introduction, inventory };
      }
      if (owner.kind === "active" && !readTree(store, revision, `components/${component}/openspec`).length) throw new Error("Component target deleted without a withdrawal");
      for (const [path, digest] of current) evidence.set(path, digest);
      previous = revision;
    }
    if (owner.kind === "direct") {
      const unresolved = readTree(store, store.head).some(blob => /cleanup|transition/i.test(blob.path) && blob.bytes.toString("utf8").includes(component));
      if (unresolved) throw new Error("Cleanup evidence exists without canonical import ownership");
      if (source) {
        if (source.repository !== repository) throw new Error("Source evidence identity differs");
        const messages = raw(source, "log", "--format=%B", source.head);
        if (messages.split(/\r?\n/).some(line => line === `Migration-Component: ${component}`)) throw new Error("Source cleanup evidence exists without canonical import receipt");
        if (readTree(source, source.head, "AGENTS.md").some(blob => blob.bytes.toString("utf8").includes(`component: ${component}.`))) throw new Error("Source guidance records unresolved migration ownership");
      }
    }
    return owner;
  } catch (error) { return { kind: "blocked", findings: [fail(component, error instanceof Error ? error.message : "Ownership unavailable")] }; }
}
