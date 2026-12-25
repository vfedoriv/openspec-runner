import { migrationOwner } from "./migration-ownership.js";
import { createHash } from "node:crypto";
import { stableDigest } from "./coordination-state.js";
import { migrationDigest } from "./migration-evidence.js";
import { migrationRef, observeCheckout, readTree } from "./migration-git.js";
import { observeMigration } from "./migration-guards.js";
import { migrationJournals } from "./migration-journal.js";
import { publicResult } from "./migration-plan.js";
import { publishCandidate } from "./migration-publish.js";
import { reviewEdits } from "./migration-references.js";
import { resolveSelectionScope } from "./migration-selection.js";
import { verifyImport } from "./migration-verify.js";
import { assertStoreCodeTree } from "./store-submission.js";
import { gitRaw } from "./system.js";
import type { Blob, Candidate, Edit, Finding, Inventory, Lookup, Preview, Proof, Result, Selection } from "./migration-types.js";

export type CleanupInput = Lookup & { component: string; supersede?: string };
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const digest = (value: unknown) => stableDigest({ value: JSON.parse(JSON.stringify(value)) });
const start = "<!-- openspec-runner:migration -->";
const end = "<!-- /openspec-runner:migration -->";
const order = (a: { path: string }, b: { path: string }) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path));

/** Reproduce one component from portable evidence; no peer checkout is required. */
export function prepareCleanup(input: CleanupInput): Preview {
  const findings: Finding[] = [];
  const blocked = (message: string): Preview => ({ migrationId: input.id, files: [], diffs: [], observations: [],
    scope: [input.component], findings: [...findings, { code: "cleanup_blocked", severity: "blocker", phase: "cleanup",
      scope: "component", component: input.component, remediation: message }] });
  try {
    const proof = verifyImport(input);
    findings.push(...proof.findings);
    if (!proof.verifiedComponentIds.includes(input.component) || findings.some(item => item.severity === "blocker"))
      return blocked("Require independently verified Store delivery before source cleanup.");
    const receipt = proof.receipt;
    const selection: Selection = { version: 1, id: input.id,
      store: { id: receipt.storeId, repository: receipt.storeRepository, branch: receipt.storeBranch }, components: receipt.components };
    const scope = resolveSelectionScope(input, selection, [input.component]);
    scope.input = { store: input.store, map: input.map, file: "" };
    scope.refreshScope = () => {
      const fresh = resolveSelectionScope(input, selection, [input.component]);
      fresh.input = scope.input;
      return fresh;
    };
    findings.push(...scope.findings, ...observeMigration(scope));
    const target = scope.components[input.component];
    if (!scope.store || !target) return blocked("Map the selected source and Store checkouts.");
    const ownership = migrationOwner(scope.store, input.component, target.repository);
    if (ownership.kind !== "active" || ownership.receipt.migrationId !== input.id) return blocked("This migration no longer owns the selected component.");
    const inventoryBlob = readTree(scope.store, proof.revision, `runner/migrations/${input.id}/files/${input.component}.json`)[0];
    if (!inventoryBlob) return blocked("The selected inventory is missing.");
    const inventory = JSON.parse(inventoryBlob.bytes.toString("utf8")) as Inventory;
    gitRaw(target.root, "merge-base", "--is-ancestor", inventory.sourceCommit, target.head);
    const original = readTree(target, inventory.sourceCommit, "openspec");
    const current = readTree(target, target.head, "openspec");
    if (!original.length || digest(original) !== digest(current)) return blocked("Restore exactly the approved source planning tree before cleanup.");
    const covered = new Set(inventory.entries.map(entry => entry.sourcePath).filter(Boolean));
    if (current.some(blob => !covered.has(blob.path))) return blocked("Inventory does not cover every source entry.");
    const all = readTree(target, target.head);
    if (all.some(blob => /^(?:\.openspec-runner)(?:\/|$)/i.test(blob.path))) return blocked("Resolve tracked runner runtime before cleanup; it is outside the inventoried removals.");
    const edits: Edit[] = current.map(before => ({ path: before.path, before, after: null, reason: "Remove the exact inventoried planning file after Store delivery." }));
    const docs = ["AGENTS.md", ...["README.md", "CLAUDE.md"].filter(path => all.some(blob => blob.path === path && /openspec/i.test(blob.bytes.toString("utf8"))))];
    for (const path of docs) {
      const before = all.find(blob => blob.path === path) ?? null;
      if (before && !["100644", "100755"].includes(before.mode)) return blocked(`Resolve redirected guidance ${path}.`);
      const text = before ? new TextDecoder("utf-8", { fatal: true }).decode(before.bytes) : "";
      const starts = text.split(start).length - 1, ends = text.split(end).length - 1;
      if (starts !== ends || starts > 1 || starts === 1 && text.indexOf(start) > text.indexOf(end)) return blocked(`Resolve malformed migration markers in ${path}.`);
      const nl = text.includes("\r\n") ? "\r\n" : "\n";
      const block = [start, `Migration: ${input.id}; component: ${input.component}.`,
        `Planning ownership: Store ${receipt.storeRepository}, branch ${receipt.storeBranch}, path components/${input.component}/openspec/.`,
        `Read and edit planning in the Store. Historical archives are in components/${input.component}/openspec/changes/archive/.`,
        `Receipt: runner/migrations/${input.id}/import.json. Review documentation and tests before delivering this transition.`, end].join(nl);
      const next = starts ? text.slice(0, text.indexOf(start)) + block + text.slice(text.indexOf(end) + end.length) : text + (text && !text.endsWith("\n") ? nl : "") + block + nl;
      const outside = starts ? text.slice(0, text.indexOf(start)) + text.slice(text.indexOf(end) + end.length) : text;
      outside.split(/\r?\n/).forEach((line, index) => { if (/openspec/i.test(line)) findings.push({ code: "stale_source_guidance", severity: "warning", phase: "cleanup", scope: "component", component: input.component, path,
        remediation: `Review existing OpenSpec prose at line ${index + 1}; confirmation acknowledges documentation review.` }); });
      const bytes = Buffer.from(next);
      const after: Blob = { path, mode: before?.mode ?? "100644", bytes, digest: sha(bytes) };
      edits.push({ path, before, after, reason: "Record reviewed Store planning ownership in managed guidance." });
    }
    edits.sort(order);
    findings.push(...observeCheckout(target, ["openspec", ...docs]));
    const previous = migrationJournals(scope.store, input.id).filter(journal => journal.action === "finalize" && journal.component === input.component);
    const predecessor = input.supersede ? previous.find(journal => journal.operationId === input.supersede) : undefined;
    if (input.supersede && !predecessor) return blocked("Superseded operation is missing or belongs to another component.");
    let predecessorObservation: unknown = null;
    if (predecessor) {
      const observed = migrationRef(target, predecessor.expectedAbsentRef);
      if (predecessor.stage !== "abandoned" && (predecessor.stage !== "completed" || observed !== predecessor.commit)) return blocked("Supersession requires matching undelivered or terminal abandoned predecessor evidence.");
      if (predecessor.commit) {
        let delivered = false;
        try { gitRaw(target.root, "merge-base", "--is-ancestor", predecessor.commit, target.head); delivered = true; } catch { /* Undelivered sibling. */ }
        if (delivered) return blocked("A delivered cleanup cannot be superseded.");
      }
      predecessorObservation = { operation: predecessor.operationId, stage: predecessor.stage, ref: observed, reviewClosureAcknowledged: true };
    }
    if (findings.some(item => item.severity === "blocker")) return blocked("Resolve cleanup observations before confirmation.");
    const receiptDigest = migrationDigest("receipt", receipt);
    const operationId = digest({ kind: "migration-cleanup-v1", id: input.id, component: input.component, parent: target.head,
      store: scope.store.head, receiptDigest, edits, predecessor: input.supersede ?? null });
    const ref = `refs/heads/migration/${input.id}/cleanup-${input.component}-${operationId}`;
    const own = previous.find(journal => journal.operationId === operationId);
    const predecessorChain = new Set<string>();
    let ancestor = predecessor;
    while (ancestor) {
      if (predecessorChain.has(ancestor.operationId)) return blocked("Supersession history contains a cycle.");
      predecessorChain.add(ancestor.operationId);
      ancestor = ancestor.predecessor ? previous.find(journal => journal.operationId === ancestor!.predecessor) : undefined;
    }
    if (previous.some(journal => journal.operationId !== operationId && !predecessorChain.has(journal.operationId)))
      return blocked("Review the earlier cleanup operation and explicitly supersede it after closing its review.");
    const occupied = migrationRef(target, ref);
    if (occupied && (!own || own.commit !== occupied)) return blocked("The cleanup review branch is occupied; use status or recovery.");
    const candidate: Candidate = { action: "finalize", id: input.id, component: input.component, operationId,
      predecessor: input.supersede ?? null, target, parent: target.head, expectedAbsentRef: ref, edits, findings, receiptDigest, guardScope: scope };
    const reviewed = reviewEdits(edits);
    const token = digest({ kind: "cleanup-consent-v1", operationId, map: scope.mapIdentity, findings, branch: target, predecessorObservation });
    return { migrationId: input.id, files: reviewed.map(item => ({ path: item.path, beforeMode: item.before?.mode ?? null,
      afterMode: item.after?.mode ?? null, beforeBytes: item.before?.size ?? null, afterBytes: item.after?.size ?? null,
      beforeDigest: item.before?.digest ?? null, afterDigest: item.after?.digest ?? null, reason: item.reason })),
      diffs: reviewed.map(item => ({ path: item.path, text: item.diff, truncated: item.truncated })),
      observations: [{ componentId: input.component, repository: target.repository, branch: target.branch,
        state: "cleanup_preview", observedRevisions: { source: target.head, store: scope.store.head }, findings,
        nextActions: [input.supersede ? `Confirmation acknowledges that review ${input.supersede} is closed; retain its ref.` : "Review documentation and tests, then confirm this component cleanup." ] }],
      scope: [input.component], findings, receiptDigest, candidate, token };
  } catch (error) { return blocked(error instanceof Error ? error.message : "Cleanup evidence could not be reproduced."); }
}

