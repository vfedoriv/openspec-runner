import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { join, delimiter } from "node:path";
import { featureFixture, git, executable } from "./helpers/feature-fixture.mjs";
import { deliveredStoreFixture } from "./helpers/store-coordination-fixture.mjs";
import { localOwner, sharedOwner, appendAction, previewAction, histories } from "../dist/lifecycle-journal.js";
import { pending } from "../dist/lifecycle-actions.js";
import { archiveJournalPath } from "../dist/coordination-archive.js";

const action = { id: "check", mode: "suggest", title: "Check", instructions: "PRIVATE" };
const archive = { handling: "agent", before: [action], completed: [action] };
function decline(owner) {
  const [{queue}] = histories(owner);
  const event = { key: pending(queue).key, revision: queue.revision, actor: "alice", from: "offered", to: "declined" };
  appendAction(owner, event, previewAction(owner, event));
}
test("post-move interruption preserves the receipt and never repeats archive", async t => {
  const { f, root, approve, review, control, getControl } = featureFixture(t);
  writeFileSync(join(root, "openspec/config.yaml"), "schema: spec-driven\nlifecycle: {}\n");
  git(root, "add", "."); git(root, "commit", "-m", "Configure lifecycle");
  control({ lifecycle: { archive } });
  await approve(); await review();
  const owner = localOwner(root, "demo");
  assert.throws(() => f.archive("demo"), /approval/);
  assert.deepEqual(histories(owner), []);
  f.approveFinal("demo", f.finalPreview("demo").token);
  assert.equal(f.archive("demo").lifecycle.key.hook, "change.archive.before");
  decline(owner);
  control({archiveCrash:true});
  assert.throws(() => f.archive("demo"));
  assert.equal(f.archive("demo").lifecycle.key.hook, "change.archive.completed");
  assert.ok(f.read("demo").archive.tree);
  const spec = join(f.runner.read("demo").integration.path, "openspec/specs/demo/spec.md");
  const original = readFileSync(spec);
  writeFileSync(spec, "altered after action");
  assert.throws(() => f.archive("demo"), /tree changed/);
  writeFileSync(spec, original);
  const path = f.runner.read("demo").integration.path;
  const tx = f.read("demo").archive;
  git(path, "add", "--all"); git(path, "commit", "-m", tx.marker);
  assert.throws(() => f.archive("demo"), /before.*commit|premature/i);
  git(path, "reset", "--soft", tx.before);
  decline(owner);
  assert.equal(f.archive("demo").completed, true);
  assert.equal(getControl().archiveCalls, 1);
});
test("paused Store archive writes decisions through its own journal and resumes without sync", async t => {
  const f = await deliveredStoreFixture(t, ["api"], {
    prepare(f) { f.write("components/api/openspec/config.yaml", "schema: spec-driven\nlifecycle: {}\n"); },
    execute({cwd,args}) {
      if (args[0] === "status") return JSON.stringify({schemaName:"spec-driven",root:{source:"nearest",path:cwd},planningHome:{root:cwd},changeRoot:"openspec/changes/demo",artifactPaths:{},artifacts:[{id:"tasks",outputPath:"tasks.md"}]});
      if (args[0] === "doctor") return '{"references":[]}';
      if (args[0] === "instructions") return JSON.stringify({state:"ready",schemaName:"spec-driven",root:{path:cwd},lifecycle:args[1] === "archive" ? archive : undefined });
      return '{"valid":true}';
    },
  });
  const bin = join(f.dir, "bin"); mkdirSync(bin, {recursive:true});
  const old = process.env.PATH; process.env.PATH = bin + delimiter + old;
  t.after(() => { process.env.PATH = old; });
  executable(join(bin, "openspec"), `
const fs=require("fs");
if(process.argv[2]!=="archive") throw Error("Unexpected command");
fs.appendFileSync(${JSON.stringify(join(f.dir, "calls"))},"1");
fs.mkdirSync("openspec/changes/archive",{recursive:true});
fs.renameSync("openspec/changes/demo","openspec/changes/archive/2026-12-16-demo");
console.log("Archived");
`);
  const scope = { componentIds: ["api"], includeStore: false, storeDeliveryBranch: "main" };
  const {token} = f.c.archivePreview({scope});
  f.c.approveArchive({scope, token, id:"consent", operationId:"consent", expectedHead:f.head(), approvedBy:"alice"});
  const input = {scope, token, id:"move", operationId:"move", expectedHead:f.head()};
  const journal = () => JSON.parse(readFileSync(archiveJournalPath({store:f.c.store, operationId:"move"})));
  assert.equal(f.c.prepareArchive(input).lifecycle.key.hook, "change.archive.before");
  assert.equal(journal().completed, false);
  const savedHead = f.head();
  git(f.storeRoot, "commit", "--allow-empty", "-m", "Foreign commit");
  assert.throws(() => f.c.prepareArchive(input), /head changed/i);
  git(f.storeRoot, "reset", "--soft", savedHead);
  decline(sharedOwner(f.c.store, f.head()));
  assert.equal(journal().expectedHead, f.head());
  assert.equal(f.c.prepareArchive(input).lifecycle.key.hook, "change.archive.completed");
  assert.equal(journal().data.targets.api.stage, "produced");
  decline(sharedOwner(f.c.store, f.head()));
  assert.equal(f.c.prepareArchive(input).length, 1);
  assert.equal(journal().completed, true);
  assert.equal(readFileSync(join(f.dir,"calls"),"utf8"), "1");
  assert.equal(f.c.status().archive, "prepared");
});

test("a known archive collision offers no actions", async t => {
  const { f, root, approve, review, control, getControl } = featureFixture(t);
  writeFileSync(join(root, "openspec/config.yaml"), "schema: spec-driven\nlifecycle: {}\n");
  const folder = join(root, "openspec/changes/archive", new Date().toISOString().slice(0, 10) + "-demo");
  mkdirSync(folder, {recursive:true});
  writeFileSync(join(folder, "tasks.md"), "prior");
  git(root, "add", "."); git(root, "commit", "-m", "Prior archive");
  control({ lifecycle: { archive } });
  await approve(); await review();
  f.approveFinal("demo", f.finalPreview("demo").token);
  assert.throws(() => f.archive("demo"), /collision/);
  assert.deepEqual(histories(localOwner(root,"demo")), []);
  assert.equal(getControl().archiveCalls, undefined);
});
