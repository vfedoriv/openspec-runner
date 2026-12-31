import { committedTreeEntries, committedBlob, type ContextFile } from "./openspec-context.js";
import { git } from "./system.js";
import { parseSpecification } from "./specification.js";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { unredirectedPath } from "./platform-paths.js";
import { createHash } from "node:crypto";

export function compareScenarios({ capability, canonical, delta }: { capability: string; canonical?: ContextFile; delta: ContextFile }) {
  const old = parseSpecification(canonical?.content ?? ""), next = parseSpecification(delta.content);
  const findings = [];
  const clean = (s: string) => s.replace(/[\x00-\x1f]/g, "").slice(0, 200);
  for (const r of next.requirements) {
    const prior = old.requirements.filter(o => o.title === r.title);
    const row = { capability, requirement: clean(r.title), after: { path: delta.path, line: r.line }, tasks: r.tasks };
    if (next.requirements.filter(o => o.title === r.title).length > 1) findings.push({ ...row, kind: "unknown" });
    else if (r.section === "removed" || r.section === "added") findings.push({ ...row, kind: r.section });
    else if (r.section !== "modified" || prior.length !== 1) findings.push({ ...row, kind: "unknown" });
    else {
      const before = prior[0].scenarios;
      for (const name of new Set([...before, ...r.scenarios].map(s => s.title))) {
        const a = before.filter(s => s.title === name), b = r.scenarios.filter(s => s.title === name);
        const kind = a.length > 1 || b.length > 1 ? "unknown" : !a.length ? "added" : !b.length ? "omitted" :
          a[0].bodyDigest !== b[0].bodyDigest ? "changed" : undefined;
        if (kind) findings.push({ ...row, kind, scenario: clean(name),
          tasks: [...new Set([...r.tasks, ...b.flatMap(s => s.tasks)])],
          before: a.length ? { path: canonical!.path, line: a[0].line } : undefined,
          after: { path: delta.path, line: b[0]?.line ?? r.line } });
      }
    }
  }
  for (const pair of next.renames) findings.push({ capability, kind: "renamed", requirement: clean(pair.from), to: clean(pair.to), after: { path: delta.path, line: pair.line }, tasks: [] });
  return findings;
}

export function inspectScenarios(root: string, change: string, scope = "local", openspecRoot = "openspec",
  revision = "", files?: ContextFile[], digests?: Record<string, string>) {
  const gaps: string[] = [], findings: ReturnType<typeof compareScenarios> = [];
  const prefix = openspecRoot + "/changes/" + change + "/specs/";
  let remaining = 32 * 1024 * 1024;
  try {
    const live = !revision;
    revision ||= git(root, "rev-parse", "HEAD");
    const read = (path: string) => {
      const entry = committedTreeEntries(root, revision, path).find(e => e.path === path);
      if (!entry || !/^100(644|755)$/.test(entry.mode)) throw Error();
      const size = Number(git(root, "cat-file", "-s", entry.object));
      if (size > 1048576 || (remaining -= size) < 0) throw Error();
      return new TextDecoder("utf8", { fatal: true }).decode(committedBlob({ root, object: entry.object }));
    };
    const paths = digests ? Object.keys(digests) : (files ?? committedTreeEntries(root, revision, prefix.slice(0,-1))).map(f => f.path);
    for (const path of paths.sort()) {
      if (!path.startsWith(prefix) || !path.endsWith("/spec.md")) continue;
      try {
        const capability = path.slice(prefix.length).match(/^([\w-]+)\/spec\.md$/)?.[1];
        if (!capability) throw Error();
        let content: string;
        if (digests) {
          const file = join(root, path);
          if (!unredirectedPath(file) || statSync(file).size > 1048576) throw Error();
          content = readFileSync(file,"utf8").replace(/\r\n/g,"\n");
          if (createHash("sha256").update(content).digest("hex") !== digests[path]) throw Error();
        } else content = files?.find(f => f.path === path)?.content ?? read(path);
        if (Buffer.byteLength(content) > 1048576 || ((files || digests) && (remaining -= Buffer.byteLength(content)) < 0)) throw Error();
        const base = openspecRoot + "/specs/" + capability + "/spec.md";
        const parsed = parseSpecification(content);
        gaps.push(...parsed.gaps);
        let canonical;
        if (parsed.requirements.some(r => r.section === "modified")) {
          try { canonical = { path: base, content: read(base) }; } catch { gaps.push("Canonical spec unavailable for " + capability); }
        }
        findings.push(...compareScenarios({ capability, delta: { path, content }, canonical }));
      } catch { gaps.push("Cannot inspect specification"); }
    }
    if (live && revision !== git(root,"rev-parse","HEAD")) throw Error();
  } catch { findings.length = 0; gaps.push("Planning revision unavailable or changed"); }
  if (findings.some(f => f.kind === "unknown")) gaps.push("Ambiguous or missing baseline");
  return { scope, revision, findings, gaps };
}
