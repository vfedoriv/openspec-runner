import { createHash } from "node:crypto";
import { stableDigest } from "./coordination-state.js";
import { migrationDigest } from "./migration-evidence.js";
import { readTree } from "./migration-git.js";
import { migrationOwner } from "./migration-ownership.js";
import { verifyTree } from "./migration-verify.js";
import { assertStoreCodeHistory, assertStoreCodeTree } from "./store-submission.js";
import { git } from "./system.js";
import type { Blob, Checkout, Edit, Inventory, Observation, Receipt, Scope } from "./migration-types.js";

const digest = (value: unknown) => stableDigest({ value: JSON.parse(JSON.stringify(value)) });

/** Reproduce the complete managed edits from the original reviewed parent. */
function cleanupEdits(source: Checkout, parent: string, receipt: Receipt, component: string): Edit[] {
  const all = readTree(source, parent);
  const edits: Edit[] = all.filter(blob => blob.path.startsWith("openspec/")).map(before => ({ path: before.path, before, after: null, reason: "Remove the exact inventoried planning file after Store delivery." }));
  const start = "<!-- openspec-runner:migration -->", end = "<!-- /openspec-runner:migration -->";
  const docs = ["AGENTS.md", ...["README.md", "CLAUDE.md"].filter(path => all.some(blob => blob.path === path && /openspec/i.test(blob.bytes.toString("utf8"))))];
  for (const path of docs) {
    const before = all.find(blob => blob.path === path) ?? null;
    if (before && !["100644", "100755"].includes(before.mode)) throw new Error("Redirected cleanup guidance.");
    const text = before ? new TextDecoder("utf-8", { fatal: true }).decode(before.bytes) : "";
    const starts = text.split(start).length - 1, ends = text.split(end).length - 1;
    if (starts !== ends || starts > 1 || starts === 1 && text.indexOf(start) > text.indexOf(end)) throw new Error("Malformed managed guidance.");
    const nl = text.includes("\r\n") ? "\r\n" : "\n";
    const block = [start, `Migration: ${receipt.migrationId}; component: ${component}.`,
      `Planning ownership: Store ${receipt.storeRepository}, branch ${receipt.storeBranch}, path components/${component}/openspec/.`,
      `Read and edit planning in the Store. Historical archives are in components/${component}/openspec/changes/archive/.`,
      `Receipt: runner/migrations/${receipt.migrationId}/import.json. Review documentation and tests before delivering this transition.`, end].join(nl);
    const next = starts ? text.slice(0, text.indexOf(start)) + block + text.slice(text.indexOf(end) + end.length) : text + (text && !text.endsWith("\n") ? nl : "") + block + nl;
    const bytes = Buffer.from(next);
    const after: Blob = { path, mode: before?.mode ?? "100644", bytes, digest: createHash("sha256").update(bytes).digest("hex") };
    edits.push({ path, before, after, reason: "Record reviewed Store planning ownership in managed guidance." });
  }
  return edits.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
}

