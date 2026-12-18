import test from "node:test";
import { writeGitWrapper } from "./helpers/git-wrapper.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { CoordinationStore, decodeManifest, decodeRecord, stableDigest, decodePinnedContext } from "../dist/coordination-state.js";

const sha = "a".repeat(40), fp = "b".repeat(64);
const settings = { implementation: { harness: "codex", model: "model" }, tasks: {}, review: { harness: "codex", model: "model" }, repair: { harness: "codex", model: "model" }, maxFixRounds: 2, verifyIntegration: [["node", "--test"]] };
const component = { repository: "https://example.test/api.git", change: "api-change", deliveryBranch: "main", settings, dependencies: [] };
const manifest = () => ({ version: 1, featureId: "feature", storeId: "team", sharedChange: "shared", coordinationBranch: "coordination", components: { api: component }, taskMapping: { "1.1": [{ type: "merged", componentId: "api" }] }, verification: [{ componentId: "api", command: ["node", "--test"] }], completion: { requireAllMerged: true } });
const metadata = (id) => ({ version: 1, id, featureId: "feature", operationId: `op-${id}`, createdAt: "2026-10-04T12:00:00Z" });
const contract = { version: 1, repository: "store", revision: sha, change: "shared", fingerprint: "d2fcd49c4c3bb931b1766f30b5e3afc7b34abadc1519e53b42b8f0864ea568a3", files: [{ path: "openspec/changes/shared/tasks.md", content: "- [ ] 1.1 Deliver API\n" }] };
const approval = () => ({ ...metadata("approval"), kind: "approval", manifestFingerprint: fp, contract, components: { api: { repository: component.repository, change: component.change, base: sha, planFingerprint: fp, modelPolicy: null, satisfiedTasks: [], settings } }, verification: [{ componentId: "api", command: ["node", "--test"] }], consent: { token: fp, approvedBy: "user" } });
const assignment = (id = "assignment") => ({ ...metadata(id), kind: "assignment", approvalId: "approval", componentId: "api", repository: component.repository, change: component.change, owner: "alice", base: sha, planFingerprint: fp, modelPolicy: null, satisfiedTasks: [], contract, settings, dependencies: [] });
const submission = () => ({ ...metadata("submission"), kind: "submission", assignmentId: "assignment", owner: "alice", outcome: "completed", repository: component.repository, change: component.change, base: sha, planFingerprint: fp, contractFingerprint: contract.fingerprint, result: { branch: "result/api", commit: sha }, tasks: [{ id: "1.1", completed: true }], review: { commit: sha, findings: [] }, verification: [{ command: ["node", "--test"], exitCode: 0, evidence: "pass" }] });
const event = (id, type, sequence, more = {}) => ({ ...metadata(id), kind: "event", type, sequence, ...more });
const git = (root, ...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: root, encoding: "utf8" }).trim();
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "runner-records-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-b", "coordination"); git(root, "config", "user.name", "Test"); git(root, "config", "user.email", "test@example.test");
  mkdirSync(join(root, "openspec/changes/shared"), { recursive: true });
  writeFileSync(join(root, "openspec/changes/shared/tasks.md"), contract.files[0].content);
  writeFileSync(join(root, "README.md"), "Store\n"); git(root, "add", "."); git(root, "commit", "-m", "store");
  const store = new CoordinationStore({ root, featureId: "feature" });
  const write = (record, more = {}) => store.writeRecord({ record, expectedHead: git(root, "rev-parse", "HEAD"), ...more });
  store.writeManifest({ manifest: manifest(), sharedTasks: [{ id: "1.1", completed: false }], expectedHead: git(root, "rev-parse", "HEAD"), operationId: "init-feature" });
  return { root, store, write };
}

test("manifest validates unfinished shared task coverage and dependency graph", () => {
  assert.equal(decodeManifest({ value: manifest(), sharedTasks: [{ id: "1.1", completed: false }] }).featureId, "feature");
  assert.throws(() => decodeManifest({ value: manifest(), sharedTasks: [{ id: "1.2", completed: false }] }), /mapping.*1\.2/i);
  const unknown = manifest(); unknown.components.api = { ...component, dependencies: [{ componentId: "missing", milestone: "accepted" }] };
  assert.throws(() => decodeManifest({ value: unknown }), /unknown component/i);
  const cycle = manifest(); cycle.components.api = { ...component, dependencies: [{ componentId: "web", milestone: "merged" }] }; cycle.components.web = { ...component, dependencies: [{ componentId: "api", milestone: "accepted" }] };
  assert.throws(() => decodeManifest({ value: cycle }), /cycle/i);
});

