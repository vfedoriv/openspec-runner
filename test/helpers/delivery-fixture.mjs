import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { featureFixture, git } from "./feature-fixture.mjs";
import { coordinationFixture } from "./coordination-fixture.mjs";

export function integratedFixture(t) {
  const f = featureFixture(t);
  const base = git(f.root, "rev-parse", "HEAD");
  git(f.root, "commit", "--allow-empty", "-m", "Implementation");
  const commit = git(f.root, "rev-parse", "HEAD");
  git(f.root, "commit", "--allow-empty", "-m", "Integrate task\n\nopenspec-runner:attempt-1");
  const head = git(f.root, "rev-parse", "HEAD");
  const workspace = { branch: "main", path: f.root, base };
  const report = { attempt: "attempt-1", task: "1.1", session: "fixture", outcome: "completed", commit,
    summary: "Users can inspect output", verification: ["Worker checked output"] };
  f.r.save({ version: 2, batches: [{ id: "batch", harness: "codex", attempts: ["attempt-1", "failed-2"] }], change: "demo", fingerprint: "fixture-plan", integration: workspace, head, baseline: [],
    attempts: [{ ...workspace, id: "attempt-1", task: "1.1", description: "Produce output", fingerprint: "fixture-plan",
      modelPolicy: null, settings: { model: "test", effort: "high" }, parallel: false, phase: "integrated", terminal: {}, report },
    { ...workspace, id: "failed-2", task: "1.2", description: "Failed task", phase: "failed", terminal: {},
      modelPolicy: null, settings: { model: "test" }, parallel: false, fingerprint: "fixture-plan" }] });
  return { ...f, head };
}
export async function completed(t) {
  const f = coordinationFixture(t, { unchecked: false });
  writeFileSync(join(f.storeRoot, "openspec/changes/shared/proposal.md"), "Give people shared delivery visibility");
  git(f.storeRoot, "add", "."); git(f.storeRoot, "commit", "-m", "Describe shared intent");
  (await f.approve()); f.assign();
  const a = f.c.snapshot().records.find(r => r.kind === "assignment");
  const record = { version: 1, kind: "submission", featureId: "feature", id: "receipt", operationId: "op-receipt",
    createdAt: "2026-10-28T12:00:00Z", assignmentId: a.id, owner: a.owner, repository: a.repository, change: a.change,
    outcome: "completed", base: a.base, planFingerprint: a.planFingerprint, contractFingerprint: a.contract.fingerprint,
    result: { branch: "main", commit: a.base }, tasks: [{ id: "1.1", completed: true }],
    review: { commit: a.base, findings: [] }, verification: [] };
  f.c.importSubmission({ bytes: JSON.stringify(record), expectedHead: git(f.storeRoot, "rev-parse", "HEAD") });
  let p = f.c.acceptancePreview({ submissionId: "receipt" });
  f.c.accept({ submissionId: "receipt", token: p.token, expectedHead: p.head, id: "accept", operationId: "op-accept" });
  for (const stage of ["combined", "final"]) {
    if (stage === "final") {
      const args = { componentId: "api", deliveryCommit: a.base, mergeStyle: "merge", prUrl: "https://example.test/pr/1", attestedBy: "operator" };
      p = f.c.mergePreview(args);
      f.c.recordMerge({ ...args, token: p.token, expectedHead: p.head, id: "merge", operationId: "op-merge" });
    }
    p = f.c.reviewPreview({ stage });
    f.c.recordReview({ stage, token: p.token, expectedHead: p.head, id: `${stage}-review`, operationId: `op-${stage}`,
      review: { tuple: p.tuple, token: p.token, reviewedBy: "reviewer", summary: "Reviewed exact tuple", findings: [] } });
  }
  p = f.c.completionPreview();
  f.c.complete({ token: p.token, approvedBy: "user", expectedHead: p.head, id: "complete", operationId: "op-complete" });
  const map = join(f.dir, "map.json"); writeFileSync(map, JSON.stringify(f.c.repositories));
  return { ...f, a, map };
}
