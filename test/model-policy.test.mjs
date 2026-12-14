import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseModelPolicy, createModelPolicySnapshot, decodeModelPolicySnapshot } from "../dist/model-policy.js";
import { readModelPolicy } from "../dist/model-policy-source.js";
const valid = { version: 1, harnesses: { codex: { access: { mode: "allowlist", allow: ["FAKE_STANDARD", "FAKE_STRONG"], deny: ["FAKE_RETIRED"] }, models: [{ selector: "FAKE_STANDARD", label: "Standard", declaredContextWindowTokens: 200000, allowedEfforts: ["medium", "high"], allowDefaultEffort: false }, { selector: "FAKE_STRONG" }], profiles: [{ id: "routine", model: "FAKE_STANDARD", effort: "medium", contextWindowTokens: 128000 }, { id: "careful", model: "FAKE_STRONG", effort: "high" }], taskTypes: [{ id: "durable-state", label: "Durable state" }], defaults: { implementation: "routine", review: "careful", repair: "careful", planning: "careful" }, rules: [{ id: "baseline", role: "implementation", allowedProfiles: ["routine", "careful"], recommendedProfile: "routine" }, { id: "durable", role: "implementation", taskType: "durable-state", allowedProfiles: ["careful"], recommendedProfile: "careful", reason: "Review durable state" }] }, claude: {} } };
test("policy normalizes full schema offline and snapshots validate canonical digests", () => {
 const p = parseModelPolicy(JSON.stringify(valid));
 assert.equal(p.harnesses.codex.models[0].declaredContextWindowTokens, 200000);
 assert.deepEqual(p.harnesses.claude.access, { mode: "open", allow: [], deny: [] });
 const snapshot = createModelPolicySnapshot(p);
 assert.deepEqual(decodeModelPolicySnapshot(JSON.parse(JSON.stringify(snapshot))), snapshot);
 assert.throws(() => decodeModelPolicySnapshot({ ...snapshot, digest: "bad" }));
 assert.equal(createModelPolicySnapshot(parseModelPolicy('harnesses: {}\nversion: 1')).digest, createModelPolicySnapshot(parseModelPolicy('{"version":1,"harnesses":{}}')).digest);
});
test("policy rejects unknown fields, references, duplicate identities and unsafe values", () => {
 const mutations = [p => p.harnesses["copilot-vscode"] = {}, p => p.extra = true, p => p.harnesses = null, p => p.harnesses.codex.models = null, p => p.version = 2, p => p.harnesses.codex.models.push(p.harnesses.codex.models[0]), p => p.harnesses.codex.profiles.push(p.harnesses.codex.profiles[0]), p => p.harnesses.codex.taskTypes.push(p.harnesses.codex.taskTypes[0]), p => p.harnesses.codex.rules[1].id = "baseline", p => p.harnesses.codex.rules.push({id:"other",role:"implementation",allowedProfiles:[]}), p => p.harnesses.codex.defaults.review = "missing", p => p.harnesses.codex.rules[1].taskType = "missing", p => p.harnesses.codex.rules[0].recommendedProfile = "missing", p => { p.harnesses.codex.rules[0].role = "review"; p.harnesses.codex.rules[0].taskType = "durable-state"; }, p => p.harnesses.codex.models[0].declaredContextWindowTokens = Number.MAX_SAFE_INTEGER + 1, p => p.harnesses.codex.profiles[0].contextWindowTokens = 0, p => p.harnesses.codex.profiles[0].contextWindowTokens = -1, p => p.harnesses.codex.profiles[0].contextWindowTokens = 1.5, p => p.harnesses.codex.models[0].allowedEfforts = ["high", "high"] ];
 for (const mutate of mutations) { const p = structuredClone(valid); mutate(p); assert.throws(() => parseModelPolicy(JSON.stringify(p))); }
 for (const text of ['version: 1\nversion: 1', 'version: 1\nharnesses: &x {}\nother: *x', 'version: 1\n__proto__: {}', 'version: 1\nharnesses: {codex: {access: {mode: open, allow: [x]}}}']) assert.throws(() => parseModelPolicy(text));
 assert.deepEqual(parseModelPolicy('version: 1\nharnesses: {codex: {access: {mode: allowlist, allow: []}}}').harnesses.codex.access.allow, []);
});
test("canonical source distinguishes absence and rejects malformed UTF8, oversized and redirected files", () => {
 const root = mkdtempSync(join(tmpdir(), "policy-"));
 try {
 assert.equal(readModelPolicy(root).status, "absent"); mkdirSync(join(root,"openspec"));
 const path = join(root,"openspec","model-policy.yaml");
 for (const content of ["no: policy", Buffer.from([0xff]), " ".repeat(1024*1024+1)]) { writeFileSync(path, content); assert.throws(() => readModelPolicy(root)); }
 writeFileSync(path, "version: 1"); assert.equal(readModelPolicy(root).status, "present");
 rmSync(path); writeFileSync(join(root,"target"), "version: 1");
 try { symlinkSync(join(root,"target"),path); } catch(e) { if(e.code === "EPERM") return; throw e; }
 assert.throws(() => readModelPolicy(root));
 } finally { rmSync(root,{recursive:true,force:true}); }
});

test("canonical source bounds bytes read when the file grows after descriptor stat", async () => {
  const { default: fs } = await import("node:fs");
  const { syncBuiltinESMExports } = await import("node:module");
  const root = mkdtempSync(join(tmpdir(), "policy-growth-"));
  const original = { fstatSync: fs.fstatSync, readSync: fs.readSync };
  let bytesRead = 0, grew = false;
  try {
    mkdirSync(join(root, "openspec"));
    const path = join(root, "openspec", "model-policy.yaml");
    writeFileSync(path, "version: 1");
    fs.fstatSync = (...args) => {
      const stat = original.fstatSync(...args);
      if (!grew) { grew = true; fs.truncateSync(path, 4 * 1024 * 1024); }
      return stat;
    };
    fs.readSync = (...args) => { const count = original.readSync(...args); bytesRead += count; return count; };
    syncBuiltinESMExports();
    assert.throws(() => readModelPolicy(root), /exceeds 1 MiB/);
    assert.equal(grew, true);
    assert.ok(bytesRead > 0 && bytesRead <= 1024 * 1024 + 1, `read ${bytesRead} bytes after concurrent growth`);
  } finally {
    Object.assign(fs, original); syncBuiltinESMExports();
    rmSync(root, { recursive: true, force: true });
  }
});