test("strict contracts reject unsupported versions, unknown fields, unsafe IDs, paths and nonportable settings", () => {
  for (const value of [{ ...manifest(), version: 2 }, { ...manifest(), featureId: "../feature" }, { ...manifest(), cwd: "/machine" }]) assert.throws(() => decodeManifest({ value }), /version|id|field/i);
  assert.throws(() => decodeRecord({ value: { ...assignment(), id: "../../escape" } }), /id/i);
  assert.throws(() => decodeRecord({ value: { ...assignment(), version: 2 } }), /version/i);
  const bad = assignment(); bad.contract = { ...contract, files: [{ path: "../escape", content: "secret" }] };
  assert.throws(() => decodeRecord({ value: bad }), /path/i);
  const runtime = assignment(); runtime.settings = { ...settings, cwd: "/tmp/runtime" };
  assert.throws(() => decodeRecord({ value: runtime }), /field/i);
  assert.throws(() => decodeRecord({ value: { ...submission(), review: { commit: "short", findings: [] } } }), /commit/i);
  assert.throws(() => decodeRecord({ value: { ...approval(), consent: { token: fp } } }), /approvedBy/i);
});

test("failed receipts require concrete reasons and completed receipts require result and review", () => {
  const value = submission(); delete value.result; delete value.review; value.outcome = "blocked"; value.reason = "Missing API credentials";
  assert.equal(decodeRecord({ value }).outcome, "blocked");
  delete value.reason; assert.throws(() => decodeRecord({ value }), /reason/i);
  value.outcome = "completed"; assert.throws(() => decodeRecord({ value }), /result|review/i);
});

test("stable digests ignore object insertion order but retain array order", () => {
  assert.equal(stableDigest({ value: { a: 1, b: { x: 2, y: 3 } } }), stableDigest({ value: { b: { y: 3, x: 2 }, a: 1 } }));
  assert.notEqual(stableDigest({ value: [1, 2] }), stableDigest({ value: [2, 1] }));
});

test("portable pinned context validates its relevant content fingerprint", () => {
  const forged = { ...contract, files: [{ ...contract.files[0], content: "Forged contract\n" }] };
  assert.throws(() => decodePinnedContext({ value: forged }), /fingerprint/i);
  assert.equal(decodePinnedContext({ value: contract }).fingerprint, contract.fingerprint);
});

test("record import preserves exact bytes and retries immutable identities", (t) => {
  const { root, store, write } = fixture(t); write(approval()); write(assignment());
  const record = submission(), bytes = Buffer.from(JSON.stringify(record, null, 4) + "\n\n");
  const result = write(record, { bytes });
  assert.equal(result.created, true);
  assert.deepEqual(readFileSync(join(root, result.path)), bytes);
  assert.equal(write(record, { bytes }).created, false);
  const changed = { ...record, owner: "mallory" };
  assert.throws(() => write(changed), /immutable|identity/i);
  assert.throws(() => write(record, { bytes: Buffer.from(JSON.stringify(record)) }), /immutable|bytes/i);
  assert.equal(store.readRecord({ kind: "submission", id: "submission" }).owner, "alice");
});

test("writes guard declared branch and expected head before side effects", (t) => {
  const { root, write } = fixture(t), head = git(root, "rev-parse", "HEAD");
  assert.throws(() => write(approval(), { expectedHead: sha }), /head/i);
  git(root, "switch", "-c", "other");
  assert.throws(() => write(approval(), { expectedHead: head }), /branch/i);
  assert.equal(git(root, "status", "--porcelain"), "");
});

test("record commits recover exact operation identity and cannot commit unrelated staged files", (t) => {
  const { root, write } = fixture(t), before = git(root, "rev-parse", "HEAD");
  const result = write(approval());
  assert.match(git(root, "show", "-s", "--format=%B", result.head), /Runner-Operation: op-approval/);
  const recovered = write(approval(), { expectedHead: before });
  assert.equal(recovered.head, result.head);
  writeFileSync(join(root, "unrelated.txt"), "Unrelated\n"); git(root, "add", "unrelated.txt");
  assert.throws(() => write(assignment()), /staged|clean/i);
  assert.equal(git(root, "rev-parse", "HEAD"), result.head);
});

