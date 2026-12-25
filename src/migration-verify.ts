import { migrationOwner, verifyWithdrawal } from "./migration-ownership.js";
import { createHash } from "node:crypto";
import { parseDocument } from "yaml";
import { git, repository } from "./system.js";
import { decodeSelection, resolveSelectionScope } from "./migration-selection.js";
import { readTree } from "./migration-git.js";
import { projectComponent, sharedSettings } from "./migration-project.js";
import { scanReferences } from "./migration-references.js";
import { encodeInventory, encodeReceipt, migrationDigest } from "./migration-evidence.js";
import { migrationJournals } from "./migration-journal.js";
import { publicResult } from "./migration-plan.js";
import type { Blob, Checkout, Edit, Finding, Inventory, Lookup, Proof, Receipt, Scope, Selection, Snapshot } from "./migration-types.js";

const bytewise = (a: string, b: string) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) :
  value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort(bytewise).map(key => [key, canonical((value as Record<string, unknown>)[key])])) : value;
const offlineGit = (repo: Pick<Checkout, "root">, ...args: string[]) => git(repo.root, "--no-replace-objects", ...args);

function finding(code: string, remediation: string, component?: string, path?: string, severity: Finding["severity"] = "blocker"): Finding {
  return { code, severity, phase: "verification", scope: component ? "component" : "group",
    ...(component ? { component } : {}), ...(path ? { path } : {}), remediation };
}

function ordered(items: Finding[]): Finding[] {
  const unique = new Map<string, Finding>();
  for (const item of items) unique.set(JSON.stringify([item.code, item.component ?? "", item.path ?? "", item.scope]), item);
  return [...unique.values()].sort((a, b) => bytewise(a.component ?? "", b.component ?? "") ||
    bytewise(a.path ?? "", b.path ?? "") || bytewise(a.code, b.code));
}

function fullCommit(value: string): boolean { return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value); }

function parseRecord<T>(bytes: Buffer, label: string): T {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new Error(`${label} is not valid UTF-8`); }
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length) throw new Error(`${label} has duplicate or invalid keys`);
  try { return JSON.parse(text) as T; }
  catch { throw new Error(`${label} is not valid JSON`); }
}

function recordPath(id: string): string { return `runner/migrations/${id}/import.json`; }
function inventoryPath(id: string, component: string): string { return `runner/migrations/${id}/files/${component}.json`; }

function readBlob(repo: Checkout, revision: string, path: string): Blob | undefined {
  return readTree(repo, revision, path).find(item => item.path === path);
}

function receiptAt(repo: Checkout, revision: string, id: string): Receipt {
  const blob = readBlob(repo, revision, recordPath(id));
  if (!blob) throw new Error(`Migration receipt ${id} is missing at the requested Store revision`);
  if (blob.mode !== "100644") throw new Error("Migration receipt must be a regular non-executable Git file");
  const value = parseRecord<Receipt>(blob.bytes, "Migration receipt");
  migrationDigest("receipt", value);
  if (!encodeReceipt(value).equals(blob.bytes)) throw new Error("Migration receipt is not in canonical form");
  if (value.migrationId !== id) throw new Error("Migration receipt ID does not match the requested ID");
  return value;
}

function selectionFromReceipt(receipt: Receipt): Selection {
  return decodeSelection(Buffer.from(JSON.stringify({
    version: 1,
    id: receipt.migrationId,
    store: { id: receipt.storeId, repository: receipt.storeRepository, branch: receipt.storeBranch },
    components: receipt.components,
  }), "utf8"));
}

function commitParents(repo: Checkout, revision: string): string[] {
  const raw = offlineGit(repo, "show", "-s", "--format=%P", revision);
  return raw ? raw.split(/\s+/) : [];
}

function isAncestor(repo: Checkout, parent: string, child: string): boolean {
  try { offlineGit(repo, "merge-base", "--is-ancestor", parent, child); return true; }
  catch { return false; }
}

function firstParentHistory(repo: Checkout, revision: string): string[] {
  return offlineGit(repo, "rev-list", "--first-parent", "--reverse", revision).split(/\r?\n/).filter(Boolean);
}

function findIntroduction(repo: Checkout, revision: string, id: string): { commit: string; history: string[] } {
  const history = firstParentHistory(repo, revision);
  const path = recordPath(id);
  const intro = history.find(commit => Boolean(readBlob(repo, commit, path)));
  if (!intro) throw new Error("Migration receipt is absent from the selected Store branch history");
  return { commit: intro, history: history.slice(history.indexOf(intro)) };
}

