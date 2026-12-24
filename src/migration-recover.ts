import { prepareCleanup, verifyCleanupCandidate } from "./migration-cleanup.js";
import { stableDigest } from "./coordination-state.js";
import { buildMigrationCommit, migrationRef, publishMigrationRef } from "./migration-git.js";
import { withMigrationGuards, withMigrationJournalObservation } from "./migration-guards.js";
import { advanceJournal, migrationJournals, readMigrationJournal } from "./migration-journal.js";
import type { Journal, JournalStage } from "./migration-journal.js";
import { prepareImport } from "./migration-plan.js";
import { gitRaw, repository } from "./system.js";
import { verifyTree } from "./migration-verify.js";
import type { Candidate, Lookup, Preview, Result } from "./migration-types.js";

type RecoveryInput = Lookup & { operation: string; abandon?: boolean; dryRun?: true; confirm?: string };
const digest = (value: unknown) => stableDigest({ value });
const summary = (journal: Journal, state = "recovery_required"): Result => ({
  version: 1, action: journal.action, migrationId: journal.id, operationId: journal.operationId,
  receiptDigest: journal.receiptDigest, state, components: {}, findings: [], nextActions: [],
  observedHeads: {}, effects: [], scope: journal.component ? [journal.component] : Object.keys(journal.selection.components), verifiedComponentIds: [],
});

