import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
const api = await import("../dist/openspec-presets.js");
const codec = await import("../dist/openspec-snapshot.js").catch(() => ({}));
export function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "preset-snapshot-"));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const write = (path,text) => {mkdirSync(dirname(join(root,path)),{recursive:true});writeFileSync(join(root,path),text);};
  write("openspec/config.yaml", "presets:\n  - path: ../collection\n    use: [backend]\ncontext: project context\noperations:\n  apply:\n    guidance: [project]\n");
  write("openspec/changes/demo/.openspec.yaml", "preset: backend\n");
  write("openspec/changes/demo/tasks.md", "- [ ] 1.1 Deliver\n");
  write("collection/presets/backend.yaml", "schema: spec-driven\ncontext: preset context\noperations:\n  apply:\n    guidance: [preset]\n");
  write("collection/schemas/spec-driven/schema.yaml", "name: spec-driven\napply:\n  tracks: tasks.md\n");
  const execute = ({args,cwd}) => JSON.stringify(args[0] === "status" ? {schemaName:"spec-driven",preset:"backend",root:{path:cwd},artifacts:[{id:"tasks",outputPath:"tasks.md"}]} : {state:"ready",schemaName:"spec-driven",preset:"backend",root:{path:cwd},context:"preset context\n\nproject context",operationGuidance:args[1] === "apply" ? ["preset","project"] : []});
  return {root,write,execute};
}
test("mutating guidance changes the digest while relocating a snapshot does not", t => {
  const f = fixture(t);
  assert.equal(typeof api.resolveInstructionSnapshot,"function");
  const original = api.resolveInstructionSnapshot(f.root,"demo",f.execute);
  const relocatedRoot = join(f.root,"relocated");
  cpSync(join(f.root,"openspec"),join(relocatedRoot,"openspec"),{recursive:true});cpSync(join(f.root,"collection"),join(relocatedRoot,"collection"),{recursive:true});
  const relocated = api.resolveInstructionSnapshot(relocatedRoot,"demo",f.execute);
  assert.equal(original.digest,relocated.digest);
  f.write("collection/presets/backend.yaml","schema: spec-driven\ncontext: preset context\noperations:\n  apply:\n    guidance: [edited]\n");
  const edited = api.resolveInstructionSnapshot(f.root,"demo", request => request.args[0] === "status" ? f.execute(request) : f.execute(request).replace('"preset","project"','"edited","project"'));
  assert.notEqual(original.digest,edited.digest);
  assert.throws(()=>codec.decodeInstructionSnapshot({...original,context:["tampered"]}),/digest/);
  assert.deepEqual(original.apply.guidance,["preset","project"]);
});
test("snapshot codec rejects unknown fields and invalid operation and provenance shapes", t => {
  const f=fixture(t); assert.equal(typeof api.resolveInstructionSnapshot,"function");
  const snapshot=api.resolveInstructionSnapshot(f.root,"demo",f.execute);
  for (const value of [{...snapshot,extra:true},{...snapshot,version:2},{...snapshot,apply:{...snapshot.apply,extra:true}},{...snapshot,preset:{...snapshot.preset,sha:"bad"}}]) assert.throws(()=>codec.decodeInstructionSnapshot(value));
});