function inspectImmutableHistory(repo: Checkout, revision: string, receipt: Receipt): Finding[] {
  const { commit, history } = findIntroduction(repo, revision, receipt.migrationId);
  const parents = commitParents(repo, commit);
  if (!parents.length || !isAncestor(repo, receipt.previousStoreTip, parents[0]))
    return [finding("receipt_rewritten", "The receipt was introduced without its recorded Store parent in first-parent history.")];
  const paths = [recordPath(receipt.migrationId), ...Object.keys(receipt.components).map(id => inventoryPath(receipt.migrationId, id))];
  const base = new Map(paths.map(path => [path, readBlob(repo, commit, path)?.bytes ?? null]));
  const root = `runner/migrations/${receipt.migrationId}`;
  const baseRecords = new Map(readTree(repo, commit, root).map(blob => [blob.path, `${blob.mode}:${blob.digest}`]));
  const findings: Finding[] = [];
  const expectedRecords = new Set(paths);
  for (const path of baseRecords.keys()) if (!expectedRecords.has(path))
    findings.push(finding("receipt_extra_record", "The delivered migration record directory contains an unreviewed extra record.", undefined, path));
  for (const path of expectedRecords) if (!baseRecords.has(path))
    findings.push(finding("inventory_missing", "A required migration record is missing at first delivery.", undefined, path));
  for (const later of history.slice(1)) {
    const records = new Map(readTree(repo, later, root).map(blob => [blob.path, `${blob.mode}:${blob.digest}`]));
    const allowedWithdrawals = new Set(Object.keys(receipt.components).map(id => `${root}/withdrawals/${id}.json`));
    if ([...records.keys()].some(path => !baseRecords.has(path) && !allowedWithdrawals.has(path)) || [...baseRecords].some(([path, value]) => records.get(path) !== value))
      findings.push(finding("receipt_rewritten", "The complete migration record directory changed after first delivery; reconcile this Store history.", undefined, root));
    for (const path of paths) {
      const current = readBlob(repo, later, path)?.bytes ?? null;
      const original = base.get(path) ?? null;
      if (current === null || original === null || !current.equals(original)) {
        findings.push(finding(path === recordPath(receipt.migrationId) ? "receipt_rewritten" : "inventory_rewritten",
          "Migration receipt and inventory records are immutable after their first delivery; reconcile this Store history.", undefined, path));
      }
    }
  }
  for (const [id, selected] of Object.entries(receipt.components)) {
    const owner = migrationOwner({ ...repo, head: revision }, id, selected.repository);
    if (owner.kind === "blocked") findings.push(...owner.findings);
  }
  return findings;
}

/** Verify shared durable history without requiring any source checkout. */
export function verifyMigrationHistory(store: Checkout, id: string): Finding[] {
  try {
    return inspectImmutableHistory(store, store.head, receiptAt(store, store.head, id));
  } catch {
    return [finding("store_delivery_invalid", "Reconcile canonical Store delivery evidence before continuing.")];
  }
}

