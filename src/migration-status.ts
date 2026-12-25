import { stableDigest } from "./coordination-state.js";
import { checkDeliveryReady, observeDelivery } from "./migration-delivery.js";
import { migrationOwner, verifyWithdrawal } from "./migration-ownership.js";
import { encodeReceipt } from "./migration-evidence.js";
import { readTree } from "./migration-git.js";
import { migrationJournals } from "./migration-journal.js";
import { resolveSelectionScope } from "./migration-selection.js";
import { verifyImport, verifyMigrationHistory } from "./migration-verify.js";
import { git, repository } from "./system.js";
import type { Lookup, Observation, Receipt, Result, Selection } from "./migration-types.js";

export function summarizeStates(states: Observation[]): string {
  if (!states.length) return "unobserved";
  const values = states.map(item => item.state);
  if (values.every(state => state === "transitioned")) return "transitioned";
  if (values.every(state => state === "withdrawn")) return "withdrawn";
  const final = values.filter(state => state === "transitioned" || state === "withdrawn").length;
  if (final === values.length) return "closed_with_withdrawals";
  if (final) return "partially_delivered";
  return ["uncertain", "blocked", "unobserved", "cleanup_prepared", "store_verified", "import_prepared"].find(state => values.includes(state)) ?? "unobserved";
}

export function summarizeMigration(input: Lookup): Result {
  let proof;
  let delivered = true;
  try { proof = verifyImport(input); } catch { delivered = false; }
  let deliveredProof = delivered;
  if (!proof) try { proof = verifyImport({ ...input, component: undefined, candidate: true }); } catch { /* Journal may precede publication. */ }
  const local = repository(input.store);
  const journals = migrationJournals({ ...local, repository: "", branch: "", head: "" }, input.id);
  let receipt = proof?.receipt;
  if (!receipt) {
    const refs = git(local.root, "--no-replace-objects", "for-each-ref", "--format=%(objectname)", "refs/heads").trim().split(/\s+/).filter(Boolean);
    for (const revision of refs) {
      const blob = readTree({ ...local, repository: "", branch: "", head: revision }, revision, `runner/migrations/${input.id}/import.json`)[0];
      if (!blob) continue;
      const value = JSON.parse(blob.bytes.toString("utf8")) as Receipt;
      if (value.migrationId !== input.id) throw new Error("Migration receipt identity differs.");
      if (receipt && stableDigest({ value: receipt }) !== stableDigest({ value })) throw new Error("Migration receipts disagree.");
      receipt = value;
    }
  }
  const selection: Selection | undefined = receipt ? { version: 1, id: input.id,
    store: { id: receipt.storeId, repository: receipt.storeRepository, branch: receipt.storeBranch }, components: receipt.components } : journals[0]?.selection;
  if (!selection) throw new Error("Migration evidence is unavailable or ambiguous.");
  if (journals.some(journal => stableDigest({ value: journal.selection }) !== stableDigest({ value: selection }))) throw new Error("Migration identities disagree.");
  if (input.component && !Object.hasOwn(selection.components, input.component)) throw new Error("Unknown migration component.");
  const ids = input.component ? [input.component] : Object.keys(selection.components).sort();
  const scope = resolveSelectionScope(input, selection, ids);
  if (!delivered && scope.store) {
    for (const component of Object.keys(scope.components)) {
      try { const scopedProof = verifyImport({ ...input, component }); proof = scopedProof; delivered = true; deliveredProof = true; break; } catch { /* Keep missing or corrupt evidence explicit. */ }
    }
  }
  if (!delivered && scope.store && receipt) {
    const canonical = readTree(scope.store, scope.store.head, `runner/migrations/${input.id}/import.json`)[0];
    if (canonical?.bytes.equals(encodeReceipt(receipt))) delivered = true;
  }
  const canonicalPresent = scope.store && readTree(scope.store, scope.store.head, `runner/migrations/${input.id}/import.json`).length > 0;
  const sharedFindings = canonicalPresent ? verifyMigrationHistory(scope.store!, input.id) : [];
  if (canonicalPresent && !deliveredProof && Object.keys(scope.components).length) sharedFindings.push({
    code: "store_delivery_unverified", severity: "blocker", phase: "verification", scope: "group",
    remediation: "Canonical Store evidence could not be independently reproduced from the available source checkouts.",
  });
  const proofFindings = proof?.findings ?? [];
  const sharedInvalid = sharedFindings.some(item => item.severity === "blocker") || proofFindings.some(item => item.severity === "blocker" && item.scope === "group");
  const components: Record<string, Observation> = {};
  for (const id of ids) {
    const selected = selection.components[id], source = scope.components[id];
    let observation: Observation = { componentId: id, repository: selected.repository, branch: selected.branch,
      state: "unobserved", observedRevisions: {}, findings: [], nextActions: ["Supply the missing local checkout or evidence."] };
    if (source && scope.store) {
      if (delivered) {
        const owner = migrationOwner(scope.store, id, source.repository, source);
        if (owner.kind === "withdrawn") {
          const findings = verifyWithdrawal(owner.withdrawal, source, owner.inventory);
          observation = { ...observation, state: findings.length ? "blocked" : "withdrawn", findings,
            observedRevisions: { source: source.head, store: scope.store.head }, nextActions: [] };
        } else {
          observation = observeDelivery(scope.store, source, input.id, id);
          if (observation.state === "pending") {
            const inventoryBlob = readTree(scope.store, scope.store.head, `runner/migrations/${input.id}/files/${id}.json`)[0];
            if (!inventoryBlob) throw new Error("Migration inventory is missing.");
            const inventory = JSON.parse(inventoryBlob.bytes.toString("utf8")) as { sourceCommit: string };
            const signature = (revision: string) => JSON.stringify(readTree(source, revision, "openspec").map(blob => [blob.path, blob.mode, blob.digest]));
            if (signature(inventory.sourceCommit) !== signature(source.head)) {
              observation.state = "blocked";
              observation.findings.push({ code: "source_planning_changed", severity: "blocker", phase: "delivery", scope: "component", component: id,
                remediation: "Restore the approved source planning tree before preparing cleanup." });
              observation.nextActions = ["Reconcile the source planning freeze."];
            }
            const pending = journals.filter(journal => journal.component === id && journal.stage !== "abandoned");
            if (observation.state === "pending") observation.state = pending.some(journal => journal.stage !== "completed") ? "uncertain" : pending.length ? "cleanup_prepared" : "store_verified";
          }
        }
      } else observation = { ...observation, state: proof ? "import_prepared" : "uncertain",
        observedRevisions: { source: source.head, store: scope.store.head }, nextActions: ["Verify and deliver the Store candidate, or inspect recovery."] };
    }
    if (sharedInvalid) observation = { ...observation, state: "blocked", nextActions: ["Reconcile shared Store evidence before continuing."], findings: [...observation.findings, { code: "store_delivery_invalid", severity: "blocker", phase: "verification", scope: "group", remediation: "Reconcile canonical Store delivery evidence before continuing." }] };
    components[id] = observation;
  }
  const findings = [...scope.findings, ...sharedFindings, ...proofFindings, ...Object.values(components).flatMap(item => item.findings)];
  return { version: 1, action: "status", migrationId: input.id,
    state: input.component ? "unassessed" : findings.some(item => item.severity === "blocker" && (item.scope === "group" || item.scope === "store")) ? "blocked" : summarizeStates(Object.values(components)),
    components, findings, nextActions: [...new Set(Object.values(components).flatMap(item => item.nextActions))],
    observedHeads: scope.store ? { store: scope.store.head } : {}, effects: [], scope: ids,
    verifiedComponentIds: ids.filter(id => components[id].state === "transitioned") };
}

