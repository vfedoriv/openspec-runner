import { createHash } from "node:crypto";
import { stableDigest } from "./coordination-state.js";
import type { Finding, Inventory, InventoryEntry, Receipt, SelectedRepository } from "./migration-types.js";

const domains = new Set(["inventory", "receipt", "plan", "operation", "token"]);
const bytewise = (a: string, b: string) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
const plain = (value: unknown, label: string): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype)
    throw new Error(`${label} must be a plain object`);
  return value as Record<string, unknown>;
};

function closed(value: Record<string, unknown>, fields: string[], label: string): void {
  for (const key of Object.keys(value)) {
    if (!fields.includes(key) || ["__proto__", "constructor", "prototype"].includes(key))
      throw new Error(`${label} contains an unknown or unsafe field`);
  }
}

function jsonValue(value: unknown, label: string, seen = new Set<object>()): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new Error(`${label} contains a cycle`);
    seen.add(value);
    for (const item of value) jsonValue(item, label, seen);
    seen.delete(value);
    return;
  }
  if (value && typeof value === "object") {
    if (seen.has(value)) throw new Error(`${label} contains a cycle`);
    const object = plain(value, label);
    seen.add(object);
    for (const [key, item] of Object.entries(object)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) throw new Error(`${label} contains an unsafe key`);
      jsonValue(item, label, seen);
    }
    seen.delete(object);
    return;
  }
  throw new Error(`${label} contains a non-JSON value`);
}

function text(value: unknown, label: string, nullable = false): void {
  if (nullable && value === null) return;
  if (typeof value !== "string" || !value || /[\x00-\x1f\x7f]/.test(value)) throw new Error(`${label} must be nonempty plain text`);
}

function nullableText(value: unknown, label: string): void { text(value, label, true); }