test("concurrent branch advancement cannot publish a record against an unexpected parent", (t) => {
  const { root, write } = fixture(t), before = git(root, "rev-parse", "HEAD");
  const other = git(root, "commit-tree", git(root, "rev-parse", "HEAD^{tree}"), "-p", before, "-m", "External concurrent commit");
  const realGit = execFileSync(process.platform === "win32" ? "where.exe" : "which", ["git"], { encoding: "utf8" }).trim().split(/\r?\n/)[0];
  const wrapperDir = mkdtempSync(join(tmpdir(), "runner-fake-git-")); t.after(() => rmSync(wrapperDir, { recursive: true, force: true }));
  const wrapper = join(wrapperDir, "git");
  writeGitWrapper(wrapper, realGit, `if ((args.includes('update-ref') || (args.includes('commit') && args.includes('--only'))) && !fs.existsSync(${JSON.stringify(join(wrapperDir, "race-fired"))})) { fs.writeFileSync(${JSON.stringify(join(wrapperDir, "race-fired"))}, '1'); cp.execFileSync(realGit, ['-C', ${JSON.stringify(root)}, 'update-ref', 'refs/heads/coordination', ${JSON.stringify(other)}, ${JSON.stringify(before)}]); }`);
  chmodSync(wrapper, 0o755);
  const originalPath = process.env.PATH;
  process.env.PATH = `${wrapperDir}${process.platform === "win32" ? ";" : ":"}${originalPath}`;
  try {
    assert.throws(() => write(approval()), /head|reference|lock|expected/i);
    assert.equal(git(root, "rev-parse", "HEAD"), other);
  } finally { process.env.PATH = originalPath; }
});

test("uncommitted record recovery validates bytes before making a record commit", (t) => {
  const { root, store, write } = fixture(t);
  const value = approval();
  const path = join(root, "runner/features/feature/approvals/approval.json"); mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
  assert.equal(store.status().approvalId, undefined);
  assert.equal(write(value).created, false);
  assert.equal(store.status().approvalId, "approval");
});

test("an independent Store clone reconstructs status from committed portable records", (t) => {
  const { root, write } = fixture(t); write(approval()); write(assignment()); write(submission());
  const cloneParent = mkdtempSync(join(tmpdir(), "runner-record-clone-")); t.after(() => rmSync(cloneParent, { recursive: true, force: true }));
  const clone = join(cloneParent, "store"); git(cloneParent, "clone", "--quiet", root, clone);
  const cloned = new CoordinationStore({ root: clone, featureId: "feature" });
  assert.equal(cloned.status().components.api.phase, "submitted");
  assert.equal(cloned.readRecord({ kind: "assignment", id: "assignment" }).owner, "alice");
  assert.equal(JSON.stringify(cloned.readSnapshot()).includes(root), false);
});

test("unchanged Store reads avoid repeated Git work without sharing mutable snapshots", (t) => {
  const { root, store, write } = fixture(t); write(approval()); write(assignment());
  const snapshot = store.readSnapshot(); store.authoritativeApproval({ snapshot });
  const realGit = execFileSync(process.platform === "win32" ? "where.exe" : "which", ["git"], { encoding: "utf8" }).trim().split(/\r?\n/)[0];
  const bin = mkdtempSync(join(tmpdir(), "runner-count-git-")), log = join(bin, "calls");
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  writeGitWrapper(join(bin, "git"), realGit, `fs.appendFileSync(${JSON.stringify(log)}, args.join(' ') + '\\n');`);
  const previousPath = process.env.PATH; process.env.PATH = `${bin}${process.platform === "win32" ? ";" : ":"}${previousPath}`;
  try {
    snapshot.manifest.components.api.settings.implementation.model = "changed";
    snapshot.records.find(record => record.kind === "assignment").owner = "changed";
    const next = store.readSnapshot();
    assert.equal(next.manifest.components.api.settings.implementation.model, "model");
    assert.equal(next.records.find(record => record.kind === "assignment").owner, "alice");
    assert.equal(store.authoritativeApproval({ snapshot: next }).id, "approval");
    assert.equal(store.status().components.api.assignmentId, "assignment");
    const calls = readFileSync(log, "utf8").trim().split("\n");
    assert.ok(calls.length <= 4, `Unchanged reads launched ${calls.length} Git processes: ${calls.join("; ")}`);
  } finally { process.env.PATH = previousPath; }
  const renewed = { ...approval(), ...metadata("renewed"), createdAt: "2000-01-01T00:00:00Z" };
  write(renewed);
  assert.equal(store.authoritativeApproval().id, "renewed");
  assert.equal(store.readSnapshot({ revision: snapshot.head }).records.filter(record => record.kind === "approval").length, 1);
});

