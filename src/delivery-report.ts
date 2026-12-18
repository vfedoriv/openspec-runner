import { CoordinationStore, stableDigest, type CoordinationEvent, type SubmissionRecord } from "./coordination-state.js";
import { readFeature } from "./feature-state.js";
import { hashParts, replayFacts, type Fact, type Queue } from "./lifecycle-actions.js";
import { histories, localOwner } from "./lifecycle-journal.js";
import type { InstructionSnapshot } from "./openspec-snapshot.js";
import { Runner } from "./runner.js";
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
      const id = hashParts(key);
      const ref = this.ref("action:" + id, authority === "store-record" ? "store" : "implementation", undefined, id);
      this.add("actions", "Action " + state, authority, ref, ...refs);
      if (!["done", "declined", "skipped"].includes(state)) this.add("risks", "Unresolved action " + state, authority, ref);
    }
  }

  requirements(files: Artifact[], tasks: Map<string, string>, scope = "") {
    const linked = new Set<string>();
    let count = 0;
    for (const file of files) {
      if (!/(^|\/)spec\.md$/.test(file.path)) continue;
      const path = file.path;
      if (!path.split("/").every(p => token(p) === p)) {
        this.gaps.add("Nonportable specification path omitted.");
        continue;
      }
      const lines = file.content.split(/\r?\n/);
      let requirement: string | undefined;
      for (const [index, line] of lines.entries()) {
        if (/^#{1,3}\s/.test(line)) requirement = undefined;
        if (/^###\s+Requirement:\s*\S/.test(line)) {
          count++;
          requirement = this.ref("requirement:" + scope + path + ":" + (index + 1), file.repository, file.commit, undefined, path);
          this.add("scope", "Requirement at line " + (index + 1), "planning", requirement);
        }
        const match = requirement && /^\s*(?:-\s*)?Tasks?:\s*(\d+(?:\.\d+)*(?:\s*,\s*\d+(?:\.\d+)*)*)\s*$/.exec(line);
        if (!requirement || !match) continue;
        for (const task of match[1].split(/\s*,\s*/)) {
          const work = tasks.get(task);
          if (!work) continue;
          linked.add(requirement);
          this.add("requirement links", "Explicit task " + task, "planning", requirement, work);
        }
      }
    }
    if (!count || count !== linked.size) this.gaps.add(scope + (count ? (count - linked.size) + " unlinked requirements." : "Requirements unavailable or unlinked."));
  }

  receipt(record: SubmissionRecord, ref: string, authority: Authority) {
    const tasks = new Map<string, string>();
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
      content: git(runner.repo.root, "show", ref.commit + ":" + ref.path) }); }
    catch { p.gaps.add("Committed specification unavailable."); }
  }
  if (!state || subject.kind === "component" && state.head !== source.result) {
    p.gaps.add("Local history and policy unavailable.");
    p.requirements(files, tasks);
    return;
  }
  if (!request.task) {
    p.policy(feature?.approval?.instructions ?? state.instructions, "runner-record", result);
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
    if (!evidence.references.some(r => r.id === "attempt:" + a.id) || a.phase !== "integrated" || a.report?.outcome !== "completed") continue;
    const id = token(a.id), task = token(a.task);
    const ref = p.ref("attempt:" + id, "implementation", a.report.commit, a.id);
    a.report.verification.forEach((_, i) => p.add("checks", "Task " + task + " reported check " + (i + 1), "worker-report", ref));
    if (a.instructionDigest) p.add("approved inputs", "Instruction digest " + a.instructionDigest, "runner-record", ref);
    if (a.modelPolicy) p.add("approved inputs", "Model policy " + hashParts(a.modelPolicy), "runner-record", ref);
    else p.gaps.add("Historical model policy unavailable.");
    const exit = a.worker?.exitCode;
    if (Number.isInteger(exit)) p.add("checks", "Task " + task + " worker process exit " + exit, "runner-record", ref);
    else p.gaps.add("Worker process exit unavailable for task " + task + ".");
    if (a.worker && (exit !== 0 || !a.worker.exitedAt)) {
      p.add("risks", "Unsuccessful or incomplete worker exit for task " + task, "runner-record", ref);
      continue;
    }
    let commit: string | undefined;
    for (let i = 0; i + 1 < history.length; i += 2) {
      if (history[i + 1].split("\n").includes("openspec-runner:" + a.id)) { commit = history[i].trim(); break; }
    }
    if (commit && sha(a.report.commit) && (!a.integrationCommit || a.integrationCommit === commit)) {
      try { git(runner.repo.root, "merge-base", "--is-ancestor", a.report.commit, commit); }
      catch { commit = undefined; }
    } else commit = undefined;
    if (!commit) { p.gaps.add("Integration commit unavailable for task " + task + "."); continue; }
    const work = p.ref("integration:" + id, "implementation", commit, a.id);
    tasks.set(a.task, work);
    p.add("integrated work", "Task " + task, "runner-record", work, ref);
  }
  p.requirements(files, tasks);
  if (feature && !request.task) {
    const final = feature.finalApproval;
    let reviewed = false;
    for (const job of feature.jobs) {
      if (!job.report || job.report.outcome !== "completed" || job.worker && job.worker.exitCode !== 0 ||
          feature.approval && feature.approval.token !== job.approvalToken) continue;
      if (job.role === "repair" && job.phase !== "integrated") continue;
      const current = job.role === "review" && final?.review === job.id && final.head === job.report.head &&
        final.head === (feature.archive?.before ?? state.head);
      reviewed ||= current;
      const ref = p.ref("job:" + token(job.id), "implementation", job.report.commit ?? job.report.head, job.id);
      p.add("review and repair", job.role === "repair" ? "Integrated repair" : current ? "Final review" : "Historical review", "runner-record", ref);
      for (const finding of job.report.findings ?? []) p.add("risks", "Reported finding " + token(finding.id), "worker-report", ref);
      job.report.verification.forEach((_, i) => p.add("checks", "Reported check " + (i + 1), "worker-report", ref));
    }
    if (!reviewed) p.gaps.add("Current final review unavailable.");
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
  const scopes = new Set([hashParts(manifest.storeId, manifest.featureId, manifest.sharedChange, approval.id, undefined, undefined)]);
  for (const [component, commit] of Object.entries(completion.tuple)) {
    const { assignmentId, submissionId } = status.components[component];
    const submission = records.find(r => r.kind === "submission" && r.id === submissionId && r.assignmentId === assignmentId);
    const merge = events.find(e => e.type === "merged" && e.componentId === component && e.submissionId === submissionId && e.deliveryCommit === commit);
    const accepted = events.find(e => e.type === "accepted" && e.assignmentId === assignmentId && e.submissionId === submissionId);
    if (!assignmentId || submission?.kind !== "submission" || !merge || accepted?.type !== "accepted") {
      p.gaps.add("Merge chain unavailable for " + token(component) + ".");
      continue;
    }
    const input = approval.components[component];
    const tuple = p.ref("component:" + token(component), input.repository, commit, merge.id);
    const receipt = record(submission.id);
    p.add("integrated work", "Merged component " + token(component), "store-record", completed, tuple, record(merge.id), record(assignmentId), receipt, record(accepted.id));
    accepted.verification?.forEach((c, i) => p.add("checks", "Acceptance check " + (i + 1) + " exit " + c.exitCode, "store-record", record(accepted.id)));
    const tasks = p.receipt(submission, receipt, "store-record");
    const plan = input.planningSource;
    if (plan) p.requirements(plan.files.map(f => ({ ...f, repository: plan.repository, commit: plan.revision })), tasks, token(component) + ":");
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
  p.add("delivery", status.archive === "archived" ? "archive-delivered" : "archive-" + status.archive, "store-record", completed);
  for (const e of events) {
    if ((e.type !== "archive-prepared" && e.type !== "archive-delivered") || e.completionEventId !== completion.id) continue;
    const target = e.componentId ? token(e.componentId) : "store";
    const archive = p.ref("archive:" + token(e.id), manifest.version === 2 || !e.componentId ? "store" : manifest.components[e.componentId].repository, e.commit, e.id);
    p.add("delivery", e.type + " " + target, "store-record", archive, record(e.id), completed, ...(e.preparedEventId ? [record(e.preparedEventId)] : []));
  }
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
  if (!p.rows.some(r => r.section === "checks" && r.authority === "store-record")) p.gaps.add("Independent check results unavailable.");
  const report = {
    version: 1 as const, summaryDigest: bundle.digest, subject: bundle.evidence.subject,
    rows: p.rows.sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b))),
    references: [...p.references.values()].sort((a, b) => compare(a.id, b.id)), gaps: [...p.gaps].sort(),
  };
  return { ...report, digest: deliveryReportDigest(report) };
}
