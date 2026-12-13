import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const api = await import("../dist/openspec-presets.js").catch(() => ({}));
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "preset-selection-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, text) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), text); };
  write("openspec/config.yaml", "presets:\n  - path: ../collection\n    use: [backend]\n");
  write("collection/presets/backend.yaml", "schema: spec-driven\n");
  write("openspec/changes/demo/.openspec.yaml", "preset: backend\n");
  write("openspec/changes/demo/tasks.md", "- [ ] 1.1 Deliver\n");
  const execute = ({args}) => args[0] === "--version" ? "2.4.0" : JSON.stringify({ changeName: "demo", schemaName: "spec-driven", root: { path: root }, preset: "backend", artifacts: [{id: "tasks", outputPath: "tasks.md"}] });
  return { root, write, execute };
}
test("an inherited schema is valid only for a verified preset", t => {
  const f = fixture(t);
  assert.equal(typeof api.inspectPreset, "function");
  const selected = api.inspectPreset(f.root, "demo", f.execute);
  assert.equal(selected.schema, "spec-driven"); assert.equal(selected.preset.name, "backend");
  f.write("openspec/changes/demo/.openspec.yaml", "schema: spec-driven\n");
  const explicitSchema = api.inspectPreset(f.root, "demo", ({args}) => args[0] === "--version" ? "2.4.0" : JSON.stringify({schemaName: "spec-driven", root:{path:f.root}, artifacts:[{id:"tasks",outputPath:"tasks.md"}]}));
  assert.equal(explicitSchema.preset, undefined);
  const unsupportedTasks = assert.throws;
  assert.throws(() => api.inspectPreset(f.root, "demo", ({args}) => args[0] === "--version" ? "2.4.0" : JSON.stringify({schemaName:"spec-driven",root:{path:f.root}, artifacts:[{id:"tasks",outputPath:"work.md"}]})), error => error.code === "unsupported-task-source");
});
test("preset inspection rejects duplicate links, stale roots and missing selected links", t => {
  const f = fixture(t);
  assert.equal(typeof api.inspectPreset, "function");
  assert.throws(() => api.inspectPreset(f.root,"demo", ({args}) => args[0] === "--version" ? "2.4.0" : JSON.stringify({schemaName:"spec-driven",root:{path:tmpdir()}})), /root/);
  f.write("openspec/config.yaml", "presets:\n  - path: ../collection\n    use: [backend]\n  - path: ../other\n    use: [backend]\n");
  assert.throws(() => api.inspectPreset(f.root,"demo", f.execute), /Duplicate|duplicate/);
  f.write("openspec/config.yaml", "schema: spec-driven\n");
  assert.throws(() => api.inspectPreset(f.root,"demo", f.execute), /link/);
});

test("inspection rejects redirected planning roots and incompatible checkbox sources",t=>{
 const f=fixture(t);
 const base=JSON.parse(f.execute({args:["status"]}));
 for(const extra of [{planningHome:{root:tmpdir()}},{changeRoot:join(tmpdir(),"changes/demo")}]) assert.throws(()=>api.inspectPreset(f.root,"demo",({args})=>args[0]==="--version"?"2.4.0":JSON.stringify({...base,...extra})),/root|project|change/i);
 for(const text of ["", "- [ ] 1.1 Good\n- [ ] Unnumbered\n", "- [ ] 1.1 One\n- [ ] 1.1 Duplicate\n", "```\n- [ ] 1.1 Fenced\n```\n"]){f.write('openspec/changes/demo/tasks.md',text);assert.throws(()=>api.inspectPreset(f.root,'demo',f.execute),error=>error.code==='unsupported-task-source');}
});