export function deliveryResult(input: Lookup): Result {
  const result = summarizeMigration(input);
  return { ...result, action: "verify", state: !result.findings.some(item => item.severity === "blocker") && result.verifiedComponentIds.length === result.scope.length ? "transitioned" : "blocked" };
}

export function deliveryReadyResult(input: Lookup & { component: string; ref: string }): Result {
  const proof = verifyImport(input);
  if (proof.findings.some(item => item.severity === "blocker")) throw new Error("Store delivery is not verified.");
  const receipt = proof.receipt;
  const scope = resolveSelectionScope(input, { version: 1, id: input.id, store: { id: receipt.storeId,
    repository: receipt.storeRepository, branch: receipt.storeBranch }, components: receipt.components }, [input.component]);
  if (!scope.store || !scope.components[input.component] || scope.findings.some(item => item.severity === "blocker")) throw new Error("Delivery check requires the selected checkouts.");
  const checked = checkDeliveryReady(scope.store, scope.components[input.component], input.id, input.component, input.ref);
  return { version: 1, action: "verify", migrationId: input.id, state: "delivery_ready", operationId: checked.operationId,
    components: { [input.component]: checked.observation }, findings: checked.observation.findings,
    nextActions: checked.observation.nextActions, observedHeads: { source: checked.sourceRevision, store: checked.storeRevision, cleanup: checked.cleanupRevision },
    effects: [], scope: [input.component], verifiedComponentIds: [] };
}