/** Validate the entire source candidate, including all paths outside the removal. */
export function verifyCleanupCandidate(candidate: Candidate, commit: string): Proof {
  const scope = candidate.guardScope!;
  const proof = verifyImport({ store: scope.input!.store, map: scope.input!.map, id: candidate.id, component: candidate.component });
  try {
    assertStoreCodeTree(candidate.target.root, commit);
    if (gitRaw(candidate.target.root, "show", "-s", "--format=%P", commit).trim() !== candidate.parent) throw new Error("Cleanup parent differs.");
    const expected = new Map(readTree(candidate.target, candidate.parent).map(blob => [blob.path, `${blob.mode}:${blob.digest}`]));
    for (const edit of candidate.edits) { if (edit.after) expected.set(edit.path, `${edit.after.mode}:${edit.after.digest}`); else expected.delete(edit.path); }
    const actual = readTree(candidate.target, commit);
    if (actual.length !== expected.size || actual.some(blob => expected.get(blob.path) !== `${blob.mode}:${blob.digest}`)) throw new Error("Cleanup has uncovered tree changes.");
  } catch (error) { proof.findings.push({ code: "cleanup_tree_invalid", severity: "blocker", phase: "cleanup", scope: "component", component: candidate.component,
    remediation: error instanceof Error ? error.message : "Cleanup tree is invalid." }); proof.verifiedComponentIds = []; }
  return proof;
}

export function finalizeComponent(input: CleanupInput & { confirm: string }): Result {
  const preview = prepareCleanup(input);
  if (!preview.token || !preview.candidate?.guardScope || preview.token !== input.confirm)
    return { ...publicResult(preview), action: "finalize", state: "blocked", token: undefined };
  return publishCandidate({ scope: preview.candidate.guardScope, confirm: input.confirm, preview: () => prepareCleanup(input), validate: verifyCleanupCandidate });
}