test("cold Store reads and approval authority use bounded Git calls across unrelated history", t => {
  const { root, write } = fixture(t); write(approval());
  for (let index = 0; index < 8; index++) git(root, "commit", "--allow-empty", "-m", `Unrelated ${index}`);
  const realGit = execFileSync(process.platform === "win32" ? "where.exe" : "which", ["git"], { encoding: "utf8" }).trim().split(/\r?\n/)[0];
  const bin = mkdtempSync(join(tmpdir(), "runner-authority-git-")), log = join(bin, "calls");
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeGitWrapper(join(bin, "git"), realGit, `fs.appendFileSync(${JSON.stringify(log)}, args.join(' ') + '\\n');`);
  const previousPath = process.env.PATH; process.env.PATH = `${bin}${process.platform === "win32" ? ";" : ":"}${previousPath}`;
  try {
    const store = new CoordinationStore({ root, featureId: "feature" }), snapshot = store.readSnapshot();
    const reads = readFileSync(log, "utf8").trim().split("\n").length;
    assert.ok(reads <= 6, `Cold Store read launched ${reads} Git processes`);
    assert.equal(store.authoritativeApproval({ snapshot }).id, "approval");
    const calls = readFileSync(log, "utf8").trim().split("\n").slice(reads);
    assert.ok(calls.length <= 2, `Authority launched ${calls.length} Git processes`);
  } finally { process.env.PATH = previousPath; }
});

test("Store history checks the merge against its first parent and ignores side-branch edits", t => {
  const { root, write } = fixture(t);
  write(approval());
  const record = "runner/features/feature/approvals/approval.json";
  git(root, "switch", "-c", "side");
  writeFileSync(join(root, record), "{}");
  git(root, "commit", "-am", "Side branch edit");
  git(root, "switch", "coordination");
  git(root, "merge", "-s", "ours", "--no-ff", "side", "-m", "Keep approved record");
  const store = new CoordinationStore({ root, featureId: "feature" });
  assert.equal(store.readSnapshot().records.length, 1);
  git(root, "switch", "-c", "import", "HEAD^1");
  git(root, "merge", "--no-ff", "side", "-m", "Import changed bytes");
  assert.throws(() => store.readSnapshot(), /record bytes changed/);
});

test("cold Store reads reject temporary changes and deletion even if record bytes are restored", t => {
  const { root, write } = fixture(t);
  write(approval());
  const record = "runner/features/feature/approvals/approval.json", original = git(root, "rev-parse", "HEAD");
  for (const remove of [false, true]) {
    git(root, "switch", "-c", remove ? "delete" : "rewrite", original);
    if (remove) git(root, "rm", record);
    else writeFileSync(join(root, record), "{}");
    git(root, "commit", "-am", "Tamper");
    git(root, "checkout", original, "--", record);
    git(root, "commit", "-m", "Restore original");
    const store = new CoordinationStore({ root, featureId: "feature" });
    assert.throws(() => store.readSnapshot(), remove ? /record deleted/ : /record bytes changed/);
    assert.equal(store.readSnapshot({ revision: original }).records.length, 1);
  }
});

test("lost index refresh after record commit recovers the exact commit without dirty index state", (t) => {
  const { root, write } = fixture(t), before = git(root, "rev-parse", "HEAD");
  const realGit = execFileSync(process.platform === "win32" ? "where.exe" : "which", ["git"], { encoding: "utf8" }).trim().split(/\r?\n/)[0];
  const wrapperDir = mkdtempSync(join(tmpdir(), "runner-fake-git-")); t.after(() => rmSync(wrapperDir, { recursive: true, force: true }));
  const wrapper = join(wrapperDir, "git");
  writeGitWrapper(wrapper, realGit, `if (args.includes('add') && args.includes('runner/features/feature/approvals/approval.json')) process.exit(1);`);
  const originalPath = process.env.PATH; process.env.PATH = `${wrapperDir}${process.platform === "win32" ? ";" : ":"}${originalPath}`;
  try { assert.throws(() => write(approval()), /git/); } finally { process.env.PATH = originalPath; }
  const committed = git(root, "rev-parse", "HEAD"); assert.notEqual(committed, before);
  assert.equal(write(approval(), { expectedHead: before }).head, committed);
  assert.equal(git(root, "status", "--porcelain", "--", "runner"), "");
});

