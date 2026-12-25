import { createHash } from "node:crypto";
import { buildMigrationCommit, migrationRef, publishMigrationRef } from "./migration-git.js";
import { withMigrationGuards } from "./migration-guards.js";
import { advanceJournal, openIntent, readMigrationJournal, verifiedCommitMetadata, migrationJournals } from "./migration-journal.js";
import type { Journal, JournalStage } from "./migration-journal.js";
import { prepareImport, publicResult } from "./migration-plan.js";
import { resolveScope } from "./migration-selection.js";
import { verifyTree } from "./migration-verify.js";
import type { Candidate, PlanInput, Preview, Proof, Result, Scope } from "./migration-types.js";

export interface Publication {
  scope: Scope;
  confirm: string;
  preview: () => Preview;
  validate: (candidate: Candidate, commit: string) => Proof;
  stage?: (stage: JournalStage | "ref_created", journal: Journal) => void;
}
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const approvalLine = (confirm: string) => `Migration-Approval-Digest: ${digest(confirm)}`;

function journalResult(journal: Journal, state: string, effects: boolean): Result {
  return { version: 1, action: journal.action, migrationId: journal.id, state, components: {}, findings: [],
    nextActions: state === "recovery_required" ? ["Inspect the operation with migration recovery before another write."] : [],
    observedHeads: {}, effects: effects && journal.commit ? [{ repository: journal.target.repository,
      branch: journal.target.branch, head: journal.commit, ref: journal.expectedAbsentRef }] : [],
    scope: journal.component ? [journal.component] : Object.keys(journal.selection.components), verifiedComponentIds: [], operationId: journal.operationId,
    receiptDigest: journal.receiptDigest };
}

/** Persist intent, validate exact objects, then publish one expected-absent review ref. */
export function publishCandidate(input: Publication): Result {
  let journal: Journal | undefined;
  let result: Result | undefined;
  try {
    return withMigrationGuards(input.scope, () => {
      const preview = input.preview();
      result = { ...publicResult(preview), action: preview.candidate?.action ?? "import", state: "blocked", token: undefined };
      const candidate = preview.candidate;
      if (!input.confirm || preview.token !== input.confirm || !candidate?.guardScope ||
          candidate.findings.some(item => item.severity === "blocker")) throw new Error("Confirmation differs from the fresh preview");
      const store = input.scope.store!;
      journal = readMigrationJournal(store, candidate.id, candidate.operationId);
      if (journal) {
        if (!journal.metadata.message.split("\n").includes(approvalLine(input.confirm)) || journal.receiptDigest !== candidate.receiptDigest)
          throw new Error("Retry approval differs from persisted intent");
        const observed = migrationRef(candidate.target, candidate.expectedAbsentRef);
        if (journal.stage === "completed" && observed === journal.commit) {
          const proof = input.validate(candidate, journal.commit!);
          if (proof.findings.some(item => item.severity === "blocker")) throw new Error("Existing candidate no longer verifies");
          return journalResult(journal, journal.action === "finalize" ? "cleanup_prepared" : "import_prepared", false);
        }
        return journalResult(journal, "recovery_required", observed === journal.commit);
      }
      if (migrationRef(candidate.target, candidate.expectedAbsentRef)) throw new Error("Migration review ref is occupied");
      const trailers = candidate.action === "finalize" ? [
        `Migration-Id: ${candidate.id}`, `Migration-Component: ${candidate.component}`,
        `Migration-Operation: ${candidate.operationId}`, `Migration-Receipt: ${candidate.receiptDigest}`,
        `Migration-Store: ${candidate.guardScope.store!.head}`, `Migration-Parent: ${candidate.parent}`,
        ...(candidate.predecessor ? [`Migration-Supersedes: ${candidate.predecessor}`] : []),
      ] : [];
      const metadata = verifiedCommitMetadata(candidate.target, `Prepare migration ${candidate.id}\n\n${approvalLine(input.confirm)}${trailers.length ? `\n${trailers.join("\n")}` : ""}`);
      journal = openIntent(store, candidate, metadata);
      const advance = (stage: JournalStage, extra: Partial<Journal> = {}) => {
        journal = advanceJournal(journal!, { ...journal!, ...extra, stage, generation: journal!.generation + 1 });
        input.stage?.(stage, journal);
      };
      input.stage?.("intent", journal);
      const built = buildMigrationCommit(candidate, metadata);
      advance("built", built);
      const proof = input.validate(candidate, built.commit);
      if (proof.findings.some(item => item.severity === "blocker") || proof.verifiedComponentIds.length !== (candidate.component ? 1 : Object.keys(input.scope.selection.components).length))
        throw new Error("Constructed migration candidate failed historical validation");
      const fresh = input.preview();
      if (fresh.token !== input.confirm || fresh.candidate?.operationId !== candidate.operationId || fresh.receiptDigest !== candidate.receiptDigest)
        throw new Error("Selected inputs changed before publication");
      advance("publishing");
      // Recheck after the test boundary as well; no callback runs between this check and the transaction.
      if (input.preview().token !== input.confirm) throw new Error("Selected inputs changed at publication boundary");
      publishMigrationRef(candidate.target, candidate.expectedAbsentRef, built.commit);
      input.stage?.("ref_created", journal!);
      if (migrationRef(candidate.target, candidate.expectedAbsentRef) !== built.commit) throw new Error("Published ref could not be observed exactly");
      advance("published", { observations: [...journal!.observations, { at: new Date().toISOString(), stage: "published",
        outcome: "published", ref: candidate.expectedAbsentRef, commit: built.commit, detail: "Observed expected-absent transaction result." }] });
      advance("completed");
      return { ...journalResult(journal!, journal!.action === "finalize" ? "cleanup_prepared" : "import_prepared", true), verifiedComponentIds: proof.verifiedComponentIds };
    }, () => journal);
  } catch {
    if (result) result.findings = [...result.findings, { code: "publication_blocked", severity: "blocker", phase: "publication", scope: "group",
      remediation: "Review fresh inputs, author identity and ref occupancy; inspect a pending operation through recovery before retrying." }];
    if (journal) return journalResult(journal, "recovery_required", migrationRef(journal.target, journal.expectedAbsentRef) === journal.commit);
    if (result) return result;
    const preview = input.preview();
    return { ...publicResult(preview), action: preview.candidate?.action ?? "import", state: "blocked", effects: [], token: undefined };
  }
}

export function importSelection(input: PlanInput & { confirm: string }): Result {
  const scope = resolveScope(input);
  const previous = scope.store ? migrationJournals(scope.store, scope.selection.id) : [];
  const exact = previous.find(journal => journal.metadata.message.split("\n").includes(approvalLine(input.confirm)));
  if (exact) {
    const observed = migrationRef(exact.target, exact.expectedAbsentRef);
    if (exact.stage === "completed" && observed === exact.commit) {
      const proof = verifyTree(scope, exact.commit!, "candidate");
      if (!proof.findings.some(item => item.severity === "blocker"))
        return { ...journalResult(exact, "import_prepared", false), verifiedComponentIds: proof.verifiedComponentIds };
    }
    return journalResult(exact, "recovery_required", observed === exact.commit);
  }
  const preview = prepareImport(input);
  if (!preview.token || preview.token !== input.confirm || !preview.candidate?.guardScope)
    return { ...publicResult(preview), action: "import", state: "blocked", effects: [], token: undefined };
  return publishCandidate({ scope: preview.candidate.guardScope, confirm: input.confirm, preview: () => prepareImport(input),
    validate: (candidate, commit) => verifyTree(candidate.guardScope!, commit, "candidate") });
}
