import { scenarioIndex, projectCoverage, buildScenarioIndex } from "./scenario-coverage.js";
import type { VerificationRun } from "./verification-runs.js";
import { scopeOf, readRun, runHistory } from "./verification-runs.js";
import { parseSpecification } from "./specification.js";
import { gitRaw } from "./system.js";
import { CoordinationStore, stableDigest, type CoordinationEvent, type SubmissionRecord } from "./coordination-state.js";
import { readFeature } from "./feature-state.js";
import { hashParts, replayFacts, type Fact, type Queue } from "./lifecycle-actions.js";
import { histories, localOwner } from "./lifecycle-journal.js";
import type { InstructionSnapshot } from "./openspec-snapshot.js";
import { Runner } from "./runner.js";
import { integrationCommit } from "./summary-evidence.js";
import { resolveSummary } from "./summary-service.js";
import type { SummaryEvidence, SummaryFact, SummaryReference, SummaryRequest, SummarySubject } from "./summary-types.js";
import { git } from "./system.js";

export interface DeliveryReport {
  version: 1;
  summaryDigest: string;
  digest: string;
  subject: SummarySubject;
  rows: { section: string; claim: string; authority: SummaryFact["authority"]; refs: string[] }[];
  references: SummaryReference[];
  gaps: string[];
}

type Authority = SummaryFact["authority"];
type Artifact = { content: string; path: string; repository: string; commit: string };
const token = (value: string) => /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,159}$/.test(value) ? value : hashParts(value);
const sha = (value?: string): value is string => !!value && /^[a-f0-9]{40,64}$/.test(value);
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function deliveryReportDigest(report: Omit<DeliveryReport, "digest">) {
  const { version, subject, summaryDigest, rows, references, gaps } = report;
  const ids = new Set(references.map(r => r.id));
  if (ids.size !== references.length) throw new Error("Duplicate delivery reference");
  if (rows.some(r => !r.refs.length || r.refs.some(id => !ids.has(id)))) throw new Error("Unknown delivery reference");
  const ordered = rows.map(({ section, claim, authority, refs }) => ({ section, claim, authority, refs: [...refs].sort() }))
    .sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b)));
  return stableDigest({ value: { version, subject, summaryDigest, rows: ordered,
    references: [...references].sort((a, b) => compare(a.id, b.id)), gaps: [...gaps].sort() } });
}

class Projection {
  rows: DeliveryReport["rows"] = [];
  references = new Map<string, SummaryReference>();
  gaps = new Set<string>();
  hasCheckResult = false;

  ref(id: string, repository: string, commit?: string, recordId?: string, path?: string) {
    const ref: SummaryReference = { id, repository: token(repository) };
    if (sha(commit)) ref.commit = commit;
    if (recordId) ref.recordId = token(recordId);
    if (path) ref.path = path;
    const prior = this.references.get(id);
    if (prior && JSON.stringify(prior) !== JSON.stringify(ref)) throw new Error("Conflicting delivery reference");
    this.references.set(id, ref);
    return id;
  }

  add(section: string, claim: string, authority: Authority, ...refs: string[]) {
    this.rows.push({ section, claim, authority, refs: [...new Set(refs)].sort() });
  }

  policy(snapshot: InstructionSnapshot | undefined, authority: Authority, ref: string) {
    if (!snapshot) this.gaps.add("Historical instruction policy and preset revision unavailable.");
    else {
      this.add("approved inputs", "Instruction snapshot " + snapshot.digest, authority, ref);
      if (snapshot.preset) this.add("approved inputs", "Preset " + (snapshot.preset.sha ?? snapshot.preset.contentDigest), authority, ref);
    }
  }

  actions(queue: Queue, authority: Authority, refs: string[]) {
    for (const { key, state } of queue.actions) {
      const id = hashParts(key.scope, key.operationId, key.hook, key.index, key.digest);
      const ref = this.ref("action:" + id, authority === "store-record" ? "store" : "implementation", undefined, queue.operationId);
      this.add("actions", "Action " + state, authority, ref, ...refs);
      if (!["done", "declined", "skipped"].includes(state)) this.add("risks", "Unresolved action " + state, authority, ref);
    }
  }