function counts(blobs: Blob[]) {
  const active = new Set<string>(), archived = new Set<string>();
  let specs = 0;
  for (const blob of blobs) {
    if (/^openspec\/specs\//.test(blob.path)) specs++;
    const change = /^openspec\/changes\/([^/]+)\//.exec(blob.path);
    if (change && change[1] !== "archive") active.add(change[1]);
    const archive = /^openspec\/changes\/archive\/([^/]+)(?:\/|$)/.exec(blob.path);
    if (archive) archived.add(archive[1]);
  }
  return { specs, active: active.size, archived: archived.size, trackedFiles: blobs.length };
}

/** Build a Snapshot only from the pinned Git tree, never from the current index or worktree. */
function pinnedSnapshot(checkout: Checkout): Snapshot {
  const blobs = readTree(checkout, checkout.head, "openspec");
  let tree = "";
  if (blobs.length) tree = offlineGit(checkout, "rev-parse", "--verify", `${checkout.head}:openspec`);
  return { checkout, tree, blobs, counts: counts(blobs), findings: [] };
}

function sameRecord(a: unknown, b: unknown): boolean {
  try { return migrationDigest("receipt", a) === migrationDigest("receipt", b); }
  catch { return false; }
}

function sharedOutputRecords(edits: Array<{ path: string; before: Blob | null; after: Blob | null; reason: string }>) {
  return edits.map(edit => ({
    sourcePath: null,
    targetPath: edit.path,
    sourceMode: edit.before?.mode ?? null,
    targetMode: edit.after?.mode ?? null,
    sourceBytes: edit.before?.bytes.length ?? null,
    targetBytes: edit.after?.bytes.length ?? null,
    sourceDigest: edit.before?.digest ?? null,
    targetDigest: edit.after?.digest ?? null,
    disposition: edit.after ? "generate" as const : "copy" as const,
    reason: edit.reason,
  })).sort((a, b) => bytewise(a.targetPath ?? "", b.targetPath ?? ""));
}

interface Replay {
  inventories: Record<string, Inventory>;
  edits: Array<{ path: string; before: Blob | null; after: Blob | null; reason: string }>;
  findings: Finding[];
}

function journalEdit(edit: Edit): unknown {
  const side = (blob: Edit["before"]) => blob ? {
    path: blob.path,
    mode: blob.mode,
    bytes: blob.bytes.toString("base64"),
    digest: blob.digest,
  } : null;
  return { path: edit.path, before: side(edit.before), after: side(edit.after), reason: edit.reason };
}

function evidenceEdit(path: string, bytes: Buffer, reason: string): Edit {
  return { path, before: null, after: { path, mode: "100644", bytes, digest: createHash("sha256").update(bytes).digest("hex") }, reason };
}

function checkLocalJournals(scope: Scope, receipt: Receipt, replay: Replay): Finding[] {
  if (!scope.store) return [];
  let journals;
  try { journals = migrationJournals(scope.store, receipt.migrationId); }
  catch {
    return [finding("local_journal_invalid", "Inspect the local migration journal; it is malformed, redirected, or belongs to another Store.")];
  }
  if (!journals.length) return [];
  const problem = (detail: string) => finding("local_journal_mismatch", detail);
  const selection = selectionFromReceipt(receipt);
  const receiptDigest = migrationDigest("receipt", receipt);
  if (journals.some(journal => journal.id !== receipt.migrationId || journal.receiptDigest !== receiptDigest ||
      journal.checkouts.store.repository !== receipt.storeRepository || journal.checkouts.store.branch !== receipt.storeBranch ||
      JSON.stringify(canonical(journal.selection)) !== JSON.stringify(canonical(selection))))
    return [problem("A local operation journal does not match the portable import receipt, Store, or selection.")];
  const imports = journals.filter(journal => journal.action === "import");
  if (imports.length > 1) return [problem("More than one local import operation claims this migration ID; reconcile the competing records.")];
  if (imports.length === 0) return [];
  const journal = imports[0];
  if (journal.parent !== receipt.previousStoreTip ||
      journal.expectedAbsentRef !== `refs/heads/migration/${receipt.migrationId}/import` ||
      journal.target.repository !== receipt.storeRepository || journal.target.branch !== receipt.storeBranch)
    return [problem("The local import operation does not match the portable receipt parent, Store, or review ref.")];

  const ids = Object.keys(receipt.components).sort(bytewise);
  if (ids.length === Object.keys(replay.inventories).length && ids.every(id => replay.inventories[id])) {
    const evidenceEdits = ids.map(id => {
      const path = inventoryPath(receipt.migrationId, id);
      return evidenceEdit(path, encodeInventory(replay.inventories[id]), `Write the canonical ${id} component inventory.`);
    });
    const receiptPathname = recordPath(receipt.migrationId);
    evidenceEdits.push(evidenceEdit(receiptPathname, encodeReceipt(receipt), "Write the canonical portable group import receipt."));
    const projectedEdits = [...replay.edits, ...evidenceEdits].sort((left, right) => bytewise(left.path, right.path));
    const operationId = migrationDigest("operation", {
      action: "import",
      selection,
      component: null,
      parents: {
        store: receipt.previousStoreTip,
        components: Object.fromEntries(ids.map(id => [id, replay.inventories[id].sourceCommit])),
      },
      projectedEdits: projectedEdits.map(journalEdit),
      predecessor: null,
    });
    if (journal.operationId !== operationId)
      return [problem("The local operation ID does not reproduce from the complete pinned projection.")];
  }
  return [];
}

function replayProjection(scope: Scope, receipt: Receipt, ids: string[], evidenceRevision: string): Replay {
  const parentScope: Scope = {
    ...scope,
    store: scope.store ? { ...scope.store, head: receipt.previousStoreTip } : undefined,
    findings: [],
  };
  const projections = new Map<string, ReturnType<typeof projectComponent>>();
  const snapshots: Record<string, Snapshot> = {};
  for (const id of ids) {
    const selected = receipt.components[id];
    const checkout = scope.components[id];
    if (!selected || !checkout) throw new Error(`Selected component ${id} has no local source checkout`);
    const stored = readBlob(scope.store!, evidenceRevision, inventoryPath(receipt.migrationId, id));
    if (!stored) throw new Error(`Component inventory ${id} is missing from the Store receipt revision`);
    if (stored.mode !== "100644") throw new Error(`Component inventory ${id} is not a regular non-executable Git file`);
    const inventory = parseRecord<Inventory>(stored.bytes, `Inventory ${id}`);
    const storedDigest = migrationDigest("inventory", inventory);
    if (!encodeInventory(inventory).equals(stored.bytes) || storedDigest !== receipt.inventoryDigests[id] || inventory.componentId !== id)
      throw new Error(`Component inventory ${id} is malformed or does not match its receipt digest`);
    if (inventory.sourceRepository !== selected.repository || inventory.sourceBranch !== selected.branch)
      throw new Error(`Component inventory ${id} does not match the receipt selection`);
    if (!fullCommit(inventory.sourceCommit) || !fullCommit(inventory.sourceTree))
      throw new Error(`Component inventory ${id} has an unsupported pinned revision`);
    const sourceCheckout = { ...checkout, head: inventory.sourceCommit };
    const source = pinnedSnapshot(sourceCheckout);
    if (source.tree !== inventory.sourceTree) throw new Error(`Component inventory ${id} source tree does not match its pinned commit`);
    snapshots[id] = source;
    parentScope.components = { ...parentScope.components, [id]: sourceCheckout };
    const projection = projectComponent(parentScope, id, source);
    const owner = migrationOwner({ ...scope.store!, head: receipt.previousStoreTip }, id, inventory.sourceRepository, sourceCheckout);
    if (owner.kind === "blocked" || owner.kind === "active") throw new Error("Import has invalid prior component ownership");
    if (owner.kind === "withdrawn") {
      const findings = verifyWithdrawal(owner.withdrawal, sourceCheckout, owner.inventory);
      if (findings.length) throw new Error("Prior withdrawal restoration does not reproduce");
      projection.inventory.priorWithdrawalDigest = owner.digest;
    }
    if (migrationDigest("inventory", projection.inventory) !== storedDigest)
      throw new Error(`Component inventory ${id} does not reproduce from its pinned source`);
    projections.set(id, projection);
  }
  const edits = [...projections.values()].flatMap(item => item.edits);
  let shared: Array<{ path: string; before: Blob | null; after: Blob | null; reason: string }> = [];
  try { if (parentScope.store) shared = sharedSettings(parentScope); }
  catch { throw new Error("Shared Store settings no longer reproduce the import projection"); }
  const sharedOutputs = sharedOutputRecords(shared);
  if (migrationDigest("plan", {
    selection: selectionFromReceipt(receipt),
    previousStoreTip: receipt.previousStoreTip,
    inventoryDigests: receipt.inventoryDigests,
    sharedOutputs: receipt.sharedOutputs,
    findings: receipt.findings,
  }) !== receipt.planDigest)
    throw new Error("Receipt plan digest is invalid");
  if (JSON.stringify(canonical(sharedOutputs)) !== JSON.stringify(canonical(receipt.sharedOutputs)))
    throw new Error("Shared Store outputs do not reproduce from the recorded parent");
  const referenceFindings = scanReferences(parentScope, snapshots);
  return {
    inventories: Object.fromEntries([...projections].map(([id, item]) => [id, item.inventory])),
    edits: [...edits, ...shared],
    findings: ordered([...projections.values()].flatMap(item => item.findings).concat(referenceFindings)),
  };
}

function publicFindings(findings: Finding[], id: string): Finding[] {
  return publicResult({ files: [], diffs: [], observations: [], findings, migrationId: id }).findings;
}

function componentAliases(repo: Checkout, revision: string, ids: string[]): Finding[] {
  const paths = readTree(repo, revision, "components").map(blob => blob.path);
  const expected = new Map(ids.map(id => [id.normalize("NFC").toUpperCase(), id]));
  const findings: Finding[] = [];
  for (const path of paths) {
    const match = /^components\/([^/]+)(?:\/|$)/.exec(path);
    if (!match) continue;
    const selected = expected.get(match[1].normalize("NFC").toUpperCase());
    if (selected && selected !== match[1])
      findings.push(finding("component_path_alias", "A Store component path aliases a selected component ID.", selected, path));
  }
  return findings;
}

function comparePath(repo: Checkout, revision: string, expected: Blob | null, path: string): boolean {
  const actual = readBlob(repo, revision, path);
  if (!expected) return !actual;
  return !!actual && actual.mode === expected.mode && actual.bytes.equals(expected.bytes);
}

function treeMap(repo: Checkout, revision: string, prefix?: string): Map<string, Blob> {
  return new Map(readTree(repo, revision, prefix).map(blob => [blob.path, blob]));
}

function diffPaths(repo: Checkout, before: string, after: string): string[] {
  const a = treeMap(repo, before), b = treeMap(repo, after);
  const paths = new Set([...a.keys(), ...b.keys()]);
  return [...paths].filter(path => {
    const left = a.get(path), right = b.get(path);
    return !left || !right || left.mode !== right.mode || !left.bytes.equals(right.bytes);
  }).sort(bytewise);
}

function scopedPath(path: string, component: string): boolean {
  return path === `components/${component}` || path.startsWith(`components/${component}/`);
}

function checkExpectedTree(scope: Scope, receipt: Receipt, revision: string, mode: "candidate" | "delivered", replay: Replay): Finding[] {
  const findings: Finding[] = [];
  if (mode === "candidate") {
    const parents = commitParents(scope.store!, revision);
    if (parents.length !== 1 || parents[0] !== receipt.previousStoreTip)
      findings.push(finding("candidate_parent_mismatch", "The candidate must have exactly the recorded Store tip as its original parent."));
    const actualChanges = new Set(diffPaths(scope.store!, receipt.previousStoreTip, revision));
    const allowed = new Set<string>([
      ...replay.edits.map(edit => edit.path),
      recordPath(receipt.migrationId),
      ...Object.keys(receipt.components).map(id => inventoryPath(receipt.migrationId, id)),
    ]);
    for (const path of actualChanges) if (!allowed.has(path))
      findings.push(finding("candidate_extra_change", "The candidate contains a change outside the complete reviewed import projection.", undefined, path));
  }

  for (const edit of replay.edits) {
    if (mode === "candidate" || !edit.path.startsWith("components/") || Object.keys(receipt.components).some(id => scopedPath(edit.path, id))) {
      if (!comparePath(scope.store!, revision, edit.after, edit.path))
        findings.push(finding("projection_mismatch", "The Store tree does not match the independently reproduced import projection.", undefined, edit.path));
    }
  }
  for (const [id, projection] of Object.entries(replay.inventories)) {
    const root = `components/${id}/openspec`;
    const actual = readTree(scope.store!, revision, root);
    const expected = new Map(projection.entries.filter(item => item.targetPath && item.targetMode && item.targetDigest)
      .map(item => [item.targetPath!, { mode: item.targetMode!, digest: item.targetDigest! }]));
    if (actual.length !== expected.size || actual.some(blob => expected.get(blob.path)?.mode !== blob.mode || expected.get(blob.path)?.digest !== blob.digest))
      findings.push(finding("project_membership_mismatch", "The imported project has missing, extra, or changed tracked files.", id));
  }
  if (mode === "candidate") {
    const actualRecordRoot = readTree(scope.store!, revision, `runner/migrations/${receipt.migrationId}`);
    const expectedRecordPaths = new Set([recordPath(receipt.migrationId), ...Object.keys(receipt.components).map(id => inventoryPath(receipt.migrationId, id))]);
    for (const blob of actualRecordRoot) if (!expectedRecordPaths.has(blob.path))
      findings.push(finding("candidate_extra_change", "The candidate contains an extra migration record.", undefined, blob.path));
  }
  return findings;
}

function currentDrift(repo: Checkout, intro: string, current: string, receipt: Receipt): Finding[] {
  const findings: Finding[] = [];
  for (const id of Object.keys(receipt.components)) {
    const root = `components/${id}/openspec`;
    const before = treeMap(repo, intro, root), now = treeMap(repo, current, root);
    const paths = new Set([...before.keys(), ...now.keys()]);
    for (const path of paths) {
      if (!scopedPath(path, id)) continue;
      const a = before.get(path), b = now.get(path);
      if (!a || !b || a.mode !== b.mode || !a.bytes.equals(b.bytes))
        findings.push(finding("current_project_drift", "The verified import remains intact historically, while this Store project has changed since delivery.", id, path, "warning"));
    }
  }
  return findings;
}

function verifiedProof(scope: Scope, revision: string, mode: "candidate" | "delivered", component?: string): Proof {
  if (mode === "delivered" && !firstParentHistory(scope.store!, scope.store!.head).includes(revision))
    throw new Error("Delivered verification revision is not on the selected Store branch first-parent history");
  const receipt = receiptAt(scope.store!, revision, scope.selection.id);
  if (receipt.storeRepository !== scope.selection.store.repository || receipt.storeBranch !== scope.selection.store.branch ||
      receipt.storeId !== scope.selection.store.id)
    throw new Error("Receipt Store identity does not match the selected Store scope");
  const findings = [...scope.findings];
  const ids = component ? [component] : Object.keys(receipt.components).sort(bytewise);
  for (const id of ids) if (!Object.hasOwn(receipt.components, id)) throw new Error(`Receipt does not select component ${id}`);
  if (mode === "candidate" && component) throw new Error("Candidate verification always covers the complete import group");
  if (mode === "delivered") findings.push(...inspectImmutableHistory(scope.store!, revision, receipt));

  const replay = replayProjection(scope, receipt, ids, revision);
  findings.push(...checkLocalJournals(scope, receipt, replay));
  if (receipt.findings.some(item => item.severity === "blocker"))
    findings.push(finding("receipt_blocked", "The portable receipt records a blocked or incomplete import plan."));
  if (!component && JSON.stringify(canonical(publicFindings(replay.findings, receipt.migrationId))) !== JSON.stringify(canonical(receipt.findings)))
    findings.push(finding("receipt_findings_mismatch", "Portable findings do not reproduce from the pinned project projection."));
  findings.push(...checkExpectedTree(scope, receipt, mode === "candidate" ? revision : findIntroduction(scope.store!, revision, receipt.migrationId).commit,
    mode, replay));
  findings.push(...componentAliases(scope.store!, mode === "candidate" ? revision : findIntroduction(scope.store!, revision, receipt.migrationId).commit, ids));
  if (mode === "delivered" && component) {
    const storedInventories = Object.keys(receipt.components);
    for (const id of storedInventories) {
      if (id === component) continue;
      const blob = readBlob(scope.store!, revision, inventoryPath(receipt.migrationId, id));
      if (!blob) findings.push(finding("inventory_missing", "The peer component inventory is missing from this Store revision.", id));
      else {
        try {
          const inventory = parseRecord<Inventory>(blob.bytes, `Inventory ${id}`);
          if (migrationDigest("inventory", inventory) !== receipt.inventoryDigests[id] || !encodeInventory(inventory).equals(blob.bytes))
            findings.push(finding("inventory_rewritten", "The peer component inventory does not match its receipt digest.", id));
        } catch { findings.push(finding("inventory_invalid", "The peer component inventory is malformed.", id)); }
      }
    }
  }
  const verifiedComponentIds = ids.filter(id => !findings.some(item => item.severity === "blocker" && (!item.component || item.component === id)));
  if (mode === "delivered") {
    const intro = findIntroduction(scope.store!, revision, receipt.migrationId).commit;
    findings.push(...currentDrift(scope.store!, intro, revision, receipt));
  }
  const proofRevision = mode === "delivered" ? findIntroduction(scope.store!, revision, receipt.migrationId).commit : revision;
  return { receipt, revision: proofRevision, verifiedComponentIds, findings: ordered(findings) };
}

function localStore(input: Lookup): Checkout {
  const repo = repository(input.store);
  const head = offlineGit(repo, "rev-parse", "--verify", "HEAD^{commit}");
  if (!fullCommit(head)) throw new Error("Store checkout must contain a local commit");
  let branch = "";
  try { branch = offlineGit(repo, "branch", "--show-current"); } catch { /* A detached Store checkout can still read named local refs. */ }
  return { root: repo.root, common: repo.common, repository: "", branch, head };
}

function candidateRevision(repo: Checkout, id: string): string {
  const ref = `refs/heads/migration/${id}/import`;
  const revision = offlineGit(repo, "rev-parse", "--verify", `${ref}^{commit}`);
  if (!fullCommit(revision)) throw new Error("No complete local Store import candidate exists");
  return revision;
}

/** Independently verify either the local import candidate ref or the selected delivered Store branch. */
export function verifyImport(input: Lookup & { candidate?: boolean }): Proof {
  const initialStore = localStore(input);
  let revision: string;
  let receipt: Receipt;
  if (input.candidate) {
    revision = candidateRevision(initialStore, input.id);
    receipt = receiptAt(initialStore, revision, input.id);
  } else {
    const heads = offlineGit(initialStore, "for-each-ref", "--format=%(refname)", "refs/heads").split(/\r?\n/).filter(Boolean);
    const found: Array<{ ref: string; receipt: Receipt }> = [];
    for (const ref of heads) {
      const head = offlineGit(initialStore, "rev-parse", "--verify", `${ref}^{commit}`);
      const blob = readBlob(initialStore, head, recordPath(input.id));
      if (!blob) continue;
      const value = parseRecord<Receipt>(blob.bytes, "Migration receipt");
      migrationDigest("receipt", value);
      if (value.migrationId === input.id) found.push({ ref, receipt: value });
    }
    const matches = found.filter(item => {
      if (item.ref !== `refs/heads/${item.receipt.storeBranch}`) return false;
      const head = offlineGit(initialStore, "rev-parse", "--verify", `${item.ref}^{commit}`);
      const blob = readBlob(initialStore, head, recordPath(input.id));
      return !!blob && encodeReceipt(item.receipt).equals(blob.bytes);
    });
    if (matches.length !== 1) throw new Error(matches.length ? "Migration receipt is ambiguous across local Store branches" : "Migration receipt is not delivered on its selected Store branch");
    receipt = matches[0].receipt;
    const selectedRef = matches[0].ref;
    const candidateRef = `refs/heads/migration/${input.id}/import`;
    for (const item of found) {
      if (item.ref === selectedRef) continue;
      if (item.ref === candidateRef && migrationDigest("receipt", item.receipt) === migrationDigest("receipt", receipt)) continue;
      throw new Error("Conflicting migration receipt found on another local Store branch");
    }
    revision = offlineGit(initialStore, "rev-parse", "--verify", `${selectedRef}^{commit}`);
  }
  const selection = selectionFromReceipt(receipt);
  const scope = resolveSelectionScope(input, selection, input.candidate ? undefined : input.component ? [input.component] : undefined);
  if (input.candidate && input.component) throw new Error("Candidate verification always covers the complete import group");
  const proof = verifiedProof(scope, revision, input.candidate ? "candidate" : "delivered", input.component);
  return proof;
}

/** Verify one known Store revision using only pinned Git objects and durable records. */
export function verifyTree(scope: Scope, revision: string, mode: "candidate" | "delivered", component?: string): Proof {
  if (!scope.store) throw new Error("Verification requires a selected Store checkout");
  if (!fullCommit(revision) && !revision.startsWith("refs/heads/")) throw new Error("Verification revision must be a full Git ID or local branch ref");
  const commit = offlineGit(scope.store, "rev-parse", "--verify", `${revision}^{commit}`);
  if (!fullCommit(commit)) throw new Error("Verification revision did not resolve to a commit");
  return verifiedProof(scope, commit, mode, component);
}

export interface VerifiedTaskSummary {
  changeId: string;
  path: string;
  total: number;
  complete: number;
  incomplete: number;
  tasks: Array<{ index: number; complete: boolean }>;
}

export interface VerifiedComponentInventory {
  id: string;
  sourceRepository: string;
  sourceBranch: string;
  sourceRevision: string;
  capabilities: string[];
  changes: Array<{ id: string; state: "active" | "archived" }>;
  files: Array<{ path: string; digest: string }>;
  taskSummaries: VerifiedTaskSummary[];
  referenceFindings: Finding[];
}

export interface VerifiedInventory {
  version: 1;
  migrationId: string;
  storeRevision: string;
  components: VerifiedComponentInventory[];
}

function parseTasks(component: string, blob: Blob): VerifiedTaskSummary | undefined {
  const match = /^components\/[^/]+\/openspec\/changes\/(?:archive\/)?([^/]+)\/tasks\.md$/.exec(blob.path);
  if (!match) return undefined;
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(blob.bytes); }
  catch { return { changeId: match[1], path: blob.path.slice(`components/${component}/openspec/`.length), total: 0, complete: 0, incomplete: 0, tasks: [] }; }
  const states: boolean[] = [];
  for (const line of text.split(/\r?\n/)) {
    const item = /^\s*(?:[-*]|\d+\.)\s+\[([ xX])\]\s+.*\S\s*$/.exec(line);
    if (item) states.push(item[1].toLowerCase() === "x");
  }
  return {
    changeId: match[1], path: blob.path.slice(`components/${component}/openspec/`.length), total: states.length,
    complete: states.filter(Boolean).length,
    incomplete: states.filter(complete => !complete).length,
    tasks: states.map((complete, index) => ({ index: index + 1, complete })),
  };
}

