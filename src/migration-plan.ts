import { migrationOwner, verifyWithdrawal } from "./migration-ownership.js";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { stableDigest } from "./coordination-state.js";
import { encodeInventory, encodeReceipt, migrationDigest, migrationToken } from "./migration-evidence.js";
import { inventorySelection } from "./migration-inventory.js";
import { projectComponent, sharedSettings } from "./migration-project.js";
import { reviewEdits, scanReferences } from "./migration-references.js";
import { machineMapSource } from "./repository-map.js";
import { resolveScope } from "./migration-selection.js";
import { readTree, observeCheckout } from "./migration-git.js";
import { observeMigration } from "./migration-guards.js";
import type { Blob, Candidate, Edit, Finding, Inventory, Observation, PlanInput, Preview, Receipt, Result } from "./migration-types.js";

const bytewise = (a: string, b: string) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const blockers = (items: Finding[]) => items.some(item => item.severity === "blocker");

function ordered(findings: Finding[]): Finding[] {
  const unique = new Map<string, Finding>();
  for (const item of findings) unique.set(JSON.stringify([item.code, item.component ?? "", item.path ?? "", item.scope]), item);
  return [...unique.values()].sort((a, b) => bytewise(a.component ?? "", b.component ?? "") ||
    bytewise(a.path ?? "", b.path ?? "") || bytewise(a.code, b.code));
}

