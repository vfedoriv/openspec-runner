import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerHarness } from "../dist/harnesses/registry.js";
import { modelCatalog } from "../dist/model-catalog.js";
test("catalog keeps offline selectors, declared capacity and discovery provenance separate without writing", async () => {
 const root=mkdtempSync(join(tmpdir(),"catalog-")); let fail=false;
 registerHarness({id:"codex-fixture-policy",models:async()=>{if(fail)throw Error("offline");return {status:"available",exhaustive:false,models:[{model:"opaque/id",displayName:"Provider label",discoveredContextWindowTokens:100000}]};}});
 try {
 const options={models:[{selector:"opaque/id",label:"Editable label",declaredContextWindowTokens:200000,allowDefaultEffort:true},{selector:"offline/id",allowDefaultEffort:true}],savedSelectors:["saved/id"]};
 const catalog=await modelCatalog("codex-fixture-policy",root,undefined,false,options);
 assert.equal(catalog.exhaustive,false);
 const row=catalog.entries.find(e=>e.selector==="opaque/id");
 assert.equal(row.label,"Editable label"); assert.equal(row.discoveredContextWindowTokens,100000);assert.equal(row.declaredContextWindowTokens,200000);
 assert.deepEqual(row.provenance,["configured","discovered"]);
 fail=true;const offline=await modelCatalog("codex-fixture-policy",root,undefined,false,options);
 assert.equal(offline.status,"unavailable");assert.deepEqual(offline.entries.map(e=>e.selector),["opaque/id","offline/id","saved/id"]);
 assert.deepEqual(readdirSync(root),[]);assert.equal(offline.entries[1].declaredContextWindowTokens,undefined);assert.equal(offline.entries[0].discoveredContextWindowTokens,undefined);assert.equal(offline.exhaustive,false);
 }finally{rmSync(root,{recursive:true,force:true});}
});