  coverage(index: ReturnType<typeof buildScenarioIndex>, target: string, head: string, result: string, tasks: Map<string,string>, run?: VerificationRun, task?: string) {
    for (const gap of index.gaps) this.gaps.add(gap);
    const rows = index.rows.filter(r => !task || r.tasks.includes(task));
    for (const [i,v] of projectCoverage(rows, head, run).entries()) {
      const link = rows[i];
      const ref = this.ref("scenario:" + v.id + ":" + v.line, "planning", undefined, undefined,
        v.path.split("/").every(p => token(p) === p) ? v.path : undefined);
      const checks = run?.observations.map(o => "check:" + run.id + ":" + o.ordinal) ?? [];
      const work: string[] = [];
      for (const id of link.tasks.filter(id => !task || task === id)) {
        const integrated = tasks.get(id);
        if (integrated) work.push(integrated);
        else this.gaps.add("Missing integration link for task " + token(id) + " " + ref);
      }
      this.add("scenarios", "Target " + target + " · " + v.mapping + " · " + v.freshness + " · " + v.outcome,
        run ? "runner-record" : "planning", result, ref, ...work, ...checks);
      if (v.outcome !== "passed") this.gaps.add(target + " " + ref + " " + v.mapping + " " + v.freshness + " " + v.outcome);
      if (!link.tasks.length) this.gaps.add("Unassigned " + ref);
      for (const key of link.tests) {
        const matches = run?.observations.flatMap(o => (o.named?.cases ?? []).filter(c => c.key === key)
          .map(c => ({ ref: checks[o.ordinal - 1], outcome: c.outcome }))) ?? [];
        const outcome = matches.length > 1 ? "ambiguous" : matches[0]?.outcome ?? "missing";
        this.add("scenario tests", target + " test " + key + " " + outcome,
          matches.length ? "runner-record" : "planning", ref, result, ...matches.map(m => m.ref));
      }
    }
  }

  requirements(files: Artifact[], tasks: Map<string, string>, scope = "") {
    const linked = new Set<string>();
    const requirements = new Set<string>();
    for (const file of files) {
      if (!/(^|\/)spec\.md$/.test(file.path)) continue;
      const path = file.path;
      if (!path.split("/").every(p => token(p) === p)) {
        this.gaps.add("Nonportable specification path omitted.");
        continue;
      }
      for (const req of parseSpecification(file.content).requirements) {
        const requirement = this.ref("requirement:" + scope + path + ":" + req.line, file.repository, file.commit, undefined, path);
        requirements.add(requirement);
        this.add("scope", "Requirement at line " + req.line, "planning", requirement);
        for (const task of new Set([...req.tasks, ...req.scenarios.flatMap(s => s.tasks)])) {
          const work = tasks.get(task);
          if (!work) continue;
          linked.add(requirement);
          this.add("requirement links", "Explicit task " + task, "planning", requirement, work);
        }
      }
    }
    if (!requirements.size) this.gaps.add(scope + "Requirements unavailable or unlinked.");
    const missing = [...requirements].filter(id => !linked.has(id));
    if (missing.length) this.gaps.add(scope + missing.length + " unlinked requirement(s) · " + missing.join(", "));
  }

  receipt(record: SubmissionRecord, ref: string, authority: Authority) {
    const tasks = new Map<string, string>();
    this.hasCheckResult ||= record.verification.length > 0;
    for (const [index, check] of record.verification.entries())
      this.add("checks", "Submission check " + (index + 1) + " exit " + check.exitCode, authority, ref);
    if (record.review) this.add("review and repair", "Submission review, findings " + record.review.findings.length, authority, ref);
    for (const task of record.tasks) {
      if (!task.completed) continue;
      const id = token(task.id);
      if (!("evidence" in task)) {
        this.add("scope", "Receipt lists completed task " + id, authority, ref);
        this.gaps.add("Legacy receipt lacks task integration evidence.");
      } else if (task.evidence.kind === "baseline") {
        this.add("scope", "Baseline task " + id, authority, ref);
      } else {
        const work = this.ref("integration:" + token(record.id) + ":" + id, record.repository, task.evidence.integrationCommit, task.evidence.attemptId);
        this.add("integrated work", "Task " + id, authority, ref, work);
        tasks.set(task.id, work);
      }
    }
    return tasks;
  }
}