test("Store rejects symlink record directories and files", (t) => {
  const { root, write } = fixture(t);
  const outside = mkdtempSync(join(tmpdir(), "runner-outside-")); t.after(() => rmSync(outside, { recursive: true, force: true }));
  symlinkSync(outside, join(root, "runner/features/feature/approvals"));
  assert.throws(() => write(approval()), /symlink/i);
});

test("replay derives active assignment, accepted and merged states and retains rejected receipts", (t) => {
  const { store, write } = fixture(t); write(approval()); write(assignment()); write(submission());
  assert.equal(store.status().components.api.phase, "submitted");
  write(event("reject", "rejected", 1, { assignmentId: "assignment", submissionId: "submission", componentId: "api", reason: "Checks failed" }));
  assert.equal(store.status().components.api.phase, "assigned");
  assert.equal(store.status().submissions.submission.disposition, "rejected");
  write(event("accept", "accepted", 2, { assignmentId: "assignment", submissionId: "submission", componentId: "api", commit: sha }));
  assert.equal(store.status().components.api.phase, "accepted");
  write(event("merge", "merged", 3, { componentId: "api", submissionId: "submission", commit: sha, deliveryBranch: "main", deliveryCommit: sha, mergeStyle: "merge", prUrl: "https://example.test/pr/1", attestedBy: "user" }));
  assert.equal(store.status().components.api.phase, "merged");
  assert.equal(store.status().phase, "final-verification");
  assert.equal(store.status().archive, "pending");
});

test("revoked assignment submissions remain inspectable without replacing active progress", (t) => {
  const { store, write } = fixture(t); write(approval()); write(assignment());
  write(event("revoke", "revoked", 1, { assignmentId: "assignment", componentId: "api", reason: "Reassigned" }));
  write(assignment("replacement")); write(submission());
  const status = store.status();
  assert.equal(status.components.api.assignmentId, "replacement");
  assert.equal(status.components.api.phase, "assigned");
  assert.equal(status.submissions.submission.disposition, "stale");
});

test("replay rejects simultaneous active assignments and event references to unknown records", (t) => {
  const { store, write } = fixture(t); write(approval()); write(assignment());
  assert.throws(() => write(assignment("duplicate")), /active assignment/i);
  assert.throws(() => write(event("bad", "accepted", 1, { assignmentId: "missing", submissionId: "missing", componentId: "api", commit: sha })), /unknown|missing/i);
  assert.equal(store.status().components.api.assignmentId, "assignment");
});

test("v2 manifest requires one portable project per component and retains v1 boundaries", () => {
  const value = manifest();
  value.version = 2;
  value.components.api = { ...component, planning: { repository: "contracts", openspecRoot: "components/api/openspec" } };
  assert.deepEqual(decodeManifest({ value }), value);
  for (const planning of [{ repository: "contracts", openspecRoot: "../openspec" }, { repository: "C:/source", openspecRoot: "components/api/openspec" }, { ...value.components.api.planning, root: "/tmp" }]) {
    assert.throws(() => decodeManifest({ value: { ...value, components: { api: { ...component, planning } } } }));
  }
  const aliased = { ...value.components.api, planning: { repository: "contracts", openspecRoot: "components/Api/openspec" } };
  assert.throws(() => decodeManifest({ value: { ...value, components: { ...value.components, Api: aliased } } }), /portable|alias|duplicate/i);
  assert.throws(() => decodeManifest({ value: { ...value, version: 1 } }), /field/i);
});