/** Return the closed, read-only option C projection from verified portable Store records. */
export function verifiedInventory(proof: Proof, store: Checkout): VerifiedInventory {
  if (!proof || !store || !fullCommit(proof.revision) || !proof.receipt || !Array.isArray(proof.verifiedComponentIds) ||
      !Array.isArray(proof.findings) || proof.findings.some(item => item.severity === "blocker"))
    throw new Error("Option C requires a complete verified migration proof");
  if (!firstParentHistory(store, store.head).includes(proof.revision))
    throw new Error("Option C requires a delivered revision on the selected Store branch first-parent history");
  if (findIntroduction(store, proof.revision, proof.receipt.migrationId).commit !== proof.revision)
    throw new Error("Option C requires the pinned receipt introduction revision");
  const recorded = receiptAt(store, proof.revision, proof.receipt.migrationId);
  if (store.repository && store.repository !== recorded.storeRepository)
    throw new Error("Option C Store repository identity does not match the portable receipt");
  if (store.branch && store.branch !== recorded.storeBranch)
    throw new Error("Option C Store branch does not match the portable receipt");
  if (!sameRecord(recorded, proof.receipt)) throw new Error("Verified receipt changed after proof creation");
  if (recorded.findings.some(item => item.severity === "blocker")) throw new Error("Option C refuses a blocked import receipt");
  const ids = Object.keys(recorded.components).sort(bytewise);
  if (JSON.stringify(ids) !== JSON.stringify([...proof.verifiedComponentIds].sort(bytewise)))
    throw new Error("Option C refuses incomplete component verification");
  const components: VerifiedComponentInventory[] = [];
  for (const id of ids) {
    const inventoryBlob = readBlob(store, proof.revision, inventoryPath(recorded.migrationId, id));
    if (!inventoryBlob) throw new Error(`Verified inventory for ${id} is missing`);
    if (inventoryBlob.mode !== "100644") throw new Error(`Verified inventory for ${id} has an unsupported Git mode`);
    const inventory = parseRecord<Inventory>(inventoryBlob.bytes, `Inventory ${id}`);
    if (migrationDigest("inventory", inventory) !== recorded.inventoryDigests[id] || !encodeInventory(inventory).equals(inventoryBlob.bytes))
      throw new Error(`Verified inventory for ${id} no longer matches the receipt`);
    const root = `components/${id}/openspec`;
    const blobs = readTree(store, proof.revision, root);
    if (!blobs.length) throw new Error(`Verified project for ${id} is missing at the pinned Store revision`);
    const expectedFiles = new Map(inventory.entries.filter(item => item.targetPath && item.targetMode && item.targetDigest)
      .map(item => [item.targetPath!, { mode: item.targetMode!, digest: item.targetDigest! }]));
    if (blobs.length !== expectedFiles.size || blobs.some(blob => {
      const expected = expectedFiles.get(blob.path);
      return !expected || expected.mode !== blob.mode || expected.digest !== blob.digest;
    })) throw new Error(`Verified project for ${id} no longer matches its component inventory`);
    const files = blobs.map(blob => ({ path: blob.path.slice(`${root}/`.length), digest: blob.digest }));
    const capabilities = new Set<string>(), changes = new Set<string>();
    const taskSummaries: VerifiedTaskSummary[] = [];
    for (const blob of blobs) {
      const relative = blob.path.slice(`${root}/`.length);
      const spec = /^specs\/([^/]+)(?:\/|$)/.exec(relative);
      if (spec) capabilities.add(relative === `specs/${spec[1]}` && spec[1].endsWith(".md") ? spec[1].slice(0, -3) : spec[1]);
      const active = /^changes\/([^/]+)(?:\/|$)/.exec(relative);
      if (active && active[1] !== "archive") changes.add(JSON.stringify({ id: active[1], state: "active" }));
      const archived = /^changes\/archive\/([^/]+)(?:\/|$)/.exec(relative);
      if (archived) changes.add(JSON.stringify({ id: archived[1], state: "archived" }));
      const summary = parseTasks(id, blob);
      if (summary) taskSummaries.push(summary);
    }
    const selected = recorded.components[id];
    components.push({
      id,
      sourceRepository: selected.repository,
      sourceBranch: selected.branch,
      sourceRevision: inventory.sourceCommit,
      capabilities: [...capabilities].sort(bytewise),
      changes: [...changes].map(value => JSON.parse(value) as { id: string; state: "active" | "archived" })
        .sort((a, b) => bytewise(a.id, b.id) || bytewise(a.state, b.state)),
      files,
      taskSummaries: taskSummaries.sort((a, b) => bytewise(a.changeId, b.changeId)),
      referenceFindings: recorded.findings.filter(item => item.component === id && !!item.sourceRepository && !!item.originRevision),
    });
  }
  return { version: 1, migrationId: recorded.migrationId, storeRevision: proof.revision, components };
}