function local(p: Projection, request: Extract<SummaryRequest, { change: string }>, evidence: SummaryEvidence, receipt?: SubmissionRecord) {
  const runner = new Runner(request.cwd, undefined, request.execution);
  const feature = readFeature(runner.repo.stateDir, request.change);
  const { source, subject } = evidence;
  const result = p.ref("result", source.repository, source.result, source.result);
  p.add("scope", evidence.lifecycle, "runner-record", result);
  const tasks = new Map<string, string>();
  if (subject.kind === "component") {
    if (!receipt || receipt.result?.commit !== source.result || !evidence.references.some(r => r.recordId === receipt.id)) throw new Error("Stale component receipt");
    const ref = p.ref("receipt:" + token(receipt.id), receipt.repository, source.result, receipt.id);
    p.add("delivery", "Component handoff ready. Coordinator acceptance and delivery remain separate.", "runner-record", ref);
    for (const [task, work] of p.receipt(receipt, ref, "runner-record")) tasks.set(task, work);
  } else p.add("delivery", "Local completion only. Publication is unverified.", "runner-record", result);

  const state = runner.read(request.change);
  const plan = request.execution?.planningSource;
  const files: Artifact[] = [];
  if (plan?.kind === "store") {
    for (const file of plan.files) files.push({ ...file, repository: plan.repository, commit: plan.revision });
  } else for (const ref of evidence.references) {
    if (!ref.path?.endsWith("/spec.md") || !sha(ref.commit)) continue;
    try { files.push({ path: ref.path, commit: ref.commit, repository: ref.repository,
      content: gitRaw(runner.repo.root, "show", ref.commit + ":" + ref.path) }); }
    catch { p.gaps.add("Committed specification unavailable."); }
  }
  if (!state || subject.kind === "component" && state.head !== source.result) {
    p.gaps.add("Local history and policy unavailable.");
    p.requirements(files, tasks);
    return;
  }
  if (!request.task) {
    const approval = feature?.approval;
    const input = approval ? p.ref("approval", "implementation", approval.base, approval.token) : result;
    if (approval) p.add("approved inputs", "Approved plan " + token(approval.fingerprint), "runner-record", input);
    p.policy(approval ? approval.instructions : state.instructions, "runner-record", input);
    for (const task of state.baseline) p.add("scope", "Baseline task " + token(task), "runner-record", p.ref("base", "implementation", state.integration.base, state.integration.base));
    for (const item of feature?.approval?.satisfiedTasks ?? []) p.add("scope", "Already satisfied task " + token(item.task), "runner-record",
      p.ref("acceptance:" + token(item.acceptanceId), "implementation", item.commit, item.acceptanceId));
    if (subject.kind !== "component") {
      try { for (const { queue } of histories(localOwner(request.cwd, request.change))) p.actions(queue, "runner-record", []); }
      catch { p.gaps.add("Action history unavailable."); }
    }
  }
  let history: string[] = [];
  try { history = git(runner.repo.root, "log", "--first-parent", "--format=%H%x00%B%x00", state.head).split("\0"); }
  catch { p.gaps.add("Integration history unavailable."); }
  for (const a of state.attempts) {
    const failed = !request.task && a.phase === "failed" && a.fingerprint === state.fingerprint && !!a.worker?.exitedAt;
    if (!failed && (!evidence.references.some(r => r.id === "attempt:" + a.id) || a.phase !== "integrated")) continue;
    const id = token(a.id), task = token(a.task);
    const ref = p.ref("attempt:" + id, "implementation", a.report?.commit, a.id);
    a.report?.verification.forEach((_, i) => p.add("checks", "Task " + task + " reported check " + (i + 1), "worker-report", ref));
    if (a.instructionDigest) p.add("approved inputs", "Instruction digest " + a.instructionDigest, "runner-record", ref);
    if (a.modelPolicy) p.add("approved inputs", "Model policy " + hashParts(a.modelPolicy), "runner-record", ref);
    else p.gaps.add("Historical model policy unavailable.");
    const exit = a.worker?.exitCode;
    if (Number.isInteger(exit)) p.add("checks", "Task " + task + " worker process exit " + exit, "runner-record", ref);
    else p.gaps.add("Worker process exit unavailable for task " + task + ".");
    if (failed || a.worker && (exit !== 0 || !a.worker.exitedAt)) {
      p.add("risks", "Failed attempt or incomplete worker exit for task " + task, "runner-record", ref);
      continue;
    }
    const commit = integrationCommit(runner.repo.root, history, "openspec-runner:" + a.id, a.report?.commit);
    if (!commit || a.integrationCommit && a.integrationCommit !== commit) { p.gaps.add("Integration commit unavailable for task " + task + "."); continue; }
    const work = p.ref("integration:" + id, "implementation", commit, a.id);
    tasks.set(a.task, work);
    p.add("integrated work", "Task " + task, "runner-record", work, ref);
  }
  const recorded = runHistory(state);
  if (recorded.invalid) p.gaps.add("Invalid verification history");
  const verifiedRuns = new Map<string,VerificationRun>();
  for (const ref of recorded.refs) {
    if (ref.scope !== scopeOf(runner, request.change) || ref.fingerprint !== source.fingerprint ||
        request.task && (ref.phase !== "task" || !p.references.has("attempt:" + ref.subject))) continue;
    const run = readRun(runner.repo.stateDir, ref);
    if (!run) { p.gaps.add("Incomplete verification run " + ref.sequence); continue; }
    verifiedRuns.set(ref.id,run);
    for (const o of run.observations) {
      const key = p.ref("check:" + ref.id + ":" + o.ordinal, source.repository, o.basis === "commit" ? o.head : undefined, ref.id);
      p.add("checks", run.phase + " #" + run.sequence + " check " + o.ordinal + " " + o.basis + " " + (o.tree ?? "") + " " + o.outcome + " exit " + (o.exitCode ?? "unknown"), "runner-record", key);
      p.hasCheckResult ||= Number.isInteger(o.exitCode);
    }
  }
  const index = scenarioIndex(runner, request.change, source.result, request.task ? undefined : feature?.archive?.path);
  function target(label: string, head: string, phase: string, owner?: string) {
    const latest = recorded.refs.filter(ref => ref.scope === scopeOf(runner, request.change) &&
      ref.phase === phase && ref.subject === owner).at(-1);
    const run = latest && verifiedRuns.get(latest.id);
    const selected = run && (!feature?.approval || run.commandDigest === hashParts(feature.approval.verifyIntegration)) && run.observations.every(o => p.references.has("check:" + run.id + ":" + o.ordinal)) ? run : undefined;
    p.coverage(index, label, head, p.ref("target:" + label, source.repository, head), tasks, selected, request.task);
  }
  if (request.task) {
    const a = state.attempts.find(a => a.task === request.task && p.references.has("integration:" + a.id));
    target("task", source.result, "task", a?.id);
  } else {
    target(feature?.archive ? "archive" : "result", source.result, "post-archive", feature?.archive?.marker);
  }
  p.requirements(files, tasks);
  if (feature && !request.task) {
    const final = feature.finalApproval;
    const latest = feature.jobs.filter(job => job.role === "review").at(-1);
    let reviewed = false;
    for (const job of feature.jobs) {
      if (!job.report || job.report.outcome !== "completed" || job.worker && job.worker.exitCode !== 0 ||
          feature.approval && feature.approval.token !== job.approvalToken) continue;
      if (job.role === "repair" && job.phase !== "integrated") continue;
      const current = job === latest && job.phase === "completed" && !!job.worker?.exitedAt &&
        !!feature.approval && job.fingerprint === feature.approval.fingerprint &&
        job.instructionDigest === feature.approval.instructions?.digest &&
        final?.review === job.id && final.head === job.base && final.head === job.report.head &&
        final.head === (feature.archive?.before ?? state.head);
      if (current) target("reviewed", job.base, "final", job.id);
      reviewed ||= current;
      const commit = job.role === "repair"
        ? integrationCommit(runner.repo.root, history, "openspec-runner-repair:" + job.id, job.report.commit)
        : job.report.head;
      if (!commit) { p.gaps.add("Repair integration commit unavailable."); continue; }
      const ref = p.ref("job:" + token(job.id), "implementation", commit, job.id);
      if (job.role === "repair") for (const finding of job.findings)
        p.add("review and repair", "Repair targeted finding " + token(finding.id), "runner-record", ref);
      p.add("review and repair", job.role === "repair" ? "Integrated repair" : current ? "Final review" : "Historical review", "runner-record", ref);
      for (const finding of job.report.findings ?? []) p.add("risks", "Reported finding " + token(finding.id), "worker-report", ref);
      job.report.verification.forEach((_, i) => p.add("checks", "Reported check " + (i + 1), "worker-report", ref));
    }
    if (!reviewed && subject.kind !== "component") p.gaps.add("Current final review unavailable.");
    if (source.archive) p.add("delivery", "Local archive committed", "runner-record", result);
  }
}