test("v2 completed receipts require explicit planning revision and typed per-task evidence", () => {
  const base = { ...submission(), version: 2, planningRevision: sha };
  const integrated = { id: "1.1", completed: true, evidence: { kind: "integrated", attemptId: "task-1", workerCommit: sha, integrationCommit: sha } };
  const baseline = { id: "1.1", completed: true, evidence: { kind: "baseline", base: sha } };
  for (const task of [integrated, baseline]) {
    const value = { ...base, tasks: [task] };
    assert.deepEqual(decodeRecord({ value }), value);
    assert.throws(() => decodeRecord({ value: { ...value, version: 1 } }), /unknown field/i);
  }
  assert.throws(() => decodeRecord({ value: { ...base, planningRevision: undefined } }), /revision/i);
  assert.throws(() => decodeRecord({ value: base }), /evidence/i);
  assert.throws(() => decodeRecord({ value: { ...base, tasks: [{ ...integrated, evidence: { ...integrated.evidence, cwd: "/machine" } }] } }), /unknown field/i);
});

test("Store events require current consent and reject legacy code-repository archive evidence", () => {
  const reviewed = { ...event("review", "reviewed", 1, { stage: "combined", tuple: { api: sha }, verification: [], findings: [] }), version: 2 };
  assert.throws(() => decodeRecord({ value: reviewed }), /approval|review/i);
  assert.equal(decodeRecord({ value: { ...reviewed, version: 1 } }).type, "reviewed");
  const archive = { ...event("archive", "archive-prepared", 2, { componentId: "api", commit: sha, branch: "main",
    paths: ["openspec/changes/api-change/tasks.md"] }), version: 2 };
  assert.throws(() => decodeRecord({ value: archive }), /Store archive/i);
});

test("Store record and project path IDs reject portable reserved filenames while v1 retains its encoding", () => {
  const e = { ...event("event", "invalidated", 1, { componentId: "api", reason: "Renew plan" }), version: 2 };
  for (const key of ["featureId", "operationId", "id"]) {
    for (const name of ["LPT1", "COM0"]) assert.throws(() => decodeRecord({ value: { ...e, [key]: name } }), /unsafe Store path ID/i);
    assert.equal(decodeRecord({ value: { ...e, version: 1, [key]: "LPT1" } })[key], "LPT1");
  }
  const m = { ...manifest(), version: 2, components: { api: { ...component, planning: { repository: "contracts", openspecRoot: "components/api/openspec" } } } };
  assert.throws(() => decodeManifest({ value: { ...m, sharedChange: "CON" } }), /unsafe Store path ID/i);
});

test("settings candidate replay keeps old approval and assignment snapshots immutable", async t => {
  const { coordinationSettingsPatch } = await import("../dist/coordination-settings.js");
  const { replayStatus } = await import("../dist/coordination-state.js");
  const { root, store, write } = fixture(t); write(approval()); write(assignment());
  const path = join(root, "runner/features/feature/assignments/assignment.json"), before = readFileSync(path), snapshot = store.readSnapshot();
  const parsed = coordinationSettingsPatch(readFileSync(join(root, "runner/features/feature/manifest.yaml")), { changes: [{ path: ["components", "api", "settings", "maxFixRounds"], value: 7 }] }, snapshot.records);
  assert.equal(replayStatus({ snapshot: { ...snapshot, manifest: parsed.manifest }, approvalId: "approval" }).components.api.assignmentId, "assignment");
  assert.deepEqual(readFileSync(path), before);
  assert.equal(snapshot.records.find(record => record.kind === "assignment").settings.maxFixRounds, 2);
});

 test("current snapshots require valid policy and portable context settings", async () => {
  const { createModelPolicySnapshot } = await import("../dist/model-policy.js");
  const current = assignment();
  assert.equal(decodeRecord({ value: current }).modelPolicy, null);
  const old = structuredClone(current); delete old.modelPolicy;
  assert.throws(() => decodeRecord({ value: old }), /regenerate/);
  const policy = createModelPolicySnapshot({ version: 1, harnesses: {} });
  current.modelPolicy = policy;
  current.settings = { ...settings, implementation: { harness: "codex", model: "same", effort: "high", contextWindowTokens: 128000 } };
  assert.deepEqual(decodeRecord({ value: current }).modelPolicy, policy);
  const bad = structuredClone(current); bad.modelPolicy.digest = "0".repeat(64);
  assert.throws(() => decodeRecord({ value: bad }), /digest/);
  for (const contextWindowTokens of [null, -1, 0, 1.5]) {
   const malformed = structuredClone(current); malformed.settings.implementation.contextWindowTokens = contextWindowTokens;
   assert.throws(() => decodeRecord({ value: malformed }), /integer|positive contextWindowTokens/);
  }
 });

 test("complete role patches reject null defaults and preview model-dependent clearing", async () => {
  const { coordinationSettingsPatch } = await import("../dist/coordination-settings.js");
  const m = manifest(); m.components.api = structuredClone(component);
  m.components.api.settings.implementation = { harness: "codex", model: "old", effort: "high", contextWindowTokens: 128000 };
  const bytes = Buffer.from(JSON.stringify(m)), base = ["components", "api", "settings", "implementation"];
  for (const field of ["effort", "contextWindowTokens"]) assert.throws(() => coordinationSettingsPatch(bytes, { changes: [{ path: [...base, field], value: null }] }, []));
  const reset = coordinationSettingsPatch(bytes, { changes: [{ path: [...base, "effort"], remove: true }] }, []);
  assert.equal(reset.manifest.components.api.settings.implementation.effort, undefined);
  const changed = coordinationSettingsPatch(bytes, { changes: [{ path: [...base, "model"], value: "new" }] }, []);
  assert.equal(changed.manifest.components.api.settings.implementation.effort, undefined);
  assert.equal(changed.manifest.components.api.settings.implementation.contextWindowTokens, undefined);
  assert.match(changed.diff, /effort.*unset/); assert.match(changed.diff, /contextWindowTokens.*unset/);
 });