/** Reconstruct delivery solely from local immutable objects, never runtime approval state. */
export function observeDelivery(store: Checkout, source: Checkout, id: string, component: string): Observation {
  const observation: Observation = { componentId: component, repository: source.repository, branch: source.branch,
    state: "pending", observedRevisions: { source: source.head, store: store.head }, findings: [], nextActions: [] };
  const raw = (repo: Checkout, ...args: string[]) => git(repo.root, "--no-replace-objects", ...args).trim();
  const ancestor = (repo: Checkout, a: string, b: string) => { raw(repo, "merge-base", "--is-ancestor", a, b); };
  const signature = (repo: Checkout, rev: string, prefix: string) => JSON.stringify(readTree(repo, rev, prefix).map(b => [b.path, b.mode, b.digest]));
  try {
    for (const repo of [store, source]) if (raw(repo, "rev-parse", "--is-shallow-repository") !== "false") throw new Error("Complete local histories are required.");
    const owner = migrationOwner(store, component, source.repository, source);
    if (owner.kind !== "active" || owner.receipt.migrationId !== id) throw new Error("Active canonical migration ownership is required.");
    const receipt = owner.receipt;
    if (receipt.storeRepository !== store.repository || receipt.storeBranch !== store.branch || receipt.components[component]?.branch !== source.branch) throw new Error("Delivery branch or repository differs from the receipt.");
    const inventory = JSON.parse(readTree(store, owner.introduction, `runner/migrations/${id}/files/${component}.json`)[0]!.bytes.toString("utf8")) as Inventory;
    const history = raw(source, "rev-list", source.head).split(/\s+/).filter(Boolean);
    const eligible: Array<{ commit: string; trailers: Record<string, string> }> = [];
    for (const commit of history) {
      const lines = raw(source, "show", "-s", "--format=%B", commit).split(/\r?\n/);
      if (!lines.includes(`Migration-Id: ${id}`) || !lines.includes(`Migration-Component: ${component}`)) continue;
      const trailers: Record<string, string> = {};
      for (const line of lines) {
        const match = /^(Migration-[A-Za-z-]+): (.+)$/.exec(line);
        if (!match) continue;
        if (trailers[match[1]]) throw new Error("Duplicated migration trailer.");
        trailers[match[1]] = match[2];
      }
      for (const key of ["Operation", "Receipt", "Store", "Parent", "Approval-Digest"]) if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(trailers[`Migration-${key}`] ?? "")) throw new Error(`Missing or invalid ${key} trailer.`);
      eligible.push({ commit, trailers });
    }
    if (!eligible.length && (!readTree(source, source.head, "openspec").length || readTree(source, source.head, "AGENTS.md").some(blob => blob.bytes.toString("utf8").includes("<!-- openspec-runner:migration -->")))) throw new Error("Source transition exists without complete delivery trailers.");
    if (!eligible.length) {
      for (const revision of [store.head, ...raw(store, "rev-list", "--ancestry-path", `${owner.introduction}..${store.head}`).split(/\s+/).filter(Boolean)]) {
        if (signature(store, owner.introduction, inventory.destinationRoot) !== signature(store, revision, inventory.destinationRoot)) throw new Error("Pending component Store planning freeze changed.");
      }
    }
    if (!eligible.length) { observation.nextActions = ["Deliver a reviewed cleanup retaining every migration trailer."]; return observation; }
    if (eligible.length !== 1) throw new Error("Competing delivered cleanup operations.");
    const { commit, trailers } = eligible[0];
    const parent = trailers["Migration-Parent"], pinned = trailers["Migration-Store"];
    if (trailers["Migration-Receipt"] !== migrationDigest("receipt", receipt)) throw new Error("Cleanup receipt digest differs.");
    ancestor(source, inventory.sourceCommit, parent);
    const actualParents = raw(source, "show", "-s", "--format=%P", commit).split(/\s+/);
    if (actualParents.length !== 1) throw new Error("Cleanup must retain a unique original parent.");
    ancestor(source, parent, actualParents[0]);
    if (signature(source, inventory.sourceCommit, "openspec") !== signature(source, parent, "openspec") || signature(source, parent, "openspec") !== signature(source, actualParents[0], "openspec")) throw new Error("Source planning changed before cleanup delivery.");
    const edits = cleanupEdits(source, parent, receipt, component);
    const expectedOperation = digest({ kind: "migration-cleanup-v1", id, component, parent,
      store: pinned, receiptDigest: migrationDigest("receipt", receipt), edits, predecessor: trailers["Migration-Supersedes"] ?? null });
    if (trailers["Migration-Operation"] !== expectedOperation) throw new Error("Cleanup operation identity does not reproduce.");
    for (const edit of edits) {
      const actual = readTree(source, commit, edit.path).find(blob => blob.path === edit.path);
      if (edit.after ? !actual || actual.mode !== edit.after.mode || actual.digest !== edit.after.digest : actual !== undefined) throw new Error(`Reviewed cleanup content differs at ${edit.path}.`);
    }
    ancestor(store, pinned, store.head);
    const scope: Scope = { selection: { version: 1, id, store: { id: receipt.storeId, repository: receipt.storeRepository, branch: receipt.storeBranch }, components: receipt.components }, store, components: { [component]: source }, mapPath: "", mapIdentity: null, findings: [] };
    const proof = verifyTree(scope, pinned, "delivered", component);
    if (!proof.verifiedComponentIds.includes(component) || proof.findings.some(f => f.severity === "blocker")) throw new Error(`Pinned Store projection does not verify: ${proof.findings.filter(f => f.severity === "blocker").map(f => f.remediation).join("; ")}`);
    if (signature(store, proof.revision, inventory.destinationRoot) !== signature(store, pinned, inventory.destinationRoot)) throw new Error("Frozen Store project changed before cleanup approval.");
    const changed = raw(source, "diff-tree", "--no-commit-id", "--name-only", "-r", actualParents[0], commit).split(/\r?\n/).filter(Boolean);
    const allowed = new Set(edits.map(edit => edit.path));
    if (changed.some(path => !allowed.has(path))) throw new Error("Cleanup changes uncovered source files.");
    const refs = raw(source, "for-each-ref", "--format=%(objectname)", `refs/heads/migration/${id}`).split(/\s+/).filter(Boolean);
    for (const revision of refs) {
      const message = raw(source, "show", "-s", "--format=%B", revision);
      if (message.split(/\r?\n/).includes(`Migration-Supersedes: ${trailers["Migration-Operation"]}`)) throw new Error("A surviving superseded cleanup was delivered.");
    }
    for (const revision of raw(store, "rev-list", "--ancestry-path", `${proof.revision}..${pinned}`).split(/\s+/).filter(Boolean)) {
      if (signature(store, proof.revision, inventory.destinationRoot) !== signature(store, revision, inventory.destinationRoot)) throw new Error("Frozen Store project changed in intervening history.");
    }
    assertStoreCodeTree(source.root, commit);
    const block = ["<!-- openspec-runner:migration -->", `Migration: ${id}; component: ${component}.`,
      `Planning ownership: Store ${receipt.storeRepository}, branch ${receipt.storeBranch}, path components/${component}/openspec/.`,
      `Read and edit planning in the Store. Historical archives are in components/${component}/openspec/changes/archive/.`,
      `Receipt: runner/migrations/${id}/import.json. Review documentation and tests before delivering this transition.`, "<!-- /openspec-runner:migration -->"].join("\n");
    const docs = ["AGENTS.md", ...readTree(source, parent).filter(blob => ["README.md", "CLAUDE.md"].includes(blob.path) && /openspec/i.test(blob.bytes.toString("utf8"))).map(blob => blob.path)];
    for (const path of docs) {
      const guidance = readTree(source, commit, path).find(blob => blob.path === path)?.bytes.toString("utf8").replace(/\r\n/g, "\n") ?? "";
      if (!guidance.includes(block) || guidance.split("<!-- openspec-runner:migration -->").length !== 2) throw new Error(`Expected Store guidance is missing or duplicated at delivery in ${path}.`);
    }
    const firstParents = raw(source, "rev-list", "--first-parent", "--reverse", source.head).split(/\s+/);
    const boundary = firstParents.find(rev => { try { ancestor(source, commit, rev); return true; } catch { return false; } });
    if (!boundary) throw new Error("Cleanup has no first-parent integration boundary.");
    const integrationParent = raw(source, "show", "-s", "--format=%P", boundary).split(/\s+/)[0];
    if (!integrationParent || signature(source, integrationParent, "openspec") !== signature(source, inventory.sourceCommit, "openspec")) throw new Error("Planning differed immediately before cleanup integration.");
    assertStoreCodeTree(source.root, boundary);
    for (const path of docs) if (signature(source, commit, path) !== signature(source, boundary, path)) throw new Error("Integration changed reviewed guidance.");
    assertStoreCodeHistory(source.root, boundary, source.head);
    observation.state = "transitioned";
    observation.observedRevisions = { ...observation.observedRevisions, cleanup: commit, delivery: boundary, verifiedStore: pinned, originalParent: parent };
    const before = new Map(readTree(store, pinned, inventory.destinationRoot).map(b => [b.path, `${b.mode}:${b.digest}`]));
    const now = new Map(readTree(store, store.head, inventory.destinationRoot).map(b => [b.path, `${b.mode}:${b.digest}`]));
    for (const path of [...new Set([...before.keys(), ...now.keys()])].sort()) if (before.get(path) !== now.get(path)) observation.findings.push({ code: "current_project_drift", severity: "warning", phase: "delivery", scope: "component", component, path, remediation: `Historical delivery verified at ${pinned}; current Store ${store.head} differs.` });
  } catch (error) {
    observation.state = "blocked";
    observation.findings.push({ code: "delivery_unproven", severity: "blocker", phase: "delivery", scope: "component", component, remediation: error instanceof Error ? error.message : "Delivery evidence unavailable." });
    observation.nextActions = ["Reconcile delivery evidence and inspect the selected branch history."];
  }
  return observation;
}

