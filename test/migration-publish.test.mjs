import test from "node:test";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { migrationFixture } from "./helpers/migration-fixture.mjs";
import { prepareImport } from "../dist/migration-plan.js";
import { importSelection, publishCandidate } from "../dist/migration-publish.js";
import { verifyImport, verifyTree } from "../dist/migration-verify.js";

test("one import creates one isolated review ref", t => {
  const f = migrationFixture(t, ["one", "two", "three"]);
  const input = { ...f.input, confirm: prepareImport(f.input).token };
  const roots = [f.store, ...Object.values(f.roots)];
  const before = roots.map(root => ({head:f.git(root,"rev-parse","HEAD"),index:readFileSync(join(root,".git/index"))}));
  const r = importSelection(input);
  assert.equal(r.state,"import_prepared");
  roots.forEach((root,i) => { assert.equal(f.git(root,"rev-parse","HEAD"),before[i].head); assert.deepEqual(readFileSync(join(root,".git/index")),before[i].index); });
  assert.deepEqual(importSelection(input).effects,[]);
  assert.equal(verifyImport({...f.lookup,candidate:true}).verifiedComponentIds.length,3);
  assert.equal(importSelection({...input,confirm:"wrong"}).state,"blocked");
});

test("occupied refs and stale source observations never publish", t => {
  const f = migrationFixture(t,["one"]);
  const p = prepareImport(f.input);
  f.git(f.store,"update-ref",p.candidate.expectedAbsentRef,p.candidate.parent);
  assert.equal(importSelection({...f.input,confirm:p.token}).state,"blocked");
  f.git(f.store,"update-ref","-d",p.candidate.expectedAbsentRef);
  writeFileSync(join(f.roots.one,"openspec/specs/one.md"),"changed");
  assert.equal(importSelection({...f.input,confirm:p.token}).state,"blocked");
});

test("hooks are disabled and linked checkouts preserve the real index", t => {
  const f = migrationFixture(t,["pkg"]);
  const hook = join(f.store,".git/hooks/reference-transaction");
  const linked = join(f.dir,"linked store");
  f.git(f.store,"worktree","add","--detach",linked);
  writeFileSync(hook,"#!/bin/sh\nexit 1\n",{mode:0o755});
  const map = JSON.parse(readFileSync(f.mapPath,"utf8"));
  map["store-repo"] = relative(f.dir,linked);
  writeFileSync(f.mapPath,JSON.stringify(map));
  const input = {...f.input,store:linked};
  const before = readFileSync(f.git(linked,"rev-parse","--git-path","index"));
  assert.equal(importSelection({...input,confirm:prepareImport(input).token}).state,"import_prepared");
  assert.deepEqual(readFileSync(f.git(linked,"rev-parse","--git-path","index")),before);
});

test("interruption on either side of publication requires recovery and reports observed refs", t => {
  for (const boundary of ["intent","built","publishing","published"]) {
    const f = migrationFixture(t,["pkg"],{id:`stop-${boundary}`});
    const p = prepareImport(f.input);
    const result = publishCandidate({scope:p.candidate.guardScope,confirm:p.token,preview:()=>prepareImport(f.input),
      validate:(candidate,commit)=>verifyTree(candidate.guardScope,commit,"candidate"),
      stage:stage=>{if(stage===boundary) throw new Error("interrupted");}});
    assert.equal(result.state,"recovery_required");
    assert.equal(result.effects.length,boundary === "published" ? 1 : 0);
    assert.equal(importSelection({...f.input,confirm:p.token}).state,"recovery_required");
  }
});

test("mutation after object validation and missing author identity cannot publish", t => {
  const f = migrationFixture(t,["pkg"]);
  const p = prepareImport(f.input);
  const r = publishCandidate({scope:p.candidate.guardScope,confirm:p.token,preview:()=>prepareImport(f.input),
    validate:(candidate,commit)=>verifyTree(candidate.guardScope,commit,"candidate"),
    stage:stage=>{if(stage==="built") writeFileSync(join(f.roots.pkg,"openspec/specs/pkg.md"),"modified");}});
  assert.equal(r.state,"recovery_required");
  assert.deepEqual(r.effects,[]);
  const other = migrationFixture(t,["one"]);
  other.git(other.store,"config","user.name","");
  other.git(other.store,"config","user.email","");
  const q = prepareImport(other.input);
  assert.equal(importSelection({...other.input,confirm:q.token}).state,"blocked");
});


test("two competing processes create at most one review ref", async t => {
  const f = migrationFixture(t,["pkg"]);
  const input = {...f.input,confirm:prepareImport(f.input).token};
  const url = new URL("../dist/migration-publish.js",import.meta.url).href;
  const run = () => new Promise((resolve,reject) => {
    const child = spawn(process.execPath,["--input-type=module","-e",`import {importSelection} from ${JSON.stringify(url)}; process.stdout.write(JSON.stringify(importSelection(${JSON.stringify(input)})));`],{stdio:["ignore","pipe","pipe"]});
    let out="",err="";
    child.stdout.on("data",x=>out+=x);child.stderr.on("data",x=>err+=x);
    child.on("error",reject);child.on("close",code=>{if(code) reject(new Error(err));else resolve(JSON.parse(out));});
  });
  const results = await Promise.all([run(),run()]);
  assert.equal(results.reduce((sum,r)=>sum+r.effects.length,0),1);
  assert.equal(verifyImport({...f.lookup,candidate:true}).verifiedComponentIds.length,1);
});

test("one invalid project blocks the entire selected group", t => {
  const f = migrationFixture(t,["good","invalid"]);
  f.commit(f.roots.invalid,{"openspec/config.yaml":"schema: [broken\n"});
  const p = prepareImport(f.input);
  assert.equal(p.token,undefined);
  const result = importSelection({...f.input,confirm:"unapproved"});
  assert.equal(result.state,"blocked");
  assert.deepEqual(result.effects,[]);
  assert.equal(f.git(f.store,"for-each-ref","--format=%(refname)","refs/heads/migration/"),"");
});