function shared(p: Projection, request: Extract<SummaryRequest, { featureId: string }>, evidence: SummaryEvidence) {
  const store = new CoordinationStore({ root: request.store, featureId: request.featureId });
  const source = evidence.source, revision = source.storeRevision!;
  const { records, manifest } = store.readSnapshot({ revision });
  const status = store.status({ revision });
  const events = records.filter((r): r is CoordinationEvent => r.kind === "event").sort((a, b) => a.sequence - b.sequence);
  const record = (id: string) => p.ref("store:" + token(id), "store", revision, id);
  const approval = records.find(r => r.kind === "approval" && r.id === source.approvalId);
  const completion = events.find(r => r.id === source.completionEventId);
  if (approval?.kind !== "approval" || completion?.type !== "completed") throw new Error("Missing completion authority");
  const approved = record(approval.id), completed = record(completion.id);
  p.add("approved inputs", "Shared approval", "store-record", approved);
  p.policy(approval.instructions, "store-record", approved);
  p.add("scope", "Completed component tuple", "store-record", approved, completed);
  p.requirements(approval.contract.files.map(f => ({ ...f, commit: approval.contract.revision, repository: approval.contract.repository })), new Map(), "shared:");
  p.coverage(buildScenarioIndex(approval.contract.files, "openspec/changes/" + manifest.sharedChange, hashParts("shared", manifest.storeId, manifest.featureId, manifest.sharedChange)), "shared", source.result, approved, new Map());
  const scopes = new Set([hashParts(manifest.storeId, manifest.featureId, manifest.sharedChange, approval.id, undefined, undefined)]);
  for (const [component, commit] of Object.entries(completion.tuple)) {
    const { assignmentId, submissionId } = status.components[component];
    const submission = records.find(r => r.kind === "submission" && r.id === submissionId && r.assignmentId === assignmentId);
    const merge = events.filter(e => e.sequence < completion.sequence && e.type === "merged" && e.componentId === component && e.submissionId === submissionId && e.deliveryCommit === commit).at(-1);
    const accepted = events.filter(e => merge && e.sequence < merge.sequence && e.type === "accepted" && e.assignmentId === assignmentId && e.submissionId === submissionId).at(-1);
    if (!assignmentId || submission?.kind !== "submission" || !merge || accepted?.type !== "accepted") {
      p.gaps.add("Merge chain unavailable for " + token(component) + ".");
      continue;
    }
    const input = approval.components[component];
    const tuple = p.ref("component:" + token(component), input.repository, commit, merge.id);
    const receipt = record(submission.id);
    p.add("integrated work", "Merged component " + token(component), "store-record", completed, tuple, record(merge.id), record(assignmentId), receipt, record(accepted.id));
    accepted.verification?.forEach((c, i) => p.add("checks", "Acceptance check " + (i + 1) + " exit " + c.exitCode, "store-record", record(accepted.id)));
    const delivery = events.filter(e => e.type === "delivery-accepted" && e.acceptanceId === accepted.id &&
      e.componentId === component && e.deliveryCommit === commit && e.sequence < completion.sequence).at(-1);
    if (delivery?.type === "delivery-accepted") {
      p.add("review and repair", "Delivery review", "store-record", record(delivery.id), tuple);
      delivery.verification.forEach((c, i) => p.add("checks", "Delivery check " + (i + 1) + " exit " + c.exitCode, "store-record", record(delivery.id)));
    }
    const tasks = p.receipt(submission, receipt, "store-record");
    if (input.instructions) p.policy(input.instructions, "store-record", record(assignmentId));
    if (input.modelPolicy) p.add("approved inputs", "Model policy " + stableDigest({ value: input.modelPolicy }), "store-record", record(assignmentId));
    const plan = input.planningSource;
    if (plan) p.coverage(buildScenarioIndex(plan.files, plan.openspecRoot + "/changes/" + plan.change, hashParts("component", manifest.storeId, manifest.featureId, component, plan.change, assignmentId)), "component/" + token(component), commit, tuple, tasks);
    if (plan) p.requirements(plan.files.map(f => ({ ...f, repository: plan.repository, commit: plan.revision })), tasks, "component:" + token(component) + ":");
    for (const item of input.satisfiedTasks) p.add("scope", "Previously satisfied task " + token(item.task), "store-record", approved, record(item.acceptanceId));
    scopes.add(hashParts(manifest.storeId, manifest.featureId, input.change, approval.id, component, assignmentId));
  }
  const review = events.find(e => e.id === completion.reviewEventId);
  if (review?.type === "reviewed") {
    const ref = record(review.id);
    p.add("review and repair", "Final merged tuple review", "store-record", ref, completed);
    review.verification.forEach((c, i) => p.add("checks", "Final check " + (i + 1) + " exit " + c.exitCode, "store-record", ref));
    for (const finding of review.findings) p.add("risks", "Reported finding " + token(finding.id), "store-record", ref);
  }
  // Follow the same target selection as Store replay. An older preparation
  // for the same target cannot establish delivery of the current one.
  const consent = events.filter((e): e is Extract<CoordinationEvent, { type: "archive-approved" }> =>
    e.type === "archive-approved" && e.completionEventId === completion.id).at(-1);
  const scope = consent?.scope ?? completion.archive;
  const stageRefs = [completed];
  if (consent) {
    stageRefs.push(record(consent.id));
    p.add("approved inputs", "Approved archive scope", "store-record", ...stageRefs);
  }
  const archiveEvents = events.filter((e): e is Extract<CoordinationEvent, { type: "archive-prepared" | "archive-delivered" }> =>
    (e.type === "archive-prepared" || e.type === "archive-delivered") && e.completionEventId === completion.id);
  if (scope) for (const component of [...scope.componentIds, ...(scope.includeStore ? [undefined] : [])]) {
    const prepared = archiveEvents.filter(e => e.type === "archive-prepared" && e.componentId === component).at(-1);
    if (!prepared) continue;
    const delivered = archiveEvents.find(e => e.type === "archive-delivered" && e.preparedEventId === prepared.id);
    const repository = manifest.version === 2 || !component ? "store" : manifest.components[component].repository;
    for (const event of [prepared, delivered]) {
      if (!event) continue;
      const archive = p.ref("archive:" + token(event.id), repository, event.commit, event.id);
      stageRefs.push(record(event.id));
      p.add("delivery", event.type + " " + (component ? token(component) : "store"), "store-record",
        archive, record(event.id), record(prepared.id), completed);
    }
  }
  p.add("delivery", status.archive === "archived" ? "archive-delivered" : "archive-" + status.archive, "store-record", ...stageRefs);
  const facts = events.filter((e): e is CoordinationEvent & Fact => e.type === "lifecycle-started" || e.type === "lifecycle-transition");
  for (const [id, { queue }] of replayFacts(facts)) {
    if (!scopes.has(queue.actions[0]?.key.scope)) continue;
    const refs = facts.filter(f => {
      const key = f.type === "lifecycle-started" ? f.start : f.event.key;
      return hashParts(key.scope, key.operationId) === id;
    }).map(f => record(f.id));
    p.actions(queue, "store-record", refs);
  }
}

export function collectDeliveryReport(request: SummaryRequest): DeliveryReport {
  let receipt: SubmissionRecord | undefined;
  const { bundle } = resolveSummary(request, record => { receipt = record; });
  const p = new Projection();
  if ("featureId" in request) shared(p, request, bundle.evidence);
  else local(p, request, bundle.evidence, receipt);
  if (!p.rows.some(r => r.section === "actions")) p.gaps.add("No scoped action receipts available.");
  if (!p.hasCheckResult && !p.rows.some(r => r.section === "checks" && r.authority === "store-record")) p.gaps.add("Independent check results unavailable.");
  const report = {
    version: 1 as const, summaryDigest: bundle.digest, subject: bundle.evidence.subject,
    rows: p.rows.sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b))),
    references: [...p.references.values()].sort((a, b) => compare(a.id, b.id)), gaps: [...p.gaps].sort(),
  };
  return { ...report, digest: deliveryReportDigest(report) };
}
