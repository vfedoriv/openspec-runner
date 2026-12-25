import { migrationOwner } from "./migration-ownership.js";
import { observeDelivery } from "./migration-delivery.js";
import { assertStoreCodeHistory, assertStoreCodeTree } from "./store-submission.js";
import { attempt, git, repository } from "./system.js";
import type { Checkout } from "./migration-types.js";

/** Validate only this participating component, using immutable Store evidence and local branch history. */
export function assertMigrationReady(input: { storeRoot: string; storeRevision: string; storeId: string; component: string; repository: string; deliveryBranch: string; codeRoot: string; base: string }): void {
  const checkout = (root: string, identity: string, branch: string, head: string): Checkout => ({ root, common: repository(root).common, repository: identity, branch, head });
  const storeIdentity = attempt(() => git(input.storeRoot, "config", "--get", "openspec-runner.repository")) ??
    git(input.storeRoot, "remote", "get-url", "origin");
  const store = checkout(input.storeRoot, storeIdentity, "", input.storeRevision);
  const source = checkout(input.codeRoot, input.repository, input.deliveryBranch, input.base);
  const owner = migrationOwner(store, input.component, input.repository, source);
  if (owner.kind === "direct") return;
  if (owner.kind !== "active") throw new Error(`Migration readiness unavailable for ${input.component}: ${owner.kind === "blocked" ? owner.findings.map(f => f.remediation).join("; ") : "ownership withdrawn"}`);
  const receipt = owner.receipt;
  if (receipt.storeId !== input.storeId || receipt.storeRepository !== store.repository || receipt.components[input.component]?.branch !== input.deliveryBranch) throw new Error("Migration Store identity or delivery branch differs from receipt");
  store.branch = receipt.storeBranch;
  const branchHead = git(input.codeRoot, "rev-parse", "--verify", `refs/heads/${input.deliveryBranch}^{commit}`);
  const observed = observeDelivery(store, { ...source, head: branchHead }, receipt.migrationId, input.component);
  if (observed.state !== "transitioned" || observed.findings.some(f => f.severity === "blocker")) throw new Error(`Migration cleanup is not proven for ${input.component}: ${observed.findings.map(f => f.remediation).join("; ")}`);
  git(input.codeRoot, "--no-replace-objects", "merge-base", "--is-ancestor", observed.observedRevisions.delivery, input.base);
  assertStoreCodeTree(input.codeRoot, input.base);
  assertStoreCodeHistory(input.codeRoot, observed.observedRevisions.delivery, input.base);
}
