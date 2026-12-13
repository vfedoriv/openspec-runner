import test from "node:test";
import assert from "node:assert/strict";
import { inventory, comparePlans } from "../dist/plan-diff.js";
import { tasksFrom } from "../dist/plan.js";

test("checkbox progress is ignored but task edits propagate to dependents", () => {
  const text = "- [ ] 1.1 First\n- [ ] 2.1 Second\n- [ ] 3.1 Third";
  const make = (content = text, rules = "old") => inventory({
    fingerprint: "fixture", relativeDir: "openspec/changes/demo", tasks: tasksFrom(content),
    assignments: { "1.1": { dependsOn: [] }, "2.1": { dependsOn: content.includes("First") ? ["1.1"] : [] }, "3.1": { dependsOn: [] } },
  }, [{ path: "openspec/changes/demo/tasks.md", content }, { path: "openspec/config.yaml", content: rules }]);
  const diff = after => comparePlans(make(), after, ["1.1"]);
  assert.deepEqual(diff(make(text.replace("[ ]", "[x]"))).entries, []);
  assert.deepEqual(diff(make(text.replace("First", "Edited"))).affected, ["1.1", "2.1"]);
  assert.match(diff(make(text.slice(text.indexOf("\n")))).warnings.join(" "), /satisfied/);
  assert.deepEqual(diff(make(text, "new")).affected, ["1.1", "2.1", "3.1"]);
});