export interface DeliveryCheck {
  operationId: string;
  cleanupRevision: string;
  sourceRevision: string;
  storeRevision: string;
  observation: Observation;
}

/** Explicit final read-only freeze check immediately before a maintainer delivers a review.
 * This observation authorizes no writes and does not infer cross-repository ordering.
 */
export function checkDeliveryReady(store: Checkout, source: Checkout, id: string, component: string, ref: string): DeliveryCheck {
  const raw = (repo: Checkout, ...args: string[]) => git(repo.root, "--no-replace-objects", ...args).trim();
  const cleanupRevision = raw(source, "rev-parse", "--verify", `${ref}^{commit}`);
  const observation = observeDelivery(store, { ...source, head: cleanupRevision }, id, component);
  if (observation.state !== "transitioned" || observation.findings.some(f => f.code === "current_project_drift" || f.severity === "blocker")) throw new Error(`Cleanup delivery check failed: ${observation.findings.map(f => f.remediation).join("; ")}`);
  const owner = migrationOwner(store, component, source.repository, source);
  if (owner.kind !== "active") throw new Error("Cleanup ownership is unavailable.");
  const root = `components/${component}/openspec`;
  const signature = (repo: Checkout, revision: string, path: string) => JSON.stringify(readTree(repo, revision, path).map(blob => [blob.path, blob.mode, blob.digest]));
  for (const revision of [store.head, ...raw(store, "rev-list", "--ancestry-path", `${observation.observedRevisions.verifiedStore}..${store.head}`).split(/\s+/).filter(Boolean)]) {
    if (signature(store, owner.introduction, root) !== signature(store, revision, root)) throw new Error("Store planning freeze changed before delivery.");
  }
  raw(source, "merge-base", "--is-ancestor", observation.observedRevisions.originalParent, source.head);
  if (signature(source, source.head, "openspec") !== signature(source, observation.observedRevisions.originalParent, "openspec")) throw new Error("Source planning changed before delivery.");
  const operationId = /^Migration-Operation: (.+)$/m.exec(raw(source, "show", "-s", "--format=%B", cleanupRevision))?.[1];
  if (!operationId) throw new Error("Missing operation identity.");
  observation.state = "delivery_ready";
  observation.observedRevisions.source = source.head;
  observation.nextActions = ["Deliver the reviewed cleanup immediately while maintaining the planning freeze; preserve all migration trailers."];
  return { operationId, cleanupRevision, sourceRevision: source.head, storeRevision: store.head, observation };
}