function redact(value: string): string {
  let safe = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu, "�");
  safe = safe.replace(/(\bauthorization\b\s*[:=]\s*)(?:bearer|basic)\s+[^\s,;#}]+/giu, "$1[REDACTED]");
  safe = safe.replace(/(\b[\w.-]*(?:password|passwd|passphrase|token|secret|api[_-]?key|access[_-]?key|authorization)[\w.-]*\b\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;#}]+)/giu, "$1[REDACTED]");
  safe = safe.replace(/(\b[a-z][a-z\d+.-]*:\/\/)[^/@\s]+@/giu, "$1[REDACTED]@");
  safe = safe.replace(/\b(?:gh[pousr]_[A-Za-z\d_]{8,}|sk-[A-Za-z\d_-]{12,}|xox[baprs]-[A-Za-z\d-]{8,}|AKIA[A-Z\d]{16})\b/gu, "[REDACTED]");
  safe = safe.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gu, "[REDACTED PRIVATE KEY]");
  safe = safe.replace(/\b[A-Za-z]:[\\/][^\s"'<>),;]+/gu, "[REDACTED_LOCAL_PATH]");
  safe = safe.replace(/(?<![:\w])\/(?!\/)[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)+/gu, "[REDACTED_LOCAL_PATH]");
  safe = safe.replace(/\\\\[^\\\s]+\\[^\s"'<>),;]+/gu, "[REDACTED_LOCAL_PATH]");
  return safe.slice(0, 4096);
}

function publicFinding(item: Finding): Finding {
  return {
    code: redact(item.code),
    severity: item.severity,
    phase: redact(item.phase),
    scope: redact(item.scope),
    ...(item.component ? { component: redact(item.component) } : {}),
    ...(item.path ? { path: redact(item.path).replaceAll("\\", "/") } : {}),
    ...(item.destination ? { destination: redact(item.destination) } : {}),
    ...(item.sourceRepository ? { sourceRepository: redact(item.sourceRepository) } : {}),
    ...(item.originRevision ? { originRevision: item.originRevision } : {}),
    ...(item.handling ? { handling: redact(item.handling) } : {}),
    remediation: redact(item.remediation),
  };
}

function publicInventory(inventory: Inventory): Inventory {
  return {
    ...inventory,
    componentId: redact(inventory.componentId),
    sourceRepository: redact(inventory.sourceRepository),
    sourceBranch: redact(inventory.sourceBranch),
    destinationRoot: redact(inventory.destinationRoot),
    entries: inventory.entries.map(item => ({
      ...item,
      sourcePath: item.sourcePath ? redact(item.sourcePath).replaceAll("\\", "/") : null,
      targetPath: item.targetPath ? redact(item.targetPath).replaceAll("\\", "/") : null,
      reason: redact(item.reason),
    })),
  };
}

function publicReceipt(receipt: Receipt): Receipt {
  return {
    ...receipt,
    migrationId: redact(receipt.migrationId),
    storeId: redact(receipt.storeId),
    storeRepository: redact(receipt.storeRepository),
    storeBranch: redact(receipt.storeBranch),
    components: Object.fromEntries(Object.entries(receipt.components).map(([id, selected]) => [redact(id), {
      repository: redact(selected.repository), branch: redact(selected.branch),
    }])),
    sharedOutputs: receipt.sharedOutputs.map(item => ({ ...item, reason: redact(item.reason) })),
    findings: receipt.findings.map(publicFinding),
  };
}

interface FileIdentity {
  device: number;
  inode: number;
  size: number;
  modified: number;
  changed: number;
}

function fileIdentity(path: string, max: number): { bytes: Buffer; identity: FileIdentity } {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1 || stat.size > max)
    throw new Error("Migration input must remain a regular local file within its size limit");
  return {
    bytes: readFileSync(path),
    identity: { device: stat.dev, inode: stat.ino, size: stat.size, modified: stat.mtimeMs, changed: stat.ctimeMs },
  };
}

function inventoryBlob(path: string, bytes: Buffer): Blob {
  return { path, mode: "100644", bytes, digest: sha(bytes) };
}

function summarize(edits: Edit[]): Pick<Preview, "files" | "diffs"> {
  const reviewed = reviewEdits(edits);
  return {
    files: reviewed.map(item => ({
      path: item.path,
      beforeMode: item.before?.mode ?? null,
      afterMode: item.after?.mode ?? null,
      beforeBytes: item.before?.size ?? null,
      afterBytes: item.after?.size ?? null,
      beforeDigest: item.before?.digest ?? null,
      afterDigest: item.after?.digest ?? null,
      reason: item.reason,
    })),
    diffs: reviewed.map(item => ({ path: item.path, text: item.diff, truncated: item.truncated })),
  };
}

function snapshotEdit(edit: Edit): unknown {
  return {
    path: edit.path,
    before: edit.before ? { path: edit.before.path, mode: edit.before.mode, bytes: edit.before.bytes.toString("base64"), digest: edit.before.digest } : null,
    after: edit.after ? { path: edit.after.path, mode: edit.after.mode, bytes: edit.after.bytes.toString("base64"), digest: edit.after.digest } : null,
    reason: edit.reason,
  };
}

function groupRecordFinding(scope: string, code: string, remediation: string): Finding {
  return { code, severity: "blocker", phase: "import", scope, remediation };
}

/** Read and project a complete selected group without writing to a checkout or repository. */
export function prepareImport(input: PlanInput): Preview {
  const selectedPath = resolve(input.file);
  const beforeSelection = fileIdentity(selectedPath, 1024 * 1024);
  const beforeMap = machineMapSource(input.map);
  const scope = resolveScope(input);
  const afterSelection = fileIdentity(selectedPath, 1024 * 1024);
  const afterMap = machineMapSource(input.map);
  if (stableDigest({ value: beforeSelection.identity }) !== stableDigest({ value: afterSelection.identity }) ||
      !beforeSelection.bytes.equals(afterSelection.bytes) ||
      stableDigest({ value: beforeMap.identity }) !== stableDigest({ value: afterMap.identity }) ||
      !beforeMap.bytes?.equals(afterMap.bytes ?? Buffer.alloc(0)))
    throw new Error("Migration selection or machine map changed while the preview was being prepared; rerun the plan");

  const selectionInventory = inventorySelection(scope);
  const projections = new Map<string, ReturnType<typeof projectComponent>>();
  const findings = [...selectionInventory.findings, ...observeMigration(scope)];
  for (const id of Object.keys(scope.selection.components).sort(bytewise)) {
    const source = selectionInventory.sources[id];
    if (!source) continue;
    try {
      const projection = projectComponent(scope, id, source);
      if (scope.store) {
        const owner = migrationOwner(scope.store, id, source.checkout.repository, source.checkout);
        if (owner.kind === "blocked") findings.push(...owner.findings);
        else if (owner.kind === "active") findings.push(groupRecordFinding("store", "component_already_owned", "Withdraw the existing ownership interval before importing this component."));
        else if (owner.kind === "withdrawn") {
          findings.push(...verifyWithdrawal(owner.withdrawal, source.checkout, owner.inventory));
          if (owner.withdrawal.migrationId === scope.selection.id) findings.push(groupRecordFinding("store", "migration_id_reused", "Reimport requires a fresh migration ID."));
          projection.inventory.priorWithdrawalDigest = owner.digest;
        }
      }
      projections.set(id, projection);
      findings.push(...projection.findings);
    } catch {
      findings.push({ code: "projection_unavailable", severity: "blocker", phase: "inventory", scope: "component", component: id,
        remediation: "Restore complete local Store and source observations for this component, then rerun the plan." });
    }
  }
  findings.push(...scanReferences(scope, selectionInventory.sources));

  const baseEdits = [...projections.values()].flatMap(item => item.edits);
  if (scope.store) {
    try { baseEdits.push(...sharedSettings(scope)); }
    catch {
      findings.push(groupRecordFinding("store", "shared_runner_invalid", "Repair the shared Store runner settings before migration."));
    }
  }

  const inventories = Object.fromEntries([...projections.entries()].sort(([a], [b]) => bytewise(a, b)).map(([id, projection]) => [id, projection.inventory]));
  const inventoryDigests = Object.fromEntries(Object.entries(inventories).map(([id, inventory]) => [id, migrationDigest("inventory", inventory)]));
  const unscannedScopes = selectionInventory.unscannedScopes;
  const allSelected = Object.keys(scope.selection.components).sort(bytewise);
  const complete = !!scope.store && allSelected.every(id => Object.hasOwn(inventories, id));
  const totals = Object.values(inventories).reduce((sum, inventory) => ({
    specs: sum.specs + inventory.counts.specs,
    active: sum.active + inventory.counts.active,
    archived: sum.archived + inventory.counts.archived,
    trackedFiles: sum.trackedFiles + inventory.counts.trackedFiles,
  }), { specs: 0, active: 0, archived: 0, trackedFiles: 0 });

  let receipt: Receipt | undefined;
  let receiptDigest: string | undefined;
  const evidenceEdits: Edit[] = [];
  if (complete && scope.store) {
    const recordRoot = `runner/migrations/${scope.selection.id}`;
    const existing = readTree(scope.store, scope.store.head, recordRoot);
    if (existing.length) findings.push(groupRecordFinding("store", "migration_id_in_use", "Choose a new migration ID or reconcile the existing portable migration records before planning."));
    findings.push(...observeCheckout(scope.store, [recordRoot]).map(item => ({ ...item, scope: "store" })));

    const recordEdits: Edit[] = [];
    for (const [id, inventory] of Object.entries(inventories)) {
      const path = `${recordRoot}/files/${id}.json`;
      const bytes = encodeInventory(inventory);
      recordEdits.push({ path, before: null, after: inventoryBlob(path, bytes), reason: `Write the canonical ${id} component inventory.` });
    }
    const sharedOutputs = baseEdits.filter(item => !item.path.startsWith("components/")).map(edit => ({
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
    }));
    sharedOutputs.sort((a, b) => bytewise(a.targetPath ?? "", b.targetPath ?? ""));
    const currentFindings = ordered(findings).map(publicFinding);
    const planValue = {
      selection: scope.selection,
      previousStoreTip: scope.store.head,
      inventoryDigests,
      sharedOutputs,
      findings: currentFindings,
    };
    const planDigest = migrationDigest("plan", planValue);
    receipt = {
      schemaVersion: 1,
      projectionVersion: 1,
      migrationId: scope.selection.id,
      storeId: scope.selection.store.id,
      storeRepository: scope.selection.store.repository,
      storeBranch: scope.selection.store.branch,
      previousStoreTip: scope.store.head,
      components: scope.selection.components,
      sharedOutputs,
      inventoryDigests,
      findings: currentFindings,
      planDigest,
    };
    const receiptBytes = encodeReceipt(receipt);
    receiptDigest = migrationDigest("receipt", receipt);
    for (const edit of recordEdits) evidenceEdits.push(edit);
    const receiptPath = `${recordRoot}/import.json`;
    evidenceEdits.push({ path: receiptPath, before: null, after: inventoryBlob(receiptPath, receiptBytes), reason: "Write the canonical portable group import receipt." });
  }

  const allFindings = ordered(findings);
  const edits = [...baseEdits, ...evidenceEdits].sort((a, b) => bytewise(a.path, b.path));
  const selectionBlocked = blockers(allFindings);
  const observations: Observation[] = allSelected.map(componentId => {
    const selected = scope.selection.components[componentId];
    const local = allFindings.filter(item => item.component === componentId || item.scope === "group" || !item.component && item.severity === "blocker");
    const source = scope.components[componentId];
    const blocked = blockers(local);
    return {
      componentId,
      repository: selected.repository,
      branch: selected.branch,
      state: selectionBlocked || blocked ? "blocked" : "planned",
      observedRevisions: {
        ...(source ? { source: source.head } : {}),
        ...(scope.store ? { store: scope.store.head } : {}),
      },
      findings: local,
      nextActions: selectionBlocked || blocked
        ? ["Resolve every blocker across the selected group, then rerun the plan."]
        : ["Review the complete group preview before confirmation."],
    };
  });

  const storeRef = scope.store ? `refs/heads/migration/${scope.selection.id}/import` : undefined;
  const groupBlocked = selectionBlocked;
  let candidate: Candidate | undefined;
  let token: string | undefined;
  if (scope.store && storeRef && complete) {
    const operationParents = {
      store: scope.store.head,
      components: Object.fromEntries(allSelected.map(id => [id, scope.components[id]?.head ?? null])),
    };
    const operationId = migrationDigest("operation", {
      action: "import",
      selection: scope.selection,
      component: null,
      parents: operationParents,
      projectedEdits: edits.map(snapshotEdit),
      predecessor: null,
    });
    candidate = {
      action: "import",
      id: scope.selection.id,
      operationId,
      predecessor: null,
      target: scope.store,
      parent: scope.store.head,
      expectedAbsentRef: storeRef,
      edits,
      findings: allFindings,
      receiptDigest: receiptDigest ?? "",
    };
    if (!groupBlocked && receiptDigest) {
      token = migrationToken({
        action: "import",
        selection: scope.selection,
        operationId,
        expectedAbsentRef: storeRef,
        mapBytesDigest: sha(afterMap.bytes ?? Buffer.alloc(0)),
        mapIdentity: afterMap.identity,
        selectionBytesDigest: sha(afterSelection.bytes),
        selectionFilePath: selectedPath,
        selectionFileIdentity: afterSelection.identity,
        checkouts: {
          store: { repository: scope.store.repository, common: scope.store.common, root: scope.store.root, branch: scope.store.branch, head: scope.store.head },
          components: Object.fromEntries(allSelected.map(id => {
            const checkout = scope.components[id];
            return [id, checkout ? { repository: checkout.repository, common: checkout.common, root: checkout.root, branch: checkout.branch, head: checkout.head } : null];
          })),
        },
        edits: edits.map(snapshotEdit),
        findings: allFindings,
        inventories,
        receiptDigest,
        unscannedScopes,
      });
      scope.previewToken = token;
      candidate.guardScope = scope;
    }
  }

  const reviewed = summarize(edits);
  const observedHeads: Record<string, string> = {};
  if (scope.store) observedHeads[`store:${scope.selection.store.repository}`] = scope.store.head;
  for (const id of allSelected) {
    const checkout = scope.components[id];
    if (checkout) observedHeads[`component:${id}:${checkout.repository}`] = checkout.head;
  }
  const selectedScope = [
    ...(scope.store ? [`store:${scope.selection.store.repository}`] : []),
    ...allSelected.map(id => `component:${id}:${scope.selection.components[id].repository}`),
  ];
  return {
    ...reviewed,
    observations,
    migrationId: scope.selection.id,
    findings: allFindings,
    scope: selectedScope,
    observedHeads,
    ...(receiptDigest ? { receiptDigest } : {}),
    evidence: {
      complete,
      inventories,
      inventoryDigests,
      totals,
      ...(receipt ? { receipt } : {}),
      unscannedScopes,
    },
    ...(token ? { token } : {}),
    ...(candidate ? { candidate } : {}),
  };
}

/** Convert an internal candidate preview to the closed public command envelope. */
export function publicResult(preview: Preview): Result {
  const id = preview.migrationId ?? preview.candidate?.id ?? "unknown";
  const findings = ordered((preview.findings ?? preview.candidate?.findings ?? []).map(publicFinding));
  const observations = preview.observations.map(item => ({
    componentId: redact(item.componentId),
    repository: redact(item.repository),
    branch: redact(item.branch),
    state: item.state,
    observedRevisions: { ...item.observedRevisions },
    findings: item.findings.map(publicFinding),
    nextActions: item.nextActions.map(redact),
  }));
  const components = Object.fromEntries(observations.map(item => [item.componentId, item]));
  const publicPreview: Preview = {
    files: preview.files.map(item => ({ ...item })),
    diffs: preview.diffs.map(item => ({ ...item })),
    observations,
    migrationId: id,
    findings,
    scope: (preview.scope ?? observations.map(item => `component:${item.componentId}:${item.repository}`)).map(redact),
    observedHeads: { ...(preview.observedHeads ?? {}) },
    ...(preview.receiptDigest ? { receiptDigest: preview.receiptDigest } : {}),
    ...(preview.evidence ? { evidence: {
      complete: preview.evidence.complete,
      inventories: Object.fromEntries(Object.entries(preview.evidence.inventories).map(([component, inventory]) => [redact(component), publicInventory(inventory)])),
      inventoryDigests: { ...preview.evidence.inventoryDigests },
      totals: { ...preview.evidence.totals },
      ...(preview.evidence.receipt ? { receipt: publicReceipt(preview.evidence.receipt) } : {}),
      unscannedScopes: preview.evidence.unscannedScopes.map(item => ({ ...item, component: redact(item.component) })),
    } } : {}),
    ...(preview.token ? { token: preview.token } : {}),
  };
  const state = blockers(findings) || preview.evidence?.complete === false ? "blocked" : "planned";
  return {
    version: 1,
    action: "plan",
    migrationId: redact(id),
    state,
    components,
    findings,
    nextActions: [...new Set(observations.flatMap(item => item.nextActions))],
    observedHeads: publicPreview.observedHeads ?? {},
    effects: [],
    scope: publicPreview.scope ?? [],
    verifiedComponentIds: [],
    ...(preview.candidate ? { operationId: preview.candidate.operationId } : {}),
    preview: publicPreview,
    ...(preview.token ? { token: preview.token } : {}),
    ...(preview.receiptDigest ? { receiptDigest: preview.receiptDigest } : {}),
  };
}
