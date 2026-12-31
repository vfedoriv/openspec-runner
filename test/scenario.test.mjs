import test from "node:test";
import assert from "node:assert/strict";
const body = "## MODIFIED Requirements\r\n### Requirement: Login\nTasks: 1.1\n~~~md\n### Requirement: Fake\n~~~\n#### Scenario: Reject\nTask: 1.2";
test("examples and task scope", async () => {
  const { parseSpecification } = await import("../dist/specification.js");
  const { requirements } = parseSpecification(body);
  assert.equal(requirements.length, 1);
  assert.deepEqual(requirements[0].tasks, ["1.1"]);
  assert.deepEqual(requirements[0].scenarios[0].tasks, ["1.2"]);
});
test("omission before approval", async () => {
  const { compareScenarios } = await import("../dist/scenario-diff.js");
  const delta = { path: "spec.md", content: body };
  assert.equal(compareScenarios({ capability:"auth", delta, canonical:{...delta,content:body+"\n#### Scenario: Lost"} })[0].kind,"omitted");
});
test("check results distinguish failure and success", async () => {
  const { executeChecks } = await import("../dist/verification-runs.js");
  const input={cwd:process.cwd(),commands:[[process.execPath,"-e",""]],phase:"final"};
  assert.equal(executeChecks(input).observations[0].exitCode,0);
  assert.throws(()=>executeChecks({...input,commands:[[process.execPath,"-e","process.exit(7)"]]}));
});