/** Action-neutral engine: callers reproduce their own exact candidate and proof. */
export function recoverJournal(input: RecoveryInput, original: Journal, reproduce: () => Preview,
  validate: (candidate: Candidate, commit: string) => { findings: Array<{ severity: string }>; verifiedComponentIds: string[] }): Result {
  const inspect = () => {
    const journal = readMigrationJournal(original.checkouts.store, original.id, original.operationId);
    if (!journal) throw new Error("Recovery journal disappeared");
    if (input.id !== journal.id || input.operation !== journal.operationId ||
        input.store !== journal.input.store || input.map !== journal.input.map ||
        input.component !== undefined && input.component !== journal.component)
      throw new Error("Recovery request differs from saved identity");
    const preview = withMigrationJournalObservation(journal, reproduce);
    const candidate = preview.candidate;
    if (!preview.token || !candidate?.guardScope || candidate.operationId !== journal.operationId ||
        candidate.action !== journal.action || candidate.component !== journal.component || candidate.predecessor !== journal.predecessor ||
        digest(candidate.target) !== digest(journal.target) || digest(candidate.guardScope.selection) !== digest(journal.selection) ||
        digest(candidate.edits.map(edit => {
          const side = (blob: typeof edit.before) => blob ? { path: blob.path, mode: blob.mode,
            bytes: blob.bytes.length, digest: blob.digest } : null;
          return { path: edit.path, before: side(edit.before), after: side(edit.after), reason: edit.reason };
        })) !== digest(journal.edits) ||
        candidate.receiptDigest !== journal.receiptDigest || candidate.parent !== journal.parent ||
        candidate.expectedAbsentRef !== journal.expectedAbsentRef || digest(candidate.guardScope.mapIdentity) !== digest(journal.mapIdentity) ||
        digest(candidate.guardScope.store) !== digest(journal.checkouts.store) ||
        digest(Object.fromEntries(Object.keys(journal.selection.components).map(id => [id, candidate.guardScope!.components[id] ?? null]))) !== digest(journal.checkouts.components))
      throw new Error("Pinned migration inputs changed or cannot be reproduced");
    const ref = migrationRef(journal.target, journal.expectedAbsentRef);
    // Include every ref, not merely the review ref: abandonment must reject published history elsewhere.
    const refs = gitRaw(journal.target.root, "for-each-ref", "--format=%(refname) %(objectname)");
    const journals = migrationJournals(journal.checkouts.store, journal.id);
    if (journals.some(other => other.operationId !== journal.operationId &&
        (other.predecessor === journal.operationId || other.expectedAbsentRef === journal.expectedAbsentRef)))
      throw new Error("Dependent or superseding migration evidence requires manual inspection");
    let repair: "resume" | "complete" | "abandon";
    let retainedHistory: string | null = null;
    if (input.abandon) {
      if (!["intent", "built", "rejected"].includes(journal.stage) || ref !== null)
        throw new Error("Publication cannot be proved absent");
      // Reflogs retain prior publication even after a ref moves away from the candidate.
      // Traverse their ancestors too: a reflog may retain only a descendant of the candidate.
      retainedHistory = gitRaw(journal.target.root, "rev-list", "--all", "--reflog");
      if (journal.commit && retainedHistory.split("\n").includes(journal.commit))
        throw new Error("Candidate exists in retained ref or reflog history");
      repair = "abandon";
    } else if (ref !== null) {
      if (ref !== journal.commit || !journal.tree ||
          gitRaw(journal.target.root, "rev-parse", `${ref}^{tree}`).trim() !== journal.tree ||
          !["publishing", "published", "completed"].includes(journal.stage))
        throw new Error("Observed ref differs from the exact published candidate");
      const proof = validate(candidate, ref);
      if (proof.findings.some(item => item.severity === "blocker")) throw new Error("Published candidate no longer verifies");
      repair = "complete";
    } else {
      if (!["intent", "built", "rejected"].includes(journal.stage))
        throw new Error("Missing ref after possible publication is uncertain; inspect manually");
      repair = "resume";
    }
    const token = digest({ kind: "migration-recovery-v1", journal: journal.digest, refs, repair,
      abandon: input.abandon === true, retainedHistory, preview: preview.token });
    return { journal, preview, candidate, repair, token };
  };
  try {
    if ((input.dryRun === true) === (typeof input.confirm === "string" && input.confirm.length > 0))
      throw new Error("Exactly one recovery preview or confirmation is required");
    const inspected = inspect();
    if (input.dryRun) return { ...summary(inspected.journal, "recovery_preview"), token: inspected.token,
      nextActions: [inspected.repair === "abandon" ? "Confirm abandonment of this exact operation." : "Confirm recovery of this exact operation."] };
    if (input.confirm !== inspected.token) throw new Error("Recovery confirmation is stale");
    // The guard repeats liveness and scope observations while all selected repositories are locked.
    const scope = { ...inspected.candidate.guardScope!, previewToken: undefined };
    return withMigrationGuards(scope, () => {
      const fresh = inspect();
      if (fresh.token !== input.confirm) throw new Error("Recovery changed while acquiring guards");
      let journal = fresh.journal;
      const advance = (stage: JournalStage, extra: Partial<Journal> = {}) => {
        journal = advanceJournal(journal, { ...journal, ...extra, stage, generation: journal.generation + 1 });
      };
      if (fresh.repair === "abandon") {
        advance("abandoned", { observations: [...journal.observations, { at: new Date().toISOString(),
          stage: "abandoned", outcome: "not_attempted", ref: null, commit: null,
          detail: "Confirmed negative ref/history evidence and no dependent operation or live publisher." }] });
        return summary(journal, "abandoned");
      }
      if (fresh.repair === "resume") {
        const built = buildMigrationCommit(fresh.candidate, journal.metadata);
        if (journal.commit && (journal.commit !== built.commit || journal.tree !== built.tree))
          throw new Error("Rebuilt objects differ from saved operation");
        if (journal.stage === "intent") advance("built", built);
        const proof = validate(fresh.candidate, built.commit);
        if (proof.findings.some(item => item.severity === "blocker")) throw new Error("Rebuilt candidate failed verification");
        // Object construction changes only the journal generation; compare the reproduced inputs and refs again.
        const rechecked = inspect();
        if (rechecked.preview.token !== fresh.preview.token || rechecked.repair !== "resume")
          throw new Error("Recovery inputs changed");
        advance("publishing");
        publishMigrationRef(journal.target, journal.expectedAbsentRef, built.commit);
      }
      if (migrationRef(journal.target, journal.expectedAbsentRef) !== journal.commit)
        throw new Error("Expected publication was not observed");
      if (journal.stage === "publishing") advance("published", { observations: [...journal.observations, {
        at: new Date().toISOString(), stage: "published", outcome: "published", ref: journal.expectedAbsentRef,
        commit: journal.commit!, detail: "Recovery observed the exact expected commit and tree." }] });
      if (journal.stage === "published") advance("completed");
      const proof = validate(fresh.candidate, journal.commit!);
      return { ...summary(journal, journal.action === "import" ? "import_prepared" : "cleanup_prepared"), verifiedComponentIds: proof.verifiedComponentIds,
        effects: fresh.repair === "resume" ? [{ repository: journal.target.repository, branch: journal.target.branch,
          ref: journal.expectedAbsentRef, head: journal.commit! }] : [] };
    }, () => inspected.journal);
  } catch (error) {
    return { ...summary(original), findings: [{ code: "recovery_blocked", severity: "blocker", phase: "recovery", scope: "group",
      remediation: error instanceof Error ? error.message : "Inspect preserved operation evidence manually." }],
      nextActions: ["Inspect the preserved journal and local ref history; do not repeat an uncertain publication."] };
  }
}

export function recoverOperation(input: RecoveryInput): Result {
  // Read only the requested Store identity first; the saved selection supplies the full scope.
  const local = repository(input.store);
  const placeholder = { ...local, repository: "", branch: "", head: "" };
  const journal = readMigrationJournal(placeholder, input.id, input.operation);
  if (!journal) throw new Error("Requested migration operation is missing");
  if (journal.action === "finalize" && journal.component) return recoverJournal(input, journal,
    () => prepareCleanup({ store: input.store, map: input.map, id: journal.id, component: journal.component!,
      ...(journal.predecessor ? { supersede: journal.predecessor } : {}) }), verifyCleanupCandidate);
  if (journal.action !== "import") return { ...summary(journal), findings: [{ code: "unsupported_recovery_action",
    severity: "blocker", phase: "recovery", scope: "group", remediation: "Use the action's recovery adapter." }] };
  return recoverJournal(input, journal, () => prepareImport({ ...journal.input, store: input.store, map: input.map }),
    (candidate, commit) => verifyTree(candidate.guardScope!, commit, "candidate"));
}
