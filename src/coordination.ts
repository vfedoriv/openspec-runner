import { assertMigrationReady } from "./migration-readiness.js";
import { runnerReferences, observedEvents, nextRunnerEvent, offerRunnerEvent } from "./runner-hooks.js";
import { sharedOwner } from "./lifecycle-journal.js";
import { coordinatedApply, hasActions, missingCompletions, portableWorkflows, requireClear } from "./lifecycle-workflow.js";
import { hashParts, pending } from "./lifecycle-actions.js";
import { resolveInstructionSnapshot, portablePresetPaths, instructionInputsIdentity, selectedPresetFiles } from "./openspec-presets.js";
import { coordinationJournalPath, coordinationRuntimePath } from "./coordination-runtime.js";
import { createPolicyPreflight } from "./model-policy-enforcement.js";
import { satisfiedTaskSnapshot } from "./satisfied-tasks.js";
import { existsSync, realpathSync, readFileSync } from "node:fs";
import { safeSharedSummary } from "./summary-service.js";
import { approvalConsentPayload, CoordinationStore, decodeManifest, stableDigest, replayStatus, type FeatureManifest, type ApprovalRecord, type ComponentSnapshot, type CoordinationSnapshot, type AssignmentRecord, type CoordinationEvent, type SubmissionRecord, type VerificationEvidence, decodeRecord, validateId, type ArchiveScope, type ArchiveBases } from "./coordination-state.js";
import { committedBlob, pinContext, pinReferenceContext, repinContext, contextFingerprint, type ResolvedContext } from "./openspec-context.js";
import { loadPlan, assertCommitted, readiness, tasksFrom } from "./plan.js";
import { resolveFeatureApprovalSettings } from "./feature.js";
import { resolve, relative, dirname } from "node:path";
import { committedPlan, exactCheckout, removeExactCheckout, portableVerificationEvidence, verificationCommand } from "./submission.js";
import { git, gitRaw, attempt, run, repository, atomic, json, clean, locked, assertRepositoryIdentity } from "./system.js";
import { affectedDependents, dependencyBlockers } from "./coordination-dependencies.js";
import { recordTupleReview, type ReviewStage, type TupleReviewMutation, type TupleReviewPreview } from "./coordination-review.js";

import { deliveryEvidence, changedPaths, pathState, deliveredPlan, acceptDeliveredSnapshot, type MergeInput, type DeliveredReview } from "./coordination-delivery.js";
import { coordinationOperation, withCoordinationOperationLease, storeOperationTransaction } from "./coordination-operation.js";
import { normalizeArchiveScope, archiveTarget, prepareApprovedArchive, inspectArchivePreparation, recoverArchivePreparation, archiveDeliveryEvidence, type ArchivePreview } from "./coordination-archive.js";
import { storeArchiveRoot, archivePaths } from "./archive-paths.js";
import { loadSourcePlan, pinStorePlan, readStorePlanRevision, validateStorePlanReadiness } from "./planning-source.js";
import type { OpenSpecExecutor } from "./openspec-context.js";
import { assertStoreCodeTree, validateStoreSubmission } from "./store-submission.js";

export interface ContextInput {
  repository: string;
  context: ResolvedContext;
  revision?: string;
  relevantPaths?: string[];
}
export interface CanonicalReferenceInput {
  repository: string;
  root: string;
  storeId?: string;
  revision?: string;
  relevantPaths?: string[];
}
export type ReferenceInput = ContextInput | CanonicalReferenceInput;
export interface ApprovalInputs { contract: ContextInput; references?: ReferenceInput[] }
export interface MutationIdentity { id: string; operationId: string; expectedHead: string; createdAt?: string }
export { assertRepositoryIdentity } from "./system.js";
/** Latest introduction on the declared branch's first-parent history is authoritative. */
export function currentApproval(options: { store: CoordinationStore; snapshot: CoordinationSnapshot }): ApprovalRecord | undefined {
  return options.store.authoritativeApproval({ snapshot: options.snapshot });
}
export function coordinationRevision(options: { store: CoordinationStore; revision?: string }) {
  const manifest = options.store.readManifest({ revision: options.revision });
  const branchHead = git(options.store.root, "rev-parse", `refs/heads/${manifest.coordinationBranch}^{commit}`);
  if (options.revision) {
    // Locally available history only. Never fetch or use a handoff branch as authority.
    git(options.store.root, "merge-base", "--is-ancestor", options.revision, branchHead);
    return options.revision;
  }
  return branchHead;
}
const digest = (value: unknown) => stableDigest({ value });
function label(value: string, name: string) { if (!value?.trim()) throw new Error(`${name} requires explicit nonempty text`); }