test("concurrent claims produce one reservation and portable replay sees it", async t => {
  const { startQueue, appendAction, previewAction, readQueue, sharedOwner } = await import("../dist/lifecycle-journal.js");
  const { buildQueue } = await import("../dist/lifecycle-actions.js");
  const { store, root, write } = fixture(t);
  write(approval()); write(assignment());
  const owner = () => sharedOwner(store, store.readSnapshot().head, "api", "assignment");
  const q = buildQueue(owner().scope, "apply", "before", [{ mode: "auto", id: "update", title: "Sync", instructions: root }]);
  startQueue(owner(), q);
  const stale = owner();
  const clone = mkdtempSync(join(tmpdir(), "offline-"));
  t.after(() => rmSync(clone, { recursive: true, force: true }));
  git(clone, "clone", "-q", root, ".");
  const offline = { ...stale, store: new CoordinationStore({ root: clone, featureId: "feature" }) };
  const event = { key: q.actions[0].key, from: "ready", to: "claimed", revision: 0, actor: "alice" };
  const token = previewAction(stale, event);
  assert.throws(() => appendAction(offline, event, token), /coordinator/);
  assert.throws(() => sharedOwner(store, stale.expectedHead, "api", "other"));
  writeFileSync(join(root, "dirty"), "dirty");
  assert.throws(() => appendAction(stale, event, token), /clean/);
  rmSync(join(root, "dirty"));
  const results = await Promise.allSettled([1, 2].map(async () => appendAction(stale, event, token)));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.throws(() => appendAction(stale, event, token), /HEAD|stale/i);
  assert.throws(() => appendAction(offline, event, token), /coordinator/);
  git(clone, "pull", "--ff-only");
  const replayed = readQueue({ ...offline, expectedHead: owner().expectedHead }, "apply");
  assert.equal(replayed.actions[0].state, "claimed");
  assert.equal(JSON.stringify(store.readSnapshot().records).includes(root), false);
  assert.equal(store.status().approvalId, "approval");
  const record = store.readSnapshot().records.find(r => r.type === "lifecycle-transition");
  assert.throws(() => write({ ...record, featureId: "other" }));
  assert.throws(() => write({ ...record, sequence: 77 }));
});

for (const after of [false, true]) test(`lifecycle interruption ${after ? "after" : "before"} publication never grants another claim`, async t => {
  const { startQueue, appendAction, previewAction, reconcilePublication, sharedOwner, readQueue } = await import("../dist/lifecycle-journal.js");
  const { buildQueue } = await import("../dist/lifecycle-actions.js");
  const { store } = fixture(t);
  const owner = () => sharedOwner(store, store.readSnapshot().head);
  const q = buildQueue(owner().scope, "create", "before", [{ mode: "auto", id: "update", title: "Sync", instructions: "Check" }]);
  startQueue(owner(), q);
  const event = { key: q.actions[0].key, from: "ready", to: "claimed", revision: 0, actor: "alice" };
  const token = previewAction(owner(), event);
  const write = store.writeRecord.bind(store);
  store.writeRecord = options => {
    if (after) write(options);
    throw new Error("interrupt");
  };
  assert.throws(() => appendAction(owner(), event, token), /interrupt/);
  store.writeRecord = write;
  assert.throws(() => appendAction(owner(), event, token), /uncertain/i);
  reconcilePublication(owner(), "create");
  assert.equal(readQueue(owner(), "create").actions[0].state, "claimed");
  assert.throws(() => appendAction(owner(), event, token));
});

