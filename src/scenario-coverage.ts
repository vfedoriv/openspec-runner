import { hashParts } from "./lifecycle-actions.js";
import { parseSpecification, title } from "./specification.js";
import { committedTreeEntries, committedBlob, type ContextFile } from "./openspec-context.js";
import type { VerificationRun } from "./verification-runs.js";
import type { Runner } from "./runner.js";

function valid(s: unknown): s is string {
  return typeof s === "string" && !!s.trim() && !/[\x00-\x1f]/.test(s);
}
function testKey(t: any, result = false) {
  if (!valid(t.name) || (t.classname !== undefined && t.classname !== "" && !valid(t.classname)) ||
      Object.keys(t).some(k => !["name","classname"].includes(k) && !(result && k === "outcome"))) throw Error();
  return hashParts("test", t.classname ?? "", t.name);
}
export type NamedResults = { status: "absent" | "invalid" | "reported"; cases: { key: string; outcome: string }[] };
export function parseNamedResults(stdout: string): NamedResults {
  const prefix = "OPENSPEC_RUNNER_RESULTS_V1=";
  const lines = stdout.split(/\r?\n/).filter(l => l.startsWith(prefix));
  if (!lines.length) return { status: "absent", cases: [] };
  try {
    if (lines.length !== 1 || Buffer.byteLength(lines[0]) > 1048576) throw Error();
    const obj = JSON.parse(lines[0].slice(prefix.length));
    if (Object.keys(obj).length !== 1 || !Array.isArray(obj.tests) || obj.tests.length > 5000) throw Error();
    return { status: "reported", cases: obj.tests.map((t: any) => {
      if (!["passed","failed","error","skipped"].includes(t.outcome)) throw Error();
      return { key: testKey(t,true), outcome: t.outcome };
    }) };
  } catch { return { status: "invalid", cases: [] }; }
}
export type Link = { id: string; path: string; line: number; tasks: string[]; tests: string[]; mapping: string };
export function buildScenarioIndex(files: ContextFile[], dir: string, scope: string) {
  const rows: Link[] = [], gaps: string[] = [], mappings = new Map<string,string[]>();
  const key = (cap: string, req: string, scenario: string) => hashParts(scope, cap, title(req), title(scenario));
  const file = files.find(f => f.path === dir + "/scenario-tests.json");
  if (file) try {
    if (Buffer.byteLength(file.content) > 1048576) throw Error();
    const obj = JSON.parse(file.content);
    if (Object.keys(obj).length !== 1 || !Array.isArray(obj.scenarios)) throw Error();
    for (const item of obj.scenarios) {
      if (![item.capability,item.requirement,item.scenario].every(valid) || Object.keys(item).length !== 4 ||
          !Array.isArray(item.tests) || !item.tests.length) throw Error();
      const id = key(item.capability,item.requirement,item.scenario);
      const tests = item.tests.map((t: unknown) => testKey(t));
      mappings.set(id, mappings.has(id) || new Set(tests).size !== tests.length ? [] : tests);
    }
  } catch { mappings.clear(); gaps.push("Invalid scenario mapping"); }
  for (const { path, content } of files) {
    if (!path.startsWith(dir + "/specs/")) continue;
    const cap = path.slice(dir.length).match(/^\/specs\/([\w-]+)\/spec\.md$/)?.[1];
    if (!cap) continue;
    const parsed = parseSpecification(content);
    gaps.push(...parsed.gaps);
    const counts = new Map<string,number>();
    for (const r of parsed.requirements) counts.set(r.title,(counts.get(r.title) ?? 0) + 1);
    for (const r of parsed.requirements) {
      if (r.section === "removed") continue;
      for (const s of r.scenarios) {
        const id = key(cap,r.title,s.title), tests = mappings.get(id);
        rows.push({ id, path, line:s.line, tasks:[...new Set([...r.tasks,...s.tasks])], tests:tests ?? [],
          mapping: counts.get(r.title) !== 1 ? "ambiguous" : !tests ? "unmapped" : tests.length ? "mapped" : "ambiguous" });
      }
    }
  }
  const seen = new Map<string,Link>();
  for (const row of rows) {
    const prior = seen.get(row.id);
    if (prior) prior.mapping = row.mapping = "ambiguous";
    seen.set(row.id,row);
    mappings.delete(row.id);
  }
  if (mappings.size) gaps.push("Unresolved scenario test mapping");
  return { rows, gaps };
}

export function scenarioIndex(runner: Runner, change: string, head: string, archived?: string) {
  const selected = runner.execution?.planningSource;
  const source = selected?.kind === "store" ? selected : undefined;
  const dir = archived ?? (source?.openspecRoot ?? "openspec") + "/changes/" + change;
  try {
    const root = runner.repo.root;
    const files = source?.files ?? committedTreeEntries(root,head,dir)
      .filter(e => e.path === dir + "/scenario-tests.json" || e.path.startsWith(dir + "/specs/") && e.path.endsWith("/spec.md"))
      .map(e => {
        if (!/^100(644|755)$/.test(e.mode)) throw Error();
        return { path:e.path, content:new TextDecoder("utf8",{fatal:true}).decode(committedBlob({root,object:e.object})) };
      });
    return buildScenarioIndex(files, dir, hashParts("local", source?.repository, source?.openspecRoot, change, runner.execution?.store?.featureId, runner.execution?.store?.assignmentId));
  } catch { return { rows: [], gaps:["Scenario inputs unavailable"] }; }
}
export function readingList(runner: Runner, change: string, head: string, task?: string) {
  const rows = scenarioIndex(runner,change,head).rows.filter(r => !task || r.tasks.includes(task));
  const refs = rows.filter(r => /^[\w./-]+$/.test(r.path)).slice(0,12).map(r => r.path + ":" + r.line);
  return refs.length ? "\nRelevant scenario locations: " + refs.join(", ") : "";
}

export function projectCoverage(rows: Link[], head: string, run?: VerificationRun) {
  const observations = run?.observations ?? [];
  const cases = new Map<string,string[]>();
  for (const o of observations) for (const c of o.named?.cases ?? []) {
    const values = cases.get(c.key) ?? [];
    values.push(c.outcome);
    cases.set(c.key,values);
  }
  const freshness = !observations.length || observations.some(o => o.basis === "uncertain") ? "unknown" :
    observations.some(o => o.basis === "merge-tree") ? "pre-commit" :
    observations.every(o => o.head === head) ? "current" : "stale";
  const complete = observations.length === run?.expectedCount && observations.every(o =>
    o.exitCode === 0 && o.outcome === "passed" && o.named?.status !== "invalid");
  return rows.map(({ id,path,line,mapping,tests }) => {
    let missing = 0, ambiguous = 0, failed = 0, skipped = 0;
    for (const test of tests) {
      const values = cases.get(test);
      if (!values) missing++;
      else if (values.length > 1) ambiguous++;
      else if (values[0] === "skipped") skipped++;
      else if (values[0] !== "passed") failed++;
    }
    const outcome = mapping !== "mapped" || !observations.length ? "unknown" : failed ? "failed" :
      ambiguous ? "ambiguous" : skipped ? "skipped" : missing ? "missing" :
      tests.length && complete && freshness === "current" ? "passed" : "unknown";
    return { id,path,line,mapping,freshness,outcome,missing,ambiguous,failed,skipped,runId:run?.id };
  });
}