export class Coordination {
  readonly store: CoordinationStore;
  readonly repositories: Record<string, string>;
  private readonly execute?: OpenSpecExecutor;
  constructor(options: { root: string; featureId: string; repositories: Record<string, string>; execute?: OpenSpecExecutor }) {
    this.store = new CoordinationStore(options);
    this.repositories = { ...options.repositories };
    this.execute = options.execute;
  }
  private mapped(repository: string, root?: string) {
    const mapped = this.repositories[repository];
    if (!mapped || (root && realpathSync(mapped) !== realpathSync(root))) throw new Error(`Explicit repository map missing or mismatched for ${repository}`);
    assertRepositoryIdentity({ root: mapped, repository });
    return mapped;
  }
  private pinned(inputs: ApprovalInputs, manifest: FeatureManifest) {
    const contractRoot = this.mapped(inputs.contract.repository, inputs.contract.context.planningRoot);
    if (realpathSync(contractRoot) !== realpathSync(this.store.root) || inputs.contract.context.change !== manifest.sharedChange || inputs.contract.context.storeId !== manifest.storeId)
      throw new Error("Contract Store/change identity mismatch");
    if (manifest.version === 2) {
      if (resolve(inputs.contract.context.changeRoot) !== resolve(contractRoot, "openspec", "changes", manifest.sharedChange))
        throw new Error("Shared Store change must use the Store OpenSpec root");
      for (const component of Object.values(manifest.components)) {
        if (component.planning.repository !== inputs.contract.repository) throw new Error("Component planning repository must identify the primary Store");
        if (repository(this.mapped(component.repository)).common === repository(contractRoot).common) throw new Error("Implementation requires a separate repository from the Store");
      }
    }
    const pin = (input: ReferenceInput) => {
      const root = this.mapped(input.repository, "context" in input ? input.context.planningRoot : input.root);
      const revision = input.revision ?? git(root, "rev-parse", "HEAD");
      if ("context" in input && input.context.change) {
        const files = selectedPresetFiles(input.context.planningRoot, input.context.change);
        assertCommitted(root, { files, instructionFiles: files }, revision);
      }
      return "context" in input ? pinContext({ context: input.context, repository: input.repository, revision, relevantPaths: input.relevantPaths, extraPaths: portablePresetPaths(input.context.planningRoot) }) :
        pinReferenceContext({ root: input.root, repository: input.repository, revision, storeId: input.storeId, relevantPaths: input.relevantPaths });
    };
    const references = inputs.references ?? [];
    for (const reference of inputs.contract.context.references) {
      if (!references.some(input => ("context" in input ? input.context.storeId : input.storeId) === reference.storeId && realpathSync("context" in input ? input.context.planningRoot : input.root) === realpathSync(reference.root)))
        throw new Error(`Referenced Store ${reference.storeId} requires explicit pinned input and repository map`);
    }
    for (const input of references) if ("context" in input && input.context.references.length) throw new Error("Nested Store references require an explicit flattened reference inventory");
    const contract = pin(inputs.contract);
    if (references.length) {
      contract.references = references.map(pin).sort((a, b) => `${a.repository}/${a.change ?? "canonical"}`.localeCompare(`${b.repository}/${b.change ?? "canonical"}`));
      contract.fingerprint = contextFingerprint(contract);
    }
    return contract;
  }
  private sharedTasks(contract: ReturnType<Coordination["pinned"]>) {
    const tasks = contract.files.find(file => file.path.endsWith(`/changes/${contract.change}/tasks.md`));
    if (!tasks) throw new Error("Committed shared tasks.md is required");
    return tasksFrom(tasks.content);
  }
  private instructionFreshness?: Map<string, { identity: string; digest?: string }>;
  private assertInstructionFreshness(approval: ApprovalRecord) {
    const shared = approval.contract.files.find(file => file.path.endsWith(`/changes/${approval.contract.change}/tasks.md`));
    const scopes = [{ root: resolve(this.mapped(approval.contract.repository), dirname(dirname(dirname(dirname(shared?.path ?? "openspec/changes/shared/tasks.md"))))), change: approval.contract.change!, approved: approval.instructions },
      ...Object.entries(approval.components).map(([id, component]) => ({ root: component.planningSource ? resolve(this.store.root, "components", id) : this.mapped(component.repository), change: component.change, approved: component.instructions }))];
    for (const scope of scopes) {
      const identity = instructionInputsIdentity(scope.root, scope.change, this.repositories), key = JSON.stringify([approval.id, scope.root, scope.change]);
      const checked = this.instructionFreshness?.get(key);
      if (checked) {
        if (checked.identity !== identity || checked.digest !== scope.approved?.digest) throw new Error("Effective instruction inputs changed; obtain fresh coordinator approval");
      } else {
        const resolved = resolveInstructionSnapshot(scope.root, scope.change, this.execute, this.repositories);
        if (resolved?.digest !== scope.approved?.digest || identity !== instructionInputsIdentity(scope.root, scope.change, this.repositories)) throw new Error("Effective instruction inputs changed; obtain fresh coordinator approval");
        this.instructionFreshness?.set(key, { identity, digest: resolved?.digest });
      }
    }
  }
  private instructionOperation<T>(work: () => T, replay = false): T {
    if (this.instructionFreshness || replay) return work();
    const snapshot = this.snapshot(), approval = currentApproval({ store: this.store, snapshot });
    const observations = new Map<string, { identity: string; digest?: string }>();
    this.instructionFreshness = observations;
    try { if (approval) this.assertInstructionFreshness(approval); return work(); }
    finally { this.instructionFreshness = undefined; }
  }
  private settingsObservation(inputs?: ApprovalInputs) {
    const paths = inputs ? [inputs.contract, ...(inputs.references ?? [])] : [];
    const manifest = inputs && "manifest" in inputs ? (inputs as ApprovalInputs & { manifest: FeatureManifest }).manifest : (() => { try { return this.store.readManifest(); } catch { return undefined; } })();
    const relevant = new Set([...paths.map(input => input.repository), ...Object.values(manifest?.components ?? {}).map(component => component.repository)]);
    return Object.entries(this.repositories).filter(([id, root]) => root === this.store.root || relevant.has(id)).sort(([a], [b]) => a.localeCompare(b)).map(([id, root]) => {
      const selectors = paths.filter(input => input.repository === id).flatMap(input => "context" in input
        ? [input.context.planningRoot, ...input.context.artifactPaths] : [input.root]);
      const planning = ["openspec", "components", "runner", ".openspec-store", ...selectors.map(path => relative(root, path) || ".")];
      const files = selectors.length || root === this.store.root ? git(root, "ls-files", "-z", "--", ...planning).split("\0").filter(Boolean)
        .map(path => [path, readFileSync(resolve(root, path)).toString("base64")]) : [];
      const declarations = (() => { try { return this.store.readManifest(); } catch { return undefined; } })();
      const projects = declarations ? [{ root: this.store.root, change: declarations.sharedChange }, ...Object.entries(declarations.components).map(([componentId, definition]) => ({ root: declarations.version === 2 ? resolve(this.store.root, "components", componentId) : this.mapped(definition.repository), change: definition.change }))].filter(project => project.root === root || project.root.startsWith(root + "/")) : [];
      const instructions = projects.map(project => instructionInputsIdentity(project.root, project.change, this.repositories));
      return { id, instructions, root: realpathSync(root), head: git(root, "rev-parse", "HEAD"),
        refs: git(root, "for-each-ref", "--format=%(refname):%(objectname)", "refs/heads"),
        status: git(root, "status", "--porcelain=v1", "--untracked-files=all"), files };
    });
  }
  private preparedSettings<T>(inputs: ApprovalInputs | undefined, prepare: () => T) {
    const before = digest(this.settingsObservation(inputs)), prepared = prepare();
    if (digest(this.settingsObservation(inputs)) !== before) throw new Error("Planning inputs changed during readiness preparation; preview again");
    return { prepared, observation: before };
  }
  private assertPreparedSettings(inputs: ApprovalInputs | undefined, observation: string) {
    if (digest(this.settingsObservation(inputs)) !== observation) throw new Error("Planning inputs changed before publication; preview again");
  }
  initPreview(options: ApprovalInputs & { manifest: FeatureManifest }) {
    const manifest = decodeManifest({ value: options.manifest });
    const contract = this.pinned(options, manifest);
    for (const component of Object.values(manifest.components)) this.mapped(component.repository);
    const payload = { manifest, contract, sharedTasks: this.sharedTasks(contract) };
    decodeManifest({ value: manifest, sharedTasks: payload.sharedTasks });
    return { ...payload, head: git(this.store.root, "rev-parse", "HEAD"), token: digest(payload) };
  }
  init(options: ApprovalInputs & { manifest: FeatureManifest; expectedHead: string; operationId: string }) {
    const prepared = this.preparedSettings(options, () => this.initPreview(options));
    return storeOperationTransaction(this.store, "", () => {
      this.assertPreparedSettings(options, prepared.observation);
      const preview = prepared.prepared;
      if (!preview) throw new Error("Authority changed during readiness preparation; preview again");
      return this.store.writeManifest({ manifest: preview.manifest, sharedTasks: preview.sharedTasks, expectedHead: options.expectedHead, operationId: options.operationId });
    });
  }
  snapshot(options: { revision?: string } = {}) {
    return this.store.readSnapshot({ revision: coordinationRevision({ store: this.store, revision: options.revision }) });
  }
  conflictSnapshot(snapshot: CoordinationSnapshot, approval: ApprovalRecord | undefined) {
    const status = replayStatus({ snapshot, approvalId: approval?.id });
    if (status.phase === "completed") return;
    if (!approval || approval.manifestFingerprint !== digest(snapshot.manifest) ||
        digest(approvalConsentPayload(approval)) !== approval.consent.token)
      return { gap: "Unapproved or stale feature manifest" };
    return { snapshot, approval, contractCurrent: this.matchesApprovedContract({ approval, snapshot, completed: false }) };
  }
  status(options: { revision?: string } = {}) {
    const snapshot = this.snapshot(options);
    const approval = currentApproval({ store: this.store, snapshot });
    const result = replayStatus({ snapshot, approvalId: approval?.id });
    try {
      if (!approval) throw new Error("Approve the committed feature inputs");
      if (approval.manifestFingerprint !== digest(snapshot.manifest)) throw new Error("Manifest changed; renew approval");
      if (digest(approvalConsentPayload(approval)) !== approval.consent.token) throw new Error("Approval consent does not bind approved snapshot");
      if (!options.revision && !this.matchesApprovedContract({ approval, snapshot, completed: result.phase === "completed" })) throw new Error("Approved contract/reference context drifted; renew approval");
      for (const [id, component] of Object.entries(result.components)) {
        const historical = component.mergedHistory?.at(-1), current = approval.components[id];
        if (historical && current && historical.planFingerprint !== current.planFingerprint) {
          const acceptance = snapshot.records.filter((record): record is Extract<CoordinationEvent, { type: "accepted" }> => record.kind === "event" && record.type === "accepted" && record.componentId === id && record.commit === component.acceptedCommit).sort((a, b) => b.sequence - a.sequence)[0];
          const acceptedAssignment = snapshot.records.find((record): record is AssignmentRecord => record.kind === "assignment" && record.id === acceptance?.assignmentId);
          delete component.deliveryCommit;
          if (!acceptedAssignment || acceptedAssignment.approvalId !== approval.id || acceptedAssignment.planFingerprint !== current.planFingerprint) {
            delete component.acceptedCommit;
            component.phase = component.assignmentId ? "assigned" : "planned";
            component.nextAction = "Issue and execute a new assignment for the revised approved component plan";
            result.phase = "implementing"; result.nextAction = "Issue and execute assignments for revised component plans, then accept current results";
          }
        }
        const assignment = snapshot.records.find((record): record is AssignmentRecord => record.kind === "assignment" && record.id === component.assignmentId);
        if (assignment && assignment.approvalId !== approval.id && !component.deliveryCommit) {
          delete component.acceptedCommit; component.blocker = "Assignment approval is stale; revoke and reassign under current approval";
          component.nextAction = "Revoke stale assignment and issue an assignment under current approval"; result.phase = "implementing";
          result.blocker = [result.blocker, `${id}: ${component.blocker}`].filter(Boolean).join("; ");
        }
      }
    } catch (error: any) {
      result.phase = "awaiting-approval"; result.blocker = error.message; result.nextAction = "Preview and approve current committed inputs";
    }
    const lifecycle = [...portableWorkflows(snapshot).values()].flatMap(({queue}) => pending(queue)?.key ?? []);
    if (lifecycle.length) Object.assign(result, { lifecycle });
    if (approval?.instructions?.runnerHooks) {
      const { storeId, featureId, sharedChange } = snapshot.manifest;
      const scope = hashParts(storeId, featureId, sharedChange, approval.id, undefined, undefined);
      Object.assign(result, runnerReferences({ scope, snapshot, approvalId: approval.id }));
    }
    if (approval) {
      const lifecycleRecovery = missingCompletions(this.store, snapshot, approval);
      if (lifecycleRecovery.length) Object.assign(result, { lifecycleRecovery });
    }
    return result;
  }
  private matchesApprovedContract(options: { approval: ApprovalRecord; snapshot: CoordinationSnapshot; completed: boolean }) {
    try { if (this.freshContract(options.approval).fingerprint === options.approval.contract.fingerprint) return true; } catch { /* A sanctioned archive may move the active files. */ }
    if (!options.completed) return false;
    const completed = options.snapshot.records.filter((r): r is Extract<CoordinationEvent, { type: "completed" }> => r.kind === "event" && r.type === "completed").sort((a, b) => b.sequence - a.sequence)[0];
    const prepared = options.snapshot.records.filter((r): r is Extract<CoordinationEvent, { type: "archive-prepared" | "archive-delivered" }> => r.kind === "event" && r.type === "archive-prepared" && r.componentId === undefined && r.completionEventId === completed?.id).sort((a, b) => b.sequence - a.sequence)[0];
    if (!prepared) return false;
    const root = this.mapped(options.approval.contract.repository);
    try {
      // Canonical reachability, all produced blobs and every active deletion must match.
      archiveDeliveryEvidence({ store: this.store, root, preparedEventId: prepared.id, deliveryCommit: options.snapshot.head });
      const context = { ...options.approval.contract, files: options.approval.contract.files.filter(file => pathState({ root, commit: prepared.commit, path: file.path }) !== null) };
      const expected = repinContext({ root, revision: prepared.commit, context });
      if (options.approval.contract.references?.length) {
        expected.references = options.approval.contract.references;
        expected.fingerprint = contextFingerprint(expected);
      }
      return this.freshContract({ contract: expected }).fingerprint === expected.fingerprint;
    } catch { return false; }
  }
  private migrationReady(snapshot: CoordinationSnapshot, componentId: string, base: string) {
    if (snapshot.manifest.version !== 2) return;
    const definition = snapshot.manifest.components[componentId];
    assertMigrationReady({ storeRoot: this.store.root, storeRevision: snapshot.head, storeId: snapshot.manifest.storeId,
      component: componentId, repository: definition.repository, deliveryBranch: definition.deliveryBranch,
      codeRoot: this.mapped(definition.repository), base });
  }
  approvalPreview(options: ApprovalInputs) {
    const snapshot = this.snapshot(), manifest = snapshot.manifest, contract = this.pinned(options, manifest);
    decodeManifest({ value: manifest, sharedTasks: this.sharedTasks(contract) });
    const components: Record<string, ComponentSnapshot> = {};
    for (const [componentId, definition] of Object.entries(manifest.components)) {
      const root = this.mapped(definition.repository);
      const planningSource = manifest.version === 2 ? pinStorePlan({ ...manifest.components[componentId].planning,
        storeRoot: this.store.root, change: definition.change, revision: snapshot.head, execute: this.execute, repositories: this.repositories }) : undefined;
      const plan = planningSource ? loadSourcePlan(planningSource) : loadPlan(root, definition.change);
      if (planningSource) validateStorePlanReadiness({ storeRoot: this.store.root, source: planningSource, execute: this.execute, repositories: this.repositories });
      else { portablePresetPaths(root); assertCommitted(root, plan); if (!resolveInstructionSnapshot(root, definition.change, this.execute, this.repositories)) readiness(root, definition.change); run("openspec", ["validate", definition.change, "--strict", "--json"], root); }
      const base = git(root, "rev-parse", "HEAD");
      this.migrationReady(snapshot, componentId, base);
      const { satisfiedTasks, historical } = satisfiedTaskSnapshot({ snapshot, componentId, plan, root, base, source: planningSource, contract });
      const { implementation, tasks, review, repair } = resolveFeatureApprovalSettings({ plan, input: definition.settings,
        historical, satisfied: task => satisfiedTasks.some(done => done.task === task) });
      if (digest(definition.settings.verifyIntegration) !== digest(plan.config.verifyIntegration) ||
          (definition.settings.setup && digest(definition.settings.setup) !== digest(plan.config.setup))) throw new Error("Manifest checks/setup differ from committed component plan");
      const instructions = planningSource ? planningSource.instructions : resolveInstructionSnapshot(root, definition.change, this.execute, this.repositories);
      components[componentId] = { ...(instructions ? { instructions } : {}), modelPolicy: plan.modelPolicy, satisfiedTasks, repository: definition.repository, change: definition.change, base, planFingerprint: plan.fingerprint, ...(planningSource ? { planningSource } : {}),
        settings: { implementation, tasks, review, repair, maxFixRounds: definition.settings.maxFixRounds,
          verifyIntegration: structuredClone(plan.config.verifyIntegration), setup: structuredClone(plan.config.setup) } };
    }
    const instructions = resolveInstructionSnapshot(options.contract.context.planningRoot, manifest.sharedChange, this.execute, this.repositories);
    const payload = approvalConsentPayload({ manifestFingerprint: digest(manifest), contract, components, verification: manifest.verification, ...(instructions ? { instructions } : {}) });
    return { ...payload, token: digest(payload), head: snapshot.head };
  }
  async verifiedApprovalPreview(options: ApprovalInputs) {
    const preflight = createPolicyPreflight();
    const preview = this.approvalPreview(options);
    for (const component of Object.values(preview.components)) {
      const root = this.mapped(component.repository);
      const plan = component.planningSource ? loadSourcePlan(component.planningSource) : loadPlan(root, component.change);
      for (const role of ["implementation", "review", "repair"] as const)
        await preflight({ settings: component.settings[role], modelPolicy: component.modelPolicy, subject: "role", role }, root);
      for (const task of plan.tasks.filter(task => !task.completed && !component.satisfiedTasks.some(done => done.task === task.id)))
        await preflight({ settings: component.settings.tasks[task.id], modelPolicy: component.modelPolicy,
          subject: "task", role: "implementation", taskType: plan.assignments[task.id].taskType }, root);
    }
    if (this.approvalPreview(options).token !== preview.token) throw new Error("Shared approval inputs changed during provider preflight; preview again");
    return preview;
  }
  private runnerGate(expectedHead: string) {
    const snapshot = this.snapshot();
    const approval = currentApproval({ store: this.store, snapshot });
    if (!approval?.instructions?.runnerHooks) return;
    const owner = sharedOwner(this.store, expectedHead);
    const event = nextRunnerEvent(owner, observedEvents(owner, this.store.root));
    if (event) return offerRunnerEvent(owner, event);
  }
  private runnerFollowup<T extends { head: string }>(result: T) {
    if ("lifecycle" in result) return result;
    try {
      const lifecycle = this.runnerGate(result.head);
      if (lifecycle) return Object.assign(result, { lifecycle, head: this.snapshot().head });
    } catch (error) {
      return Object.assign(result, { lifecycle: { status: "inspect", reason: String(error) } });
    }
    return result;
  }
  private requireRunnerClear(expectedHead: string) {
    const gate = this.runnerGate(expectedHead);
    if (gate) requireClear(gate);
  }
  async approve(options: ApprovalInputs & MutationIdentity & { token: string; approvedBy: string }) {
    const checked = this.store.readRecord({ kind: "approval", id: options.id }) ? undefined : await this.verifiedApprovalPreview(options);
    const prepared = this.preparedSettings(options, () => this.store.readRecord({ kind: "approval", id: options.id }) ? undefined : this.approvalPreview(options));
    if (checked && checked.token !== prepared.prepared?.token) throw new Error("Shared approval inputs changed during provider preflight; preview again");
    if (prepared.prepared) this.requireRunnerClear(options.expectedHead);
    const result = storeOperationTransaction(this.store, "", () => {
      this.assertPreparedSettings(options, prepared.observation);
      label(options.approvedBy, "consent approvedBy");
      const existing = this.store.readRecord({ kind: "approval", id: options.id });
      if (existing?.kind === "approval") {
        if (existing.operationId !== options.operationId || existing.consent.token !== options.token || existing.consent.approvedBy !== options.approvedBy) throw new Error("Immutable approval identity differs");
        return this.store.writeRecord({ record: existing, expectedHead: options.expectedHead });
      }
      const preview = prepared.prepared;
      if (!preview) throw new Error("Authority changed during readiness preparation; preview again");
      if (!options.token || options.token !== preview.token) throw new Error("Approval token is stale; inspect current committed inputs");
      const { token, head, ...payload } = preview;
      const record = decodeRecord({ value: { ...this.identity(options), kind: "approval", ...payload, consent: { token, approvedBy: options.approvedBy } } });
      return this.store.writeRecord({ record, expectedHead: options.expectedHead });
    });
    return result.created ? this.runnerFollowup(result) : result;
  }
  private identity(options: MutationIdentity) {
    return { version: this.store.readManifest().version, id: options.id, featureId: this.store.featureId, operationId: options.operationId, createdAt: options.createdAt ?? new Date().toISOString() };
  }
  assignmentPreview(options: ApprovalInputs & { componentId: string; owner: string }) {
    label(options.owner, "owner");
    const snapshot = this.snapshot(), approval = currentApproval({ store: this.store, snapshot });
    if (!approval) throw new Error("Approve the committed inputs before assignment");
    const preview = this.approvalPreview(options);
    const status = this.status({});
    // Revisions record provenance; only relevant content drift invalidates approval.
    const inputIdentity = (value: typeof preview) => ({
      ...(value.instructions ? { instructions: value.instructions } : {}), manifestFingerprint: value.manifestFingerprint, contractFingerprint: value.contract.fingerprint, verification: value.verification,
      components: Object.fromEntries(Object.entries(value.components).map(([id, component]) => {
        const { planningSource, ...code } = component;
        if (!planningSource) return [id, code];
        const progress = status.components[id];
        // A completed peer's authoritative code milestone may have advanced its checkout.
        const assignment = snapshot.records.find((record): record is AssignmentRecord => record.kind === "assignment" && record.id === progress.assignmentId);
        if (id !== options.componentId && assignment?.approvalId === approval.id && !progress.requiresReapproval && !progress.dependencyStale &&
            (code.base === progress.acceptedCommit || code.base === progress.deliveryCommit)) {
          code.base = approval.components[id].base;
          // Acceptance can infer new baseline proof for a future approval. An
          // assignment under this approval retains its original approved proof.
          code.satisfiedTasks = approval.components[id].satisfiedTasks;
        }
        return [id, { ...code, planning: { repository: planningSource.repository, openspecRoot: planningSource.openspecRoot, fingerprint: planningSource.fingerprint } }];
      })),
    });
    if (digest(inputIdentity(preview)) !== digest(inputIdentity({ ...approval, token: approval.consent.token, head: snapshot.head }))) throw new Error("Approved inputs drifted; renew approval");
    const component = approval.components[options.componentId];
    if (!component) throw new Error("Unknown component");
    this.migrationReady(snapshot, options.componentId, component.base);
    if (snapshot.manifest.version === 2 && status.phase === "awaiting-approval") throw new Error(status.blocker ?? "Approved contract drifted; renew approval");
    if (status.components[options.componentId].assignmentId) throw new Error("Component already has an active assignment");
      const historical = status.components[options.componentId].mergedHistory?.at(-1);
      if (historical && (historical.approvalId === approval.id || historical.planFingerprint === component.planFingerprint)) throw new Error("Further implementation of a merged component requires a revised plan and renewed approval");
      const blockers = dependencyBlockers({ manifest: snapshot.manifest, componentId: options.componentId, components: status.components });
      if (blockers.length) throw new Error(blockers.join("; "));
    const dependencies = snapshot.manifest.components[options.componentId].dependencies.map(dependency => {
      const upstream = status.components[dependency.componentId], commit = dependency.milestone === "merged" ? upstream.deliveryCommit : upstream.acceptedCommit;
      if (!commit) throw new Error(`Dependency ${dependency.componentId} requires ${dependency.milestone}`);
      return { ...dependency, commit };
    });
    const payload = { approvalId: approval.id, componentId: options.componentId, owner: options.owner, ...component, contract: approval.contract, dependencies };
    return { ...payload, token: digest(payload), head: snapshot.head };
  }
  assign(options: ApprovalInputs & MutationIdentity & { componentId: string; owner: string; token: string }) {
    const prepared = this.preparedSettings(options, () => this.store.readRecord({ kind: "assignment", id: options.id }) ? undefined : this.assignmentPreview(options));
    if (prepared.prepared) {
      const preview = prepared.prepared;
      const approval = storeOperationTransaction(this.store, "", () => {
        this.assertPreparedSettings(options, prepared.observation);
        if (preview.token !== options.token || preview.head !== options.expectedHead) throw new Error("Assignment token or expected head is stale");
        const record = this.store.readRecord({ kind: "approval", id: preview.approvalId });
        if (record?.kind !== "approval") throw new Error("Missing assignment approval");
        return record;
      });
      this.requireRunnerClear(options.expectedHead);
      // Each receipt has its own publication lock. Recheck the original
      // observation below before granting the assignment.
      for (const component of [undefined, options.componentId])
        requireClear(coordinatedApply(this.store, options.expectedHead, approval, component));
    }
    return storeOperationTransaction(this.store, "", () => {
      this.assertPreparedSettings(options, prepared.observation);
      const existing = this.store.readRecord({ kind: "assignment", id: options.id });
      if (existing?.kind === "assignment") {
        const { version, id, featureId, operationId, createdAt, kind, ...payload } = existing;
        if (operationId !== options.operationId || existing.owner !== options.owner || existing.componentId !== options.componentId || digest(payload) !== options.token) throw new Error("Immutable assignment identity differs");
        return this.store.writeRecord({ record: existing, expectedHead: options.expectedHead });
      }
      const preview = prepared.prepared;
      if (!preview) throw new Error("Authority changed during readiness preparation; preview again");
      if (!options.token || options.token !== preview.token) throw new Error("Assignment token is stale");
      const { token, head, ...payload } = preview;
      const record = decodeRecord({ value: { ...this.identity(options), kind: "assignment", ...payload } });
      return this.store.writeRecord({ record, expectedHead: options.expectedHead });
    });
  }
  importSubmission(options: { bytes: Buffer | string; expectedHead: string }) {
    const bytes = Buffer.from(options.bytes), record = decodeRecord({ value: bytes.toString("utf8") });
    if (record.kind !== "submission") throw new Error("Import requires a submission receipt");
    // Import retains stale/revoked/failed claims for inspection; acceptance is a separate action.
    return this.store.writeRecord({ record, bytes, expectedHead: options.expectedHead });
  }
  private freshContract(assignment: Pick<AssignmentRecord, "contract">, inputs?: ApprovalInputs) {
    const snapshot = this.snapshot();
    const approved = [assignment.contract, ...(assignment.contract.references ?? [])];
    const scoped = approved.map(context => {
      if (context.selections) return context;
      // Legacy pins cannot attest custom selector roots. Prove the historical default
      // inventory before using a conservative default-scope fallback.
      const root = this.mapped(context.repository), revision = context.revision;
      const suffix = context.change ? `changes/${context.change}/` : undefined;
      const active = suffix ? context.files.find(file => file.path.includes(suffix)) : undefined;
      const canonical = context.files.find(file => file.path.includes("openspec/"));
      const prefix = canonical ? canonical.path.slice(0, canonical.path.indexOf("openspec/")) : "";
      const planningRoot = resolve(root, prefix);
      const historical = context.change && active && suffix ? pinContext({ repository: context.repository, revision,
        context: { implementationRoot: root, planningRoot, changeRoot: resolve(root, active.path.slice(0, active.path.indexOf(suffix) + suffix.length - 1)),
          change: context.change, source: "store", storeId: context.storeId, artifactPaths: [], references: [] } }) :
        pinReferenceContext({ repository: context.repository, root: planningRoot, revision, storeId: context.storeId });
      if (contextFingerprint({ files: historical.files }) !== contextFingerprint({ files: context.files }))
        throw new Error("Legacy custom selection scope cannot be reconstructed safely; renew approval with portable selections");
      return { ...context, selections: historical.selections };
    });
    const scopeIdentity = (contexts: typeof scoped) => contexts.map(context => ({ repository: context.repository,
      change: context.change ?? null, storeId: context.storeId ?? null, selections: context.selections })).sort((a, b) => digest(a).localeCompare(digest(b)));
    if (inputs) {
      const candidate = this.pinned({ contract: { ...inputs.contract, revision: snapshot.head },
        references: inputs.references?.map(input => ({ ...input, revision: git(this.mapped(input.repository), "rev-parse", "HEAD") })) }, snapshot.manifest);
      if (digest(scopeIdentity([candidate, ...(candidate.references ?? [])])) !== digest(scopeIdentity(scoped)))
        throw new Error("Context selection scope drifted from approval; selectors cannot be narrowed or replaced");
    }
    const refreshed = scoped.map((context, index) => {
      const root = this.mapped(context.repository), revision = index === 0 ? snapshot.head : git(root, "rev-parse", "HEAD");
      const fresh = repinContext({ root, revision, context });
      if (!approved[index].selections) { delete fresh.selections; fresh.fingerprint = contextFingerprint({ files: fresh.files }); }
      return fresh;
    });
    const contract = refreshed[0];
    if (refreshed.length > 1) { contract.references = refreshed.slice(1); contract.fingerprint = contextFingerprint(contract); }
    return contract;
  }
  private storeSubmissionPlan(assignment: AssignmentRecord, receipt: SubmissionRecord, root: string) {
    if (assignment.version !== 2) throw new Error("Store plan requires version-2 assignment");
    const source = assignment.planningSource;
    const original = readStorePlanRevision({ source, storeRoot: this.store.root, revision: source.revision });
    if (digest(original) !== digest(source)) throw new Error("Approved Store source differs from its committed revision");
    const current = readStorePlanRevision({ source, revision: this.snapshot().head, storeRoot: this.store.root });
    if (current.fingerprint !== source.fingerprint) throw new Error("Component Store planning drifted; renew approval");
    const plan = validateStoreSubmission({ root, assignment, receipt });
    return { fingerprint: plan.fingerprint, tasks: plan.tasks, setup: plan.config.setup, verification: plan.config.verifyIntegration };
  }
  acceptancePreview(options: { submissionId: string; inputs?: ApprovalInputs }) {
    const snapshot = this.snapshot(), status = this.status(), approval = currentApproval({ store: this.store, snapshot });
    const receipt = snapshot.records.find((record): record is SubmissionRecord => record.kind === "submission" && record.id === options.submissionId);
    if (!receipt) throw new Error("Submission not present in authoritative committed history");
    const assignment = snapshot.records.find((record): record is AssignmentRecord => record.kind === "assignment" && record.id === receipt.assignmentId);
    if (!assignment || status.components[assignment.componentId]?.assignmentId !== assignment.id) throw new Error("Assignment is revoked or no longer active");
    if (!approval || approval.id !== assignment.approvalId || approval.manifestFingerprint !== digest(snapshot.manifest)) throw new Error("Assignment approval is stale; renew approval");
    this.assertInstructionFreshness(approval);
    const blockers = dependencyBlockers({ manifest: snapshot.manifest, componentId: assignment.componentId, components: status.components, assignment });
    if (status.components[assignment.componentId].dependencyStale || blockers.length) throw new Error(`Assignment has stale upstream dependencies: ${blockers.join("; ") || "upstream acceptance changed; revoke and reassign"}`);
    const historical = status.components[assignment.componentId].mergedHistory?.at(-1);
    if (historical && (historical.approvalId === assignment.approvalId || historical.planFingerprint === assignment.planFingerprint)) throw new Error("Further merged-component acceptance requires a revised plan and renewed approval");
    if (digest(approvalConsentPayload(approval)) !== approval.consent.token)
      throw new Error("Approval consent does not bind approved snapshot");
    if (status.submissions[receipt.id]?.disposition === "stale") throw new Error("Submission assignment/input identity is stale");
    if (receipt.outcome !== "completed" || !receipt.result || !receipt.review) throw new Error("Acceptance requires a completed receipt");
    if (receipt.review.commit !== receipt.result.commit || receipt.review.findings.some(finding => ["correctness", "security", "spec", "verification"].includes(finding.category)))
      throw new Error("Receipt requires exact-commit review without blocking findings");
    const contract = this.freshContract(assignment, options.inputs);
    if (contract.fingerprint !== assignment.contract.fingerprint) throw new Error("Approved contract/reference context drifted; renew approval");
    const root = this.mapped(receipt.repository), commit = receipt.result.commit;
    if (attempt(() => git(root, "rev-parse", `${commit}^{commit}`)) !== commit) throw new Error(`Submitted commit ${commit} unavailable in mapped repository ${receipt.repository}; retrieve result branch ${receipt.result.branch} explicitly`);
    if (attempt(() => git(root, "merge-base", "--is-ancestor", assignment.base, commit)) === undefined) throw new Error("Assigned base is not an ancestor of submitted commit");
    const sourcePlan = assignment.version === 2 ? this.storeSubmissionPlan(assignment, receipt, root) : undefined;
    const base = sourcePlan ?? committedPlan({ root, change: assignment.change, commit: assignment.base });
    const plan = sourcePlan ? { ...sourcePlan, tasks: sourcePlan.tasks.map(task => ({ id: task.id, completed: true })) } : committedPlan({ root, change: assignment.change, commit });
    if (base.fingerprint !== assignment.planFingerprint || plan.fingerprint !== assignment.planFingerprint) throw new Error("Submitted planning artifacts drifted from approved plan");
    if (digest(plan.tasks) !== digest(receipt.tasks.map(task => ({ id: task.id, completed: task.completed }))) || !plan.tasks.every(task => task.completed) ||
        digest(plan.tasks.map(task => task.id).sort()) !== digest(Object.keys(assignment.settings.tasks).sort())) throw new Error("Canonical task completion does not match receipt and approved task scope");
    if (digest(plan.verification) !== digest(assignment.settings.verifyIntegration) || digest(plan.setup) !== digest(assignment.settings.setup ?? [])) throw new Error("Approved checks/setup drifted");
    if (receipt.verification.some(check => check.exitCode !== 0) || digest(receipt.verification.map(check => check.command)) !== digest(assignment.settings.verifyIntegration)) throw new Error("Receipt required verification evidence is missing or failed");
    const changedPaths = gitRaw(root, "diff", "--name-only", "-z", assignment.base, commit).split("\0").filter(Boolean).sort();
    const dependents = affectedDependents({ manifest: snapshot.manifest, componentId: assignment.componentId });
    const payload = { assignment, receipt, componentId: assignment.componentId, commit, branch: receipt.result.branch,
      changedPaths, verification: assignment.settings.verifyIntegration, findings: receipt.review.findings, dependents,
      approvalId: approval.id, contractFingerprint: contract.fingerprint };
    return { ...payload, head: snapshot.head, token: digest(payload) };
  }
  private applyFollowup<T extends { head: string }>(result: T, acceptanceId?: string) {
    const snapshot = this.snapshot(), approval = currentApproval({ store: this.store, snapshot });
    if (!approval) return result;
    const event = snapshot.records.find(r => r.kind === "event" && r.id === acceptanceId);
    const component = event?.kind === "event" && event.type === "accepted" ? event.componentId : undefined;
    if (acceptanceId && !component || !hasActions((component ? approval.components[component] : approval).instructions?.apply)) return result;
    try {
      const missing = missingCompletions(this.store, snapshot, approval).find(item => item.component === component);
      if (!missing) return result;
      const gate = coordinatedApply(this.store, result.head, approval, component, true);
      return Object.assign(result, { head: this.snapshot().head, lifecycle: gate });
    } catch (error) {
      return Object.assign(result, { lifecycle: { status: "inspect", reason: String(error) } });
    }
  }
  accept(options: MutationIdentity & { submissionId: string; token: string; inputs?: ApprovalInputs }) { return this.applyFollowup(this.instructionOperation(() => this.acceptWithInstructions(options), !!this.store.readRecord({ kind: "event", id: options.id })), options.id); }
  private acceptWithInstructions(options: MutationIdentity & { submissionId: string; token: string; inputs?: ApprovalInputs }) {
    const { version } = this.store.readManifest();
    validateId({ value: options.id, version }); validateId({ value: options.operationId, version });
    const runtime = repository(this.store.root).stateDir, journalPath = coordinationJournalPath({ store: this.store, area: "acceptance", operationId: options.operationId });
    return withCoordinationOperationLease(this.store, "acceptance", options.operationId, () => {
      const transaction = <T>(work: () => T) => storeOperationTransaction(this.store, journalPath, work);
      type Journal = { input: { id: string; operationId: string; submissionId: string; token: string; expectedHead: string; createdAt?: string };
        preview: ReturnType<Coordination["acceptancePreview"]>; createdAt: string; stage: "reserved" | "checking" | "verified" | "failed";
        completed?: boolean; supersedes?: string[]; supersededBy?: string; expectedHead: string; checkIndex: number; running?: number; evidence: VerificationEvidence[]; reason?: string; pendingEvent?: CoordinationEvent };
      const { inputs, ...input } = options;
      const prepared = this.preparedSettings(options.inputs, () => existsSync(journalPath) ? undefined : this.acceptancePreview(options));
      const journal = storeOperationTransaction(this.store, journalPath, predecessors => {
        this.assertPreparedSettings(options.inputs, prepared.observation);
        let journal = existsSync(journalPath) ? json<Journal>(journalPath) : undefined;
        if (journal && digest(journal.input) !== digest(input)) throw new Error("Immutable acceptance operation identity differs");
        const snapshot = this.snapshot();
        if (git(this.store.root, "branch", "--show-current") !== snapshot.manifest.coordinationBranch) throw new Error("Acceptance mutation requires declared coordination branch");
        if (!journal) {
          if (snapshot.head !== options.expectedHead || !clean(this.store.root)) throw new Error("Acceptance requires expected head and clean Store checkout");
          if (snapshot.records.some(record => record.id === options.id && record.kind === "event")) throw new Error("Acceptance identity already exists without coordinator operation evidence");
          const preview = prepared.prepared;
          if (!preview) throw new Error("Acceptance intent changed during preparation; preview again");
          if (!options.token || options.token !== preview.token) throw new Error("Acceptance token is stale; preview again");
          journal = { input, preview, createdAt: options.createdAt ?? new Date().toISOString(), stage: "reserved", expectedHead: options.expectedHead, checkIndex: 0, evidence: [] };
          if (predecessors.length) journal.supersedes = predecessors;
          atomic(journalPath, journal);
          for (const path of predecessors) {
            const prior = json<Journal>(path); prior.supersededBy = journalPath; atomic(path, prior);
          }
        }
        return journal;
      }, prepared.prepared ? { submissionId: options.submissionId, token: options.token, assignmentId: prepared.prepared.assignment.id } : undefined);
      const snapshot = this.snapshot();
      const fresh = () => {
        if (this.snapshot().head !== journal.expectedHead || !clean(this.store.root)) throw new Error("Coordination head or planning bytes changed since acceptance intent; reconcile history");
      };
      const save = () => transaction(() => { fresh(); atomic(journalPath, journal); });
      const assertVerified = () => {
        if (journal!.stage !== "verified" || journal!.running !== undefined ||
            journal!.checkIndex !== (journal!.preview.assignment.settings.setup ?? []).length + journal!.preview.verification.length ||
            journal!.evidence.some(check => check.exitCode !== 0 || !check.evidence?.trim()) ||
            digest(journal!.evidence.map(check => check.command)) !== digest(journal!.preview.verification))
          throw new Error("Coordinator verification evidence is incomplete or failed");
      };
      const portableEvidence = () => {
        const component = `component:${journal!.preview.componentId}`;
        const roots = Object.entries(this.repositories).flatMap(([id, path]) => {
          const repo = repository(path), identity = id === journal!.preview.receipt.repository ? component : `repository:${id}`;
          return [{ path: repo.root, identity }, { path: repo.common, identity: `${identity}:git` }, { path: repo.stateDir, identity: `${identity}:runtime` }];
        });
        roots.push({ path: coordinationRuntimePath({ store: this.store, area: "acceptance-checkouts", operationId: options.operationId, legacyRoot: this.mapped(journal!.preview.receipt.repository) }), identity: component });
        return journal!.evidence.map(evidence => portableVerificationEvidence({ evidence, roots }));
      };
      const savedAcceptance = (record: NonNullable<ReturnType<CoordinationStore["readRecord"]>>) => {
        assertVerified();
        if (record.kind !== "event" || record.type !== "accepted") throw new Error("Immutable coordinator event identity differs");
        const expected = { version: snapshot.manifest.version, kind: "event", featureId: this.store.featureId, id: options.id, operationId: options.operationId,
          createdAt: journal!.createdAt, sequence: record.sequence, type: "accepted", componentId: journal!.preview.componentId,
          assignmentId: journal!.preview.assignment.id, submissionId: options.submissionId, commit: journal!.preview.commit, verification: record.verification };
        if (digest(record) !== digest(expected) || (options.createdAt !== undefined && record.createdAt !== options.createdAt) ||
            journal!.preview.token !== options.token || journal!.preview.receipt.id !== options.submissionId ||
            journal!.preview.receipt.assignmentId !== journal!.preview.assignment.id ||
            journal!.preview.assignment.componentId !== journal!.preview.componentId || journal!.preview.receipt.result?.commit !== journal!.preview.commit)
          throw new Error("Immutable coordinator event identity differs");
        // Existing immutable events may predate output normalization. Accept only the exact
        // raw journal evidence or its current portable representation, without rewriting either.
        if (digest(record.verification) !== digest(journal!.evidence) && digest(record.verification) !== digest(portableEvidence()))
          throw new Error("Immutable coordinator verification evidence differs");
        return record;
      };
      transaction(() => {
        if (journal.pendingEvent) {
          const pending = journal.pendingEvent;
          if (pending.id === options.id) savedAcceptance(pending);
          else {
            const phase = pending.id === `${options.id}-started` ? "started" : pending.id === `${options.id}-finished` ? "finished" : undefined;
            const expected = { version: snapshot.manifest.version, kind: "event", featureId: this.store.featureId, id: `${options.id}-${phase}`,
              operationId: `${options.operationId}-${phase}`, createdAt: journal.createdAt, sequence: pending.sequence,
              type: `operation-${phase}`, targetOperationId: options.operationId, action: "acceptance", snapshotToken: options.token };
            if (!phase || digest(pending) !== digest(expected) || (options.createdAt !== undefined && pending.createdAt !== options.createdAt))
              throw new Error("Immutable coordinator event identity differs");
          }
          const recovered = this.store.writeRecord({ record: journal.pendingEvent, expectedHead: journal.expectedHead });
          journal.expectedHead = recovered.head; delete journal.pendingEvent; atomic(journalPath, journal);
        }
        if (this.snapshot().head !== journal.expectedHead) throw new Error("Coordination head changed since acceptance intent; reconcile history");
      });
      const sequence = () => Math.max(0, ...this.snapshot().records.filter((record): record is CoordinationEvent => record.kind === "event").map(record => record.sequence)) + 1;
      const event = (id: string, operationId: string, payload: object) => ({ version: snapshot.manifest.version, kind: "event", featureId: this.store.featureId,
        id, operationId, createdAt: journal!.createdAt, sequence: sequence(), ...payload }) as CoordinationEvent;
      const write = (record: CoordinationEvent) => transaction(() => {
        fresh();
        const existing = this.store.readRecord({ kind: "event", id: record.id });
        if (existing && (existing.kind !== "event" || existing.operationId !== record.operationId ||
            digest({ ...existing, sequence: 0 }) !== digest({ ...record, sequence: 0 }))) throw new Error("Immutable coordinator event identity differs");
        if (existing) return { path: `${this.store.directory}/events/${record.id}.json`, created: false, head: journal!.expectedHead, operationId: record.operationId };
        journal!.pendingEvent = record; atomic(journalPath, journal);
        const result = this.store.writeRecord({ record, expectedHead: journal!.expectedHead });
        journal!.expectedHead = result.head; delete journal!.pendingEvent; atomic(journalPath, journal); return result;
      });
      write(event(`${options.id}-started`, `${options.operationId}-started`, { type: "operation-started", targetOperationId: options.operationId, action: "acceptance", snapshotToken: options.token }));
      const accepted = this.store.readRecord({ kind: "event", id: options.id });
      if (accepted) {
        if (journal.stage !== "verified") throw new Error("Recorded acceptance lacks verified coordinator journal");
      } else {
        if (journal.stage === "failed") throw new Error(journal.reason ?? "Acceptance checks failed; use a new reviewed operation");
        if (journal.running !== undefined) throw new Error("Interrupted acceptance check has ambiguous side effects; inspect coordinator checkout and reconcile with a new operation");
        if (this.acceptancePreview(options).token !== journal.preview.token) throw new Error("Acceptance inputs drifted since durable intent");
        const root = this.mapped(journal.preview.receipt.repository), path = coordinationRuntimePath({ store: this.store, area: "acceptance-checkouts", operationId: options.operationId, legacyRoot: root });
        if (journal.stage !== "verified") {
          exactCheckout({ root, commit: journal.preview.commit, path });
          const setup = journal.preview.assignment.settings.setup ?? [], commands = [...setup, ...journal.preview.verification];
          journal.stage = "checking"; save();
          for (let index = journal.checkIndex; index < commands.length; index++) {
            journal.running = index; save();
            const evidence = verificationCommand({ root: path, commit: journal.preview.commit, command: commands[index] });
            journal.checkIndex = index + 1; delete journal.running;
            if (index >= setup.length) journal.evidence.push(evidence);
            if (evidence.exitCode !== 0) { journal.stage = "failed"; journal.reason = `Required acceptance command failed: ${commands[index].join(" ")}`; save(); throw new Error(journal.reason); }
            save();
          }
          journal.stage = "verified"; save();
        }
        removeExactCheckout({ root, path });
        if (this.acceptancePreview(options).token !== journal.preview.token) throw new Error("Acceptance inputs drifted during checks");
      }
      assertVerified();
      const result = write(accepted ? savedAcceptance(accepted) : event(options.id, options.operationId, { type: "accepted", componentId: journal.preview.componentId,
        assignmentId: journal.preview.assignment.id, submissionId: options.submissionId, commit: journal.preview.commit,
        verification: portableEvidence() }));
      const finished = write(event(`${options.id}-finished`, `${options.operationId}-finished`, { type: "operation-finished", targetOperationId: options.operationId, action: "acceptance", snapshotToken: options.token }));
      journal.completed = true; save();
      return { ...result, head: finished.head };
    });
  }
  reviewPreview(options: { stage: ReviewStage; inputs?: ApprovalInputs }): TupleReviewPreview {
    if (!["combined", "final"].includes(options.stage)) throw new Error("Review stage requires combined or final");
    const snapshot = this.snapshot(), status = this.status(), approval = currentApproval({ store: this.store, snapshot });
    if (!approval || status.phase === "awaiting-approval") throw new Error(status.blocker ?? "Current approval is required before tuple review");
    this.assertInstructionFreshness(approval);
    const contract = this.freshContract(approval, options.inputs);
    if (contract.fingerprint !== approval.contract.fingerprint) throw new Error("Approved contract/reference context drifted; renew approval");
    const tuple: Record<string, string> = {}, components: TupleReviewPreview["components"] = {};
    const milestones: Record<string, string> = {};
    for (const id of Object.keys(snapshot.manifest.components).sort()) {
      const component = status.components[id], commit = options.stage === "combined" ? component.acceptedCommit : component.deliveryCommit;
      if (!commit || component.dependencyStale || component.requiresReapproval) throw new Error(`Every component must be ${options.stage === "combined" ? "accepted" : "merged"} before tuple review: ${id}`);
      const acceptance = snapshot.records.filter((record): record is Extract<CoordinationEvent, { type: "accepted" }> => record.kind === "event" && record.type === "accepted" && record.componentId === id && record.commit === component.acceptedCommit).sort((a, b) => b.sequence - a.sequence)[0];
      const assignment = snapshot.records.find((record): record is AssignmentRecord => record.kind === "assignment" && record.id === acceptance?.assignmentId);
      if (!assignment || assignment.approvalId !== approval.id) throw new Error(`Component ${id} acceptance approval is stale; renew acceptance under current approval`);
      const root = this.mapped(assignment.repository);
      if (attempt(() => git(root, "rev-parse", `${commit}^{commit}`)) !== commit) throw new Error(`Tuple commit ${commit} unavailable in ${assignment.repository}; retrieve explicitly`);
      const receipt = snapshot.records.find((record): record is SubmissionRecord => record.kind === "submission" && record.id === acceptance.submissionId);
      if (assignment.version === 2 && !receipt) throw new Error("Store tuple requires accepted task evidence");
      const plan = assignment.version === 2 ? this.storeSubmissionPlan(assignment, receipt!, root) : committedPlan({ root, change: assignment.change, commit });
      if (assignment.version === 2) assertStoreCodeTree(root, commit);
      if (plan.fingerprint !== approval.components[id].planFingerprint || (assignment.version === 1 && !plan.tasks.every(task => task.completed))) throw new Error(`Tuple component ${id} planning/completion drifted`);
      tuple[id] = commit;
      components[id] = { repository: assignment.repository, change: assignment.change, assignmentId: assignment.id, owner: assignment.owner, setup: assignment.settings.setup ?? [] };
      const merge = snapshot.records.filter((record): record is Extract<CoordinationEvent, { type: "merged" }> => record.kind === "event" && record.type === "merged" && record.componentId === id && record.deliveryCommit === commit).sort((a, b) => b.sequence - a.sequence)[0];
      milestones[id] = options.stage === "combined" ? acceptance.id : merge?.id ?? "";
    }
    const payload = { stage: options.stage, tuple, approvalId: approval.id, contractFingerprint: contract.fingerprint, components, verification: approval.verification };
    return { ...payload, head: snapshot.head, token: digest({ ...payload, milestones }) };
  }
  recordReview(options: TupleReviewMutation & { inputs?: ApprovalInputs }) {
    const replay = !!this.store.readRecord({ kind: "event", id: options.id });
    if (!replay) this.requireRunnerClear(options.expectedHead);
    const result = this.applyFollowup(this.instructionOperation(() => this.recordReviewWithInstructions(options), replay));
    return replay ? result : this.runnerFollowup(result);
  }
  private recordReviewWithInstructions(options: TupleReviewMutation & { inputs?: ApprovalInputs }) {
    const { inputs, ...input } = options;
    const roots = Object.fromEntries(Object.entries(this.snapshot().manifest.components).map(([id, component]) => [id, this.mapped(component.repository)]));
    return recordTupleReview({ store: this.store, input, roots, preview: () => this.reviewPreview({ stage: input.stage, inputs }) });
  }
  mergePreview(options: MergeInput) {
    const current = this.snapshot(), approved = currentApproval({ store: this.store, snapshot: current });
    if (approved) this.assertInstructionFreshness(approved);
    const snapshot = this.snapshot(), status = this.status(), definition = snapshot.manifest.components[options.componentId];
    if (!definition) throw new Error("Unknown merge component");
    const root = this.mapped(definition.repository);
    const preview = deliveryEvidence({ snapshot, status, input: options, root });
    if (preview.assignment.version === 2) {
      if (!preview.receipt) throw new Error("Store delivery requires accepted task evidence");
      this.storeSubmissionPlan(preview.assignment, preview.receipt, root);
    }
    deliveredPlan({ root, preview });
    return preview;
  }
  deliveryAcceptancePreview(options: MergeInput) { return this.mergePreview(options); }
  acceptDelivery(options: MutationIdentity & MergeInput & { token: string; review: DeliveredReview }) { return this.instructionOperation(() => this.acceptDeliveryWithInstructions(options), !!this.store.readRecord({ kind: "event", id: options.id })); }
  private acceptDeliveryWithInstructions(options: MutationIdentity & MergeInput & { token: string; review: DeliveredReview }) {
    const definition = this.snapshot().manifest.components[options.componentId];
    if (!definition) throw new Error("Unknown delivery component");
    return acceptDeliveredSnapshot({ store: this.store, root: this.mapped(definition.repository), input: options, preview: () => this.deliveryAcceptancePreview(options) });
  }
  recordMerge(options: MutationIdentity & MergeInput & { token: string }) {
    const replay = !!this.store.readRecord({ kind: "event", id: options.id });
    if (!replay) this.requireRunnerClear(options.expectedHead);
    const result = this.applyFollowup(this.instructionOperation(() => this.recordMergeWithInstructions(options), replay));
    return replay ? result : this.runnerFollowup(result);
  }
  private recordMergeWithInstructions(options: MutationIdentity & MergeInput & { token: string }) {
    return coordinationOperation({ store: this.store, input: options, action: "merge", initialize: () => {
      const preview = this.mergePreview(options);
      if (preview.token !== options.token) throw new Error("Merge evidence token is stale");
      if (preview.mismatches.length) {
        const accepted = this.snapshot().records.find((r): r is Extract<CoordinationEvent, { type: "delivery-accepted" }> => r.kind === "event" && r.type === "delivery-accepted" && r.componentId === options.componentId && r.acceptanceId === preview.acceptanceId && r.deliveryCommit === options.deliveryCommit && r.snapshotToken === preview.token);
        if (!accepted || accepted.findings.some(finding => ["correctness", "security", "spec", "verification"].includes(finding.category)) || accepted.verification.some(check => check.exitCode !== 0) || digest(accepted.verification.map(check => check.command)) !== digest(preview.assignment.settings.verifyIntegration)) throw new Error("Changed delivered snapshot requires fresh exact review and independent delivered acceptance");
      }
      return preview;
    }, execute: ({ journal, write }) => {
      if (!this.store.readRecord({ kind: "event", id: options.id }) && this.mergePreview(options).token !== journal.data.token) throw new Error("Merge evidence changed since durable intent");
      return write({ id: options.id, operationId: options.operationId, payload: { type: "merged", ...journal.data.payload } });
    } });
  }
  completionPreview(options: { archive?: ArchiveScope } = {}) {
    const preview = this.reviewPreview({ stage: "final" }), status = this.status(), snapshot = this.snapshot();
    if (!["awaiting-final-approval", "completed"].includes(status.phase)) throw new Error("Latest final merged tuple checks/review must pass before completion");
    const review = snapshot.records.filter((r): r is Extract<CoordinationEvent, { type: "reviewed" }> => r.kind === "event" && r.type === "reviewed" && r.stage === "final" && r.snapshotToken === preview.token).sort((a, b) => b.sequence - a.sequence)[0];
    if (!review || review.findings.some(f => ["correctness", "security", "spec", "verification"].includes(f.category))) throw new Error("Latest exact final review required");
    const archive = options.archive ? this.archiveInputs({ scope: options.archive, tuple: preview.tuple, reviewEventId: review.id }) : undefined;
    const payload = { tuple: preview.tuple, reviewEventId: review.id, approvalId: preview.approvalId, reviewToken: preview.token, ...(archive ? { archive: archive.scope, archiveToken: archive.token, archiveBases: this.archiveBases(archive) } : {}) };
    return { ...payload, token: digest(payload), head: snapshot.head };
  }
  complete(options: MutationIdentity & { token: string; approvedBy: string; archive?: ArchiveScope }) {
    const replay = !!this.store.readRecord({ kind: "event", id: options.id });
    if (!replay) this.requireRunnerClear(options.expectedHead);
    const result = this.instructionOperation(() => this.completeWithInstructions(options), replay);
    return result;
  }
  private completeWithInstructions(options: MutationIdentity & { token: string; approvedBy: string; archive?: ArchiveScope }) {
    if (!this.store.readRecord({ kind: "event", id: options.id })) this.completionPreview(options);
    const result = this.completeCore(options);
    return { ...result, summary: safeSharedSummary(this.store.root, this.store.featureId, this.repositories) };
  }
  private completeCore(options: MutationIdentity & { token: string; approvedBy: string; archive?: ArchiveScope }) {
    label(options.approvedBy, "explicit completion consent");
    return coordinationOperation({ store: this.store, input: options, action: "completion", initialize: () => {
      const preview = this.completionPreview(options);
      if (preview.token !== options.token) throw new Error("Final completion token is stale; inspect current merged tuple/review");
      return preview;
    }, execute: ({ journal, write }) => {
      if (!this.store.readRecord({ kind: "event", id: options.id }) && this.completionPreview(options).token !== journal.data.token) throw new Error("Final tuple/review changed since completion intent");
      return write({ id: options.id, operationId: options.operationId, payload: { type: "completed", tuple: journal.data.tuple, reviewEventId: journal.data.reviewEventId, consent: { token: options.token, approvedBy: options.approvedBy }, ...(journal.data.archive ? { archive: journal.data.archive, archiveToken: journal.data.archiveToken, archiveBases: journal.data.archiveBases } : {}) } });
    } });
  }
  private completedEvent() {
    if (this.status().phase !== "completed") throw new Error("Delivery completion and final approval required before archive actions");
    const snapshot = this.snapshot();
    const event = snapshot.records.filter((r): r is Extract<CoordinationEvent, { type: "completed" }> => r.kind === "event" && r.type === "completed").sort((a, b) => b.sequence - a.sequence)[0];
    if (!event) throw new Error("Completed feature record required");
    return event;
  }
  private archiveBases(preview: ArchivePreview): ArchiveBases {
    if (this.snapshot().manifest.version === 2) return { components: {}, store: Object.values(preview.targets)[0].base };
    return { components: Object.fromEntries(Object.values(preview.targets).filter(target => target.componentId).map(target => [target.componentId!, target.base])), ...(preview.targets._store ? { store: preview.targets._store.base } : {}) };
  }
  private archiveInputs(options: { scope: ArchiveScope; tuple: Record<string, string>; reviewEventId: string }): ArchivePreview {
    const snapshot = this.snapshot(), approval = currentApproval({ store: this.store, snapshot });
    const storeMode = snapshot.manifest.version === 2;
    if (!approval || this.status().phase === "awaiting-approval") throw new Error("Current approved archive inputs required");
    const scope = normalizeArchiveScope({ scope: options.scope, componentIds: Object.keys(snapshot.manifest.components), version: snapshot.manifest.version });
    if (storeMode && scope.storeDeliveryBranch !== snapshot.manifest.coordinationBranch) throw new Error("Store archive delivery requires the declared coordination branch");
    const completed = snapshot.records.filter((r): r is Extract<CoordinationEvent, { type: "completed" }> => r.kind === "event" && r.type === "completed" && r.reviewEventId === options.reviewEventId && digest(r.tuple) === digest(options.tuple)).sort((a, b) => b.sequence - a.sequence)[0];
    const scopeApproval = snapshot.records.filter((r): r is Extract<CoordinationEvent, { type: "archive-approved" }> => r.kind === "event" && r.type === "archive-approved" && r.completionEventId === completed?.id && digest(r.scope) === digest(scope)).sort((a, b) => b.sequence - a.sequence)[0];
    const bases = scopeApproval?.bases ?? (completed?.archive && digest(completed.archive) === digest(scope) ? completed.archiveBases : undefined);
    const targets: ArchivePreview["targets"] = {};
    for (const id of scope.componentIds) {
      const component = snapshot.manifest.components[id], root = this.mapped(storeMode ? approval.contract.repository : component.repository);
      const openspecRoot = snapshot.manifest.version === 2 ? snapshot.manifest.components[id].planning.openspecRoot : "openspec";
      const target = archiveTarget({ root, repository: storeMode ? approval.contract.repository : component.repository, change: component.change,
        branch: storeMode ? scope.storeDeliveryBranch! : component.deliveryBranch, componentId: id, ...(approval.components[id].instructions ? { instructionDigest: approval.components[id].instructions.digest } : {}),
        ...(storeMode ? { openspecRoot, pinnedBase: bases?.store } : { deliveredCommit: options.tuple[id], pinnedBase: bases?.components[id] }) });
      const branchHead = git(root, "rev-parse", `refs/heads/${target.branch}^{commit}`);
      if ((storeMode ? bases?.store : bases?.components[id]) && changedPaths({ root, base: target.base, commit: branchHead }).some(path => path.startsWith(`${openspecRoot}/`) && pathState({ root, commit: target.base, path }) !== pathState({ root, commit: branchHead, path }))) throw new Error("Approved archive component scope drifted on canonical branch");
      const plan = storeMode ? loadSourcePlan(readStorePlanRevision({ storeRoot: root, source: approval.components[id].planningSource!, revision: target.base })) : committedPlan({ root, change: component.change, commit: target.base });
      if (plan.fingerprint !== approval.components[id].planFingerprint || !plan.tasks.every(task => task.completed)) throw new Error("Post-merge archive component planning inputs changed");
      targets[id] = target;
    }
    if (scope.includeStore) {
      const root = this.mapped(approval.contract.repository);
      const openspecRoot = storeArchiveRoot(approval.contract, snapshot.manifest.sharedChange);
      const file = approval.contract.files.find(file => file.path === archivePaths(openspecRoot, snapshot.manifest.sharedChange).tasks)!;
      const tasksContent = committedBlob({ root, object: git(root, "rev-parse", `${snapshot.head}:${file.path}`) }).toString("utf8");
      const target = archiveTarget({ root, repository: approval.contract.repository, change: snapshot.manifest.sharedChange, branch: scope.storeDeliveryBranch!, tasksContent, ...(approval.instructions ? { instructionDigest: approval.instructions.digest } : {}), pinnedBase: bases?.store, ...(openspecRoot !== "openspec" ? { openspecRoot } : {}) });
      const branchHead = git(root, "rev-parse", `refs/heads/${target.branch}^{commit}`);
      if (bases?.store && changedPaths({ root, base: target.base, commit: branchHead }).some(path => path !== file.path && (storeMode ? path.startsWith(`${openspecRoot}/`) : !path.startsWith(`${this.store.directory}/`)))) throw new Error("Store archive base may advance only across coordination records and approved task milestones");
      const canonical = repinContext({ root, context: approval.contract, revision: branchHead });
      if (canonical.fingerprint !== approval.contract.fingerprint) throw new Error("Store canonical archive inputs differ from approved contract");
      targets._store = target;
    }
    const payload = { scope, tuple: options.tuple, reviewEventId: options.reviewEventId, targets };
    return { ...payload, head: snapshot.head, token: digest({ ...payload, approvalId: approval.id, contractFingerprint: approval.contract.fingerprint }) };
  }
  archivePreview(options: { scope: ArchiveScope }) {
    const current = this.snapshot();
    const approved = currentApproval({ store: this.store, snapshot: current });
    if (approved) this.assertInstructionFreshness(approved);
    const completed = this.completedEvent();
    return this.archiveInputs({ scope: options.scope, tuple: completed.tuple, reviewEventId: completed.reviewEventId });
  }
  approveArchive(options: MutationIdentity & { scope: ArchiveScope; token: string; approvedBy: string }) {
    const replay = !!this.store.readRecord({ kind: "event", id: options.id });
    if (!replay) this.requireRunnerClear(options.expectedHead);
    const result = this.instructionOperation(() => this.approveArchiveWithInstructions(options), replay);
    return result;
  }
  private approveArchiveWithInstructions(options: MutationIdentity & { scope: ArchiveScope; token: string; approvedBy: string }) {
    if (!this.store.readRecord({ kind: "event", id: options.id })) this.archivePreview(options);
    label(options.approvedBy, "explicit archive consent");
    return coordinationOperation({ store: this.store, input: options, action: "archive-approval", initialize: () => {
      const preview = this.archivePreview(options);
      if (preview.token !== options.token) throw new Error("Archive scope token is stale");
      return { preview, completionEventId: this.completedEvent().id };
    }, execute: ({ journal, write }) => write({ id: options.id, operationId: options.operationId, payload: { type: "archive-approved", scope: journal.data.preview.scope, bases: this.archiveBases(journal.data.preview), completionEventId: journal.data.completionEventId, snapshotToken: journal.data.preview.token, consent: { token: options.token, approvedBy: options.approvedBy } } }) });
  }
  prepareArchive(options: MutationIdentity & { scope: ArchiveScope; token: string }) { return this.instructionOperation(() => this.prepareArchiveWithInstructions(options), !!(() => { const path = coordinationJournalPath({ store: this.store, area: "archive", operationId: options.operationId }); return existsSync(path) && JSON.parse(readFileSync(path, "utf8")).completed; })()); }
  private prepareArchiveWithInstructions(options: MutationIdentity & { scope: ArchiveScope; token: string }) {
    if (!existsSync(coordinationJournalPath({ store: this.store, area: "archive", operationId: options.operationId }))) this.archivePreview(options);
    const completed = this.completedEvent(), manifest = this.snapshot().manifest, approval = currentApproval({ store: this.store, snapshot: this.snapshot() })!;
    const roots = Object.fromEntries(Object.entries(manifest.components).map(([id, component]) => [id, this.mapped(manifest.version === 2 ? approval.contract.repository : component.repository)]));
    roots._store = this.mapped(approval.contract.repository);
    return prepareApprovedArchive({ store: this.store, input: options, roots, repositories: this.repositories, execute: this.execute, instructions: target => target.componentId ? approval.components[target.componentId].instructions : approval.instructions, completionEventId: completed.id, preview: () => this.archivePreview(options), authorized: preview => {
      if (completed.archiveToken === preview.token && digest(completed.archive) === digest(preview.scope)) return true;
      return this.snapshot().records.some(r => r.kind === "event" && r.type === "archive-approved" && r.completionEventId === completed.id && r.snapshotToken === preview.token && r.consent.token === preview.token && digest(r.scope) === digest(preview.scope));
    } });
  }
  inspectArchivePreparation(options: { operationId: string }) { return inspectArchivePreparation({ store: this.store, ...options }); }
  recoverArchivePreparation(options: { operationId: string; targetId: string; attestedBy: string }) { return recoverArchivePreparation({ store: this.store, ...options }); }
  archiveDeliveryPreview(options: { preparedEventId: string; deliveryCommit: string }) {
    const prepared = this.snapshot().records.find((r): r is Extract<CoordinationEvent, { type: "archive-prepared" | "archive-delivered" }> => r.kind === "event" && r.type === "archive-prepared" && r.id === options.preparedEventId);
    if (!prepared) throw new Error("Prepared archive event required");
    const manifest = this.snapshot().manifest, approval = currentApproval({ store: this.store, snapshot: this.snapshot() })!;
    const root = this.mapped(manifest.version === 2 || !prepared.componentId ? approval.contract.repository : manifest.components[prepared.componentId].repository);
    return archiveDeliveryEvidence({ store: this.store, root, ...options });
  }
  recordArchiveDelivery(options: MutationIdentity & { preparedEventId: string; deliveryCommit: string; token: string }) {
    return coordinationOperation({ store: this.store, input: options, action: "archive-delivery", initialize: () => {
      this.completedEvent();
      const preview = this.archiveDeliveryPreview(options);
      if (preview.token !== options.token) throw new Error("Canonical archive delivery token is stale");
      return preview;
    }, execute: ({ journal, write }) => {
      if (!this.store.readRecord({ kind: "event", id: options.id }) && this.archiveDeliveryPreview(options).token !== journal.data.token) throw new Error("Canonical archive delivery evidence changed since durable intent");
      return write({ id: options.id, operationId: options.operationId, payload: journal.data.payload });
    } });
  }
  revoke(options: MutationIdentity & { assignmentId: string; reason: string }) {
    label(options.reason, "revocation reason");
    const existing = this.store.readRecord({ kind: "event", id: options.id });
    if (existing) {
      if (existing.kind !== "event" || existing.type !== "revoked" || existing.assignmentId !== options.assignmentId ||
          existing.reason !== options.reason || existing.operationId !== options.operationId ||
          (options.createdAt !== undefined && existing.createdAt !== options.createdAt)) throw new Error("Immutable revocation identity differs");
      return this.store.writeRecord({ record: existing, expectedHead: options.expectedHead });
    }
    const snapshot = this.snapshot(), assignment = snapshot.records.find((r): r is AssignmentRecord => r.kind === "assignment" && r.id === options.assignmentId);
    if (!assignment) throw new Error("Unknown assignment");
    const sequence = Math.max(0, ...snapshot.records.filter((r): r is CoordinationEvent => r.kind === "event").map(event => event.sequence)) + 1;
    const record: CoordinationEvent = { ...this.identity(options), kind: "event", type: "revoked", sequence, componentId: assignment.componentId, assignmentId: assignment.id, reason: options.reason };
    return this.store.writeRecord({ record, expectedHead: options.expectedHead });
  }
}