test("explicit synchronized handoff retires the previous checkout", async t => {
  const { startQueue, previewAction, sharedOwner, handoffQueue } = await import("../dist/lifecycle-journal.js");
  const { buildQueue } = await import("../dist/lifecycle-actions.js");
  const { store, root } = fixture(t);
  const owner = () => sharedOwner(store, store.readSnapshot().head);
  const q = buildQueue(owner().scope, "create", "before", [{ mode: "auto", id: "update", title: "Sync", instructions: "Check" }]);
  startQueue(owner(), q);
  const clone = mkdtempSync(join(tmpdir(), "handoff-"));
  t.after(() => rmSync(clone, { recursive: true, force: true }));
  git(clone, "clone", "-q", root, ".");
  const target = sharedOwner(new CoordinationStore({ root: clone, featureId: "feature" }), owner().expectedHead);
  const event = { key: q.actions[0].key, from: "ready", to: "claimed", revision: 0, actor: "alice" };
  const old = previewAction(owner(), event);
  handoffQueue(owner(), target, "create", 0);
  assert.throws(() => previewAction(owner(), event), /coordinator/);
  assert.ok(previewAction(target, event));
  assert.throws(() => handoffQueue(owner(), target, "create", 0));
  handoffQueue(target, owner(), "create", 0);
  assert.notEqual(previewAction(owner(), event), old);
});

test("a clone made before reservation cannot elect itself as coordinator", async t => {
  const { startQueue, sharedOwner } = await import("../dist/lifecycle-journal.js");
  const { buildQueue } = await import("../dist/lifecycle-actions.js");
  const { store, root } = fixture(t);
  const clone = mkdtempSync(join(tmpdir(), "early-"));
  t.after(() => rmSync(clone, { recursive: true, force: true }));
  git(clone, "clone", "-q", root, ".");
  git(clone, "config", "user.name", "Test"); git(clone, "config", "user.email", "test@example.test");
  const head = store.readSnapshot().head;
  const owner = sharedOwner(store, head);
  const other = sharedOwner(new CoordinationStore({ root: clone, featureId: "feature" }), head);
  const q = buildQueue(owner.scope, "apply", "before", [{ mode: "auto", id: "update", title: "Sync", instructions: "Check" }]);
  startQueue(owner, q);
  assert.throws(() => startQueue(other, q), /coordinator/);
});

test("interrupted handoff resumes only to its recorded checkout", async t => {
  const { handoffQueue, startQueue, sharedOwner, previewAction } = await import("../dist/lifecycle-journal.js");
  const { buildQueue } = await import("../dist/lifecycle-actions.js");
  const { default: fs } = await import("node:fs");
  const { syncBuiltinESMExports } = await import("node:module");
  const { store, root } = fixture(t);
  const owner = () => sharedOwner(store, store.readSnapshot().head);
  const q = buildQueue(owner().scope, "create", "before", [{ mode: "auto", id: "update", title: "Sync", instructions: "Check" }]);
  startQueue(owner(), q);
  const target = () => {
    const clone = mkdtempSync(join(tmpdir(), "interrupt-transfer-"));
    t.after(() => rmSync(clone, { recursive: true, force: true }));
    git(clone, "clone", "-q", root, ".");
    return sharedOwner(new CoordinationStore({ root: clone, featureId: "feature" }), owner().expectedHead);
  };
  const next = target(), other = target();
  const rename = fs.renameSync;
  try {
    fs.renameSync = (from, to) => {
      if (to.startsWith(next.store.root) && to.includes("openspec-actions")) throw new Error("interrupted handoff");
      rename(from, to);
    };
    syncBuiltinESMExports();
    assert.throws(() => handoffQueue(owner(), next, "create", 0), /interrupted handoff/);
  } finally { fs.renameSync = rename; syncBuiltinESMExports(); }
  assert.throws(() => handoffQueue(owner(), other, "create", 0));
  handoffQueue(owner(), next, "create", 0);
  assert.ok(previewAction(next, { key: q.actions[0].key, from: "ready", to: "claimed", actor: "alice", revision: 0 }));
});