function count(value: unknown, label: string): void {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${label} must be a nonnegative integer`);
}

function sha(value: unknown, label: string, allowEmpty = false): void {
  if (allowEmpty && value === "") return;
  if (typeof value !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)) throw new Error(`${label} must be a full Git object ID`);
}

function digest(value: unknown, label: string): void {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new Error(`${label} must be a SHA-256 digest`);
}

function snapshotBlob(value: unknown, label: string): void {
  const blob = plain(value, label);
  closed(blob, ["path", "mode", "bytes", "digest"], label);
  text(blob.path, `${label}.path`);
  text(blob.mode, `${label}.mode`);
  if (typeof blob.bytes !== "string") throw new Error(`${label}.bytes must be base64 text`);
  digest(blob.digest, `${label}.digest`);
  const bytes = Buffer.from(blob.bytes, "base64");
  if (bytes.toString("base64") !== blob.bytes || createHash("sha256").update(bytes).digest("hex") !== blob.digest)
    throw new Error(`${label} content does not match its raw-byte digest`);
}

function snapshotEdits(value: unknown, label: string): void {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  for (const [index, item] of value.entries()) {
    const edit = plain(item, `${label}[${index}]`);
    closed(edit, ["path", "before", "after", "reason"], `${label}[${index}]`);
    text(edit.path, `${label}[${index}].path`);
    text(edit.reason, `${label}[${index}].reason`);
    for (const side of ["before", "after"]) if (edit[side] !== null) snapshotBlob(edit[side], `${label}[${index}].${side}`);
    if (index > 0) {
      const previous = plain(value[index - 1], `${label}[${index - 1}]`);
      if (bytewise(String(previous.path), String(edit.path)) > 0) throw new Error(`${label} must be path sorted`);
    }
  }
}

function entry(value: unknown, label: string): asserts value is InventoryEntry {
  const item = plain(value, label);
  closed(item, ["sourcePath", "targetPath", "sourceMode", "targetMode", "sourceBytes", "targetBytes", "sourceDigest", "targetDigest", "disposition", "reason"], label);
  nullableText(item.sourcePath, `${label}.sourcePath`);
  nullableText(item.targetPath, `${label}.targetPath`);
  nullableText(item.sourceMode, `${label}.sourceMode`);
  nullableText(item.targetMode, `${label}.targetMode`);
  if (item.sourceBytes !== null) count(item.sourceBytes, `${label}.sourceBytes`);
  if (item.targetBytes !== null) count(item.targetBytes, `${label}.targetBytes`);
  if (item.sourceDigest !== null) digest(item.sourceDigest, `${label}.sourceDigest`);
  if (item.targetDigest !== null) digest(item.targetDigest, `${label}.targetDigest`);
  if (!["copy", "rename", "convert", "generate", "reuse"].includes(String(item.disposition))) throw new Error(`${label}.disposition is unsupported`);
  text(item.reason, `${label}.reason`);
}

function finding(value: unknown, label: string): asserts value is Finding {
  const item = plain(value, label);
  closed(item, ["code", "severity", "phase", "scope", "component", "path", "destination", "sourceRepository", "originRevision", "handling", "remediation"], label);
  text(item.code, `${label}.code`);
  if (!["blocker", "warning", "info"].includes(String(item.severity))) throw new Error(`${label}.severity is unsupported`);
  text(item.phase, `${label}.phase`);
  text(item.scope, `${label}.scope`);
  for (const key of ["component", "path", "destination", "sourceRepository", "handling"]) if (key in item) text(item[key], `${label}.${key}`);
  if ("originRevision" in item) sha(item.originRevision, `${label}.originRevision`);
  text(item.remediation, `${label}.remediation`);
}

function validateSelection(value: unknown): void {
  const selection = plain(value, "Selection");
  closed(selection, ["version", "id", "store", "components"], "Selection");
  if (selection.version !== 1) throw new Error("Unsupported selection version");
  text(selection.id, "Selection.id");
  const store = plain(selection.store, "Selection.store");
  closed(store, ["id", "repository", "branch"], "Selection.store");
  for (const key of ["id", "repository", "branch"]) text(store[key], `Selection.store.${key}`);
  const components = plain(selection.components, "Selection.components");
  if (!Object.keys(components).length) throw new Error("Selection.components must be nonempty");
  for (const [id, selected] of Object.entries(components)) {
    text(id, "Selection component ID");
    selectionEntry(selected, `Selection.components.${id}`);
  }
}

function selectionEntry(value: unknown, label: string): asserts value is SelectedRepository {
  const item = plain(value, label);
  closed(item, ["repository", "branch"], label);
  text(item.repository, `${label}.repository`);
  text(item.branch, `${label}.branch`);
}

function validateInventory(value: unknown): asserts value is Inventory {
  const item = plain(value, "Inventory");
  closed(item, ["schemaVersion", "projectionVersion", "componentId", "sourceRepository", "sourceBranch", "sourceCommit", "sourceTree", "destinationRoot", "counts", "entries", "conversionRuleIds", "priorWithdrawalDigest"], "Inventory");
  if (item.schemaVersion !== 1 || item.projectionVersion !== 1) throw new Error("Unsupported inventory version");
  for (const key of ["componentId", "sourceRepository", "sourceBranch", "destinationRoot"]) text(item[key], `Inventory.${key}`);
  sha(item.sourceCommit, "Inventory.sourceCommit");
  sha(item.sourceTree, "Inventory.sourceTree", true);
  if (item.priorWithdrawalDigest !== undefined) digest(item.priorWithdrawalDigest, "Inventory.priorWithdrawalDigest");
  const counts = plain(item.counts, "Inventory.counts");
  closed(counts, ["specs", "active", "archived", "trackedFiles"], "Inventory.counts");
  for (const key of ["specs", "active", "archived", "trackedFiles"]) count(counts[key], `Inventory.counts.${key}`);
  if (!Array.isArray(item.entries)) throw new Error("Inventory.entries must be an array");
  for (const [index, value] of item.entries.entries()) entry(value, `Inventory.entries[${index}]`);
  for (let index = 1; index < item.entries.length; index++) {
    const before = item.entries[index - 1], current = item.entries[index];
    const comparison = bytewise(before.targetPath ?? before.sourcePath ?? "", current.targetPath ?? current.sourcePath ?? "") ||
      bytewise(before.sourcePath ?? "", current.sourcePath ?? "");
    if (comparison > 0) throw new Error("Inventory entries must be path sorted");
  }
  if (!Array.isArray(item.conversionRuleIds) || item.conversionRuleIds.some(rule => typeof rule !== "string" || !rule))
    throw new Error("Inventory.conversionRuleIds must be a string array");
  if (item.conversionRuleIds.some((rule, index, rules) => index > 0 && bytewise(rules[index - 1], rule) > 0))
    throw new Error("Inventory conversion rules must be sorted");
}

function validateReceipt(value: unknown): asserts value is Receipt {
  const item = plain(value, "Receipt");
  closed(item, ["schemaVersion", "projectionVersion", "migrationId", "storeId", "storeRepository", "storeBranch", "previousStoreTip", "components", "sharedOutputs", "inventoryDigests", "findings", "planDigest"], "Receipt");
  if (item.schemaVersion !== 1 || item.projectionVersion !== 1) throw new Error("Unsupported receipt version");
  for (const key of ["migrationId", "storeId", "storeRepository", "storeBranch"]) text(item[key], `Receipt.${key}`);
  sha(item.previousStoreTip, "Receipt.previousStoreTip");
  digest(item.planDigest, "Receipt.planDigest");
  const components = plain(item.components, "Receipt.components");
  if (!Object.keys(components).length) throw new Error("Receipt.components must be nonempty");
  for (const [id, value] of Object.entries(components)) {
    text(id, "Receipt component ID");
    selectionEntry(value, `Receipt.components.${id}`);
  }
  if (!Array.isArray(item.sharedOutputs)) throw new Error("Receipt.sharedOutputs must be an array");
  for (const [index, value] of item.sharedOutputs.entries()) entry(value, `Receipt.sharedOutputs[${index}]`);
  if (item.sharedOutputs.some((value, index, values) => index > 0 && bytewise(values[index - 1].targetPath ?? "", value.targetPath ?? "") > 0))
    throw new Error("Receipt shared outputs must be path sorted");
  const inventoryDigests = plain(item.inventoryDigests, "Receipt.inventoryDigests");
  if (Object.keys(inventoryDigests).length !== Object.keys(components).length) throw new Error("Receipt inventory coverage is incomplete");
  for (const id of Object.keys(components)) digest(inventoryDigests[id], `Receipt.inventoryDigests.${id}`);
  if (!Array.isArray(item.findings)) throw new Error("Receipt.findings must be an array");
  for (const [index, value] of item.findings.entries()) finding(value, `Receipt.findings[${index}]`);
  if (item.findings.some((value, index, values) => index > 0 &&
      (bytewise(values[index - 1].component ?? "", value.component ?? "") ||
       bytewise(values[index - 1].path ?? "", value.path ?? "") || bytewise(values[index - 1].code, value.code)) > 0))
    throw new Error("Receipt findings must be ordered");
}

function validatePlan(value: unknown): void {
  const item = plain(value, "Portable plan");
  closed(item, ["selection", "previousStoreTip", "inventoryDigests", "sharedOutputs", "findings"], "Portable plan");
  validateSelection(item.selection);
  sha(item.previousStoreTip, "Portable plan.previousStoreTip");
  const selection = item.selection as { components: Record<string, unknown> };
  const digests = plain(item.inventoryDigests, "Portable plan.inventoryDigests");
  if (Object.keys(digests).length !== Object.keys(selection.components).length) throw new Error("Portable plan inventory coverage is incomplete");
  for (const id of Object.keys(selection.components)) digest(digests[id], `Portable plan.inventoryDigests.${id}`);
  if (!Array.isArray(item.sharedOutputs)) throw new Error("Portable plan.sharedOutputs must be an array");
  for (const [index, value] of item.sharedOutputs.entries()) entry(value, `Portable plan.sharedOutputs[${index}]`);
  if (item.sharedOutputs.some((value, index, values) => index > 0 && bytewise(values[index - 1].targetPath ?? "", value.targetPath ?? "") > 0))
    throw new Error("Portable plan shared outputs must be path sorted");
  if (!Array.isArray(item.findings)) throw new Error("Portable plan.findings must be an array");
  for (const [index, value] of item.findings.entries()) finding(value, `Portable plan.findings[${index}]`);
  if (item.findings.some((value, index, values) => index > 0 &&
      (bytewise(values[index - 1].component ?? "", value.component ?? "") ||
       bytewise(values[index - 1].path ?? "", value.path ?? "") || bytewise(values[index - 1].code, value.code)) > 0))
    throw new Error("Portable plan findings must be ordered");
}

function validateOperation(value: unknown): void {
  const item = plain(value, "Operation identity");
  closed(item, ["action", "selection", "component", "parents", "projectedEdits", "predecessor"], "Operation identity");
  if (item.action !== "import") throw new Error("Unsupported migration operation action");
  validateSelection(item.selection);
  nullableText(item.component, "Operation identity.component");
  nullableText(item.predecessor, "Operation identity.predecessor");
  const parents = plain(item.parents, "Operation identity.parents");
  closed(parents, ["store", "components"], "Operation identity.parents");
  sha(parents.store, "Operation identity.parents.store");
  const sourceHeads = plain(parents.components, "Operation identity component parents");
  const selection = item.selection as { components: Record<string, unknown> };
  if (Object.keys(sourceHeads).length !== Object.keys(selection.components).length) throw new Error("Operation parent coverage is incomplete");
  for (const id of Object.keys(selection.components)) if (!Object.hasOwn(sourceHeads, id)) throw new Error(`Operation parent ${id} is missing`);
  for (const [id, head] of Object.entries(sourceHeads)) if (head !== null) sha(head, `Operation identity parent ${id}`);
  snapshotEdits(item.projectedEdits, "Operation identity.projectedEdits");
}

function validateToken(value: unknown): void {
  const item = plain(value, "Local migration token");
  closed(item, ["action", "selection", "operationId", "expectedAbsentRef", "mapBytesDigest", "mapIdentity", "selectionBytesDigest", "selectionFilePath", "selectionFileIdentity", "checkouts", "edits", "findings", "inventories", "receiptDigest", "unscannedScopes"], "Local migration token");
  if (item.action !== "import") throw new Error("Unsupported local migration token action");
  validateSelection(item.selection);
  digest(item.operationId, "Local migration token.operationId");
  text(item.expectedAbsentRef, "Local migration token.expectedAbsentRef");
  digest(item.mapBytesDigest, "Local migration token.mapBytesDigest");
  digest(item.selectionBytesDigest, "Local migration token.selectionBytesDigest");
  text(item.selectionFilePath, "Local migration token.selectionFilePath");
  digest(item.receiptDigest, "Local migration token.receiptDigest");
  if (!Array.isArray(item.mapIdentity) || item.mapIdentity.length < 3 || item.mapIdentity.some(value =>
    typeof value !== "string" && typeof value !== "number" && value !== null)) throw new Error("Local migration token map identity is invalid");
  const fileIdentity = plain(item.selectionFileIdentity, "Local migration token selection file identity");
  closed(fileIdentity, ["device", "inode", "size", "modified", "changed"], "Local migration token selection file identity");
  for (const key of ["device", "inode", "size", "modified", "changed"]) {
    if (typeof fileIdentity[key] !== "number" || !Number.isFinite(fileIdentity[key])) throw new Error(`Local migration token selection identity ${key} is invalid`);
  }
  const checkouts = plain(item.checkouts, "Local migration token.checkouts");
  closed(checkouts, ["store", "components"], "Local migration token.checkouts");
  const store = plain(checkouts.store, "Local migration token Store checkout");
  closed(store, ["repository", "common", "root", "branch", "head"], "Local migration token Store checkout");
  for (const key of ["repository", "common", "root", "branch"]) text(store[key], `Local migration token Store checkout.${key}`);
  sha(store.head, "Local migration token Store head");
  const selected = item.selection as { components: Record<string, unknown> };
  const checkoutsById = plain(checkouts.components, "Local migration token component checkouts");
  if (Object.keys(checkoutsById).length !== Object.keys(selected.components).length) throw new Error("Local migration token checkout coverage is incomplete");
  for (const id of Object.keys(selected.components)) {
    if (!Object.hasOwn(checkoutsById, id)) throw new Error(`Local migration token checkout ${id} is missing`);
    const checkout = checkoutsById[id];
    if (checkout === null) continue;
    const componentCheckout = plain(checkout, `Local migration token checkout ${id}`);
    closed(componentCheckout, ["repository", "common", "root", "branch", "head"], `Local migration token checkout ${id}`);
    for (const key of ["repository", "common", "root", "branch"]) text(componentCheckout[key], `Local migration token checkout ${id}.${key}`);
    sha(componentCheckout.head, `Local migration token checkout ${id}.head`);
  }
  snapshotEdits(item.edits, "Local migration token edits");
  if (!Array.isArray(item.findings)) throw new Error("Local migration token findings must be an array");
  for (const [index, value] of item.findings.entries()) finding(value, `Local migration token finding ${index}`);
  const inventories = plain(item.inventories, "Local migration token inventories");
  if (Object.keys(inventories).length !== Object.keys(selected.components).length) throw new Error("Local migration token inventory coverage is incomplete");
  for (const id of Object.keys(selected.components)) if (!Object.hasOwn(inventories, id)) throw new Error(`Local migration token inventory ${id} is missing`);
  for (const [id, inventory] of Object.entries(inventories)) {
    validateInventory(inventory);
    if (inventory.componentId !== id) throw new Error(`Local migration token inventory ${id} has a mismatched component ID`);
  }
  if (!Array.isArray(item.unscannedScopes)) throw new Error("Local migration token unscannedScopes must be an array");
  for (const [index, value] of item.unscannedScopes.entries()) {
    const scope = plain(value, `Local migration token unscanned scope ${index}`);
    closed(scope, ["component", "scope"], "Local migration token unscanned scope");
    text(scope.component, "Local migration token unscanned component");
    if (scope.scope !== "source" && scope.scope !== "destination") throw new Error("Local migration token unscanned scope is unsupported");
  }
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])]));
  return value;
}

/** Stable, closed, domain-separated evidence digest for migration records and local intent. */
export function migrationDigest(domain: string, value: unknown): string {
  if (!domains.has(domain)) throw new Error("Unsupported migration digest domain");
  if (domain === "inventory") validateInventory(value);
  if (domain === "receipt") validateReceipt(value);
  if (domain === "plan") validatePlan(value);
  if (domain === "operation") validateOperation(value);
  if (domain === "token") validateToken(value);
  jsonValue(value, "Migration digest value");
  return stableDigest({ value: { version: 1, domain, value: canonical(value) } });
}

/** Shared approval-token builder for import and later per-component cleanup previews. */
export function migrationToken(value: unknown): string { return migrationDigest("token", value); }

/** Encode a validated portable record with recursively sorted keys and no whitespace. */
export function encodeInventory(inventory: Inventory): Buffer {
  validateInventory(inventory);
  return Buffer.from(JSON.stringify(canonical(inventory)), "utf8");
}

/** Encode a validated portable record with recursively sorted keys and no whitespace. */
export function encodeReceipt(receipt: Receipt): Buffer {
  validateReceipt(receipt);
  return Buffer.from(JSON.stringify(canonical(receipt)), "utf8");
}
