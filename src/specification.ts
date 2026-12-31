import { createHash } from "node:crypto";
export function markdownLines(text: string) {
  const lines: { raw: string; line: number; quoted: boolean }[] = [];
  let fence = "", depth = 0;
  text.split(/\r\n?|\n/).forEach((raw, index) => {
    const prefix = raw.match(/^(?:\s*>\s*)+/)?.[0] ?? "";
    const level = prefix.split(">").length - 1;
    const value = raw.slice(prefix.length).trim();
    if (level < depth) fence = "";
    if (!level && /^(    |\t)/.test(raw)) return;
    if (fence) {
      if (level === depth && value.startsWith(fence) && [...value].every(c => c === fence[0])) fence = "";
      return;
    }
    fence = value.match(/^(\x60{3,}|~{3,})/)?.[0] ?? "";
    depth = level;
    if (!fence) lines.push({ raw, line: index + 1, quoted: !!level });
  });
  return lines;
}
export const title = (s: string) => s.replace(/\s+#+\s*$/, "").trim().replace(/\s+/g, " ");
type Heading = { line: number; title: string; tasks: string[] };
type Scenario = Heading & { bodyDigest: string };
type Requirement = Heading & { section: string; scenarios: Scenario[] };
export function parseSpecification(text: string) {
  const requirements: Requirement[] = [], gaps: string[] = [];
  const renames: { from: string; to: string; line: number }[] = [];
  const lines = text.split(/\r\n?|\n/);
  let section = "other", req: Requirement | undefined, scenario: Scenario | undefined;
  let from = "";
  const metadata = new Set<number>();
  function finish(end: number) {
    if (scenario) scenario.bodyDigest = createHash("sha256").update(lines.slice(scenario.line, end)
      .filter((_, i) => !metadata.has(scenario!.line + i + 1)).join("\n").trim()).digest("hex");
    scenario = undefined;
  }
  for (const { raw, line, quoted } of markdownLines(text)) {
    if (quoted || /^(    |\t)/.test(raw)) continue;
    const value = title(raw);
    const level = value.match(/^(#{1,4})\s/)?.[1].length;
    if (level) {
      finish(line - 1);
      if (level <= 3) req = undefined;
      if (level <= 2) section = value.match(/^## (ADDED|MODIFIED|REMOVED|RENAMED) Requirements$/)?.[1].toLowerCase() ?? "other";
      const r = value.match(/^### Requirement: *(.+)/);
      const s = value.match(/^#### Scenario: *(.+)/);
      if (r) requirements.push(req = { title: r[1], line, section, tasks: [], scenarios: [] });
      if (s && req) req.scenarios.push(scenario = { title: s[1], line, tasks: [], bodyDigest: "" });
      else if (s) gaps.push("Orphan scenario at " + line);
      continue;
    }
    const pair = section === "renamed" && value.match(/^- (FROM|TO): \x60?### Requirement: (.+)$/);
    if (pair) {
      const name = pair[2].replace(/\x60$/, "");
      if (pair[1] === "FROM") from = name;
      else if (from) { renames.push({ from, to: name, line }); from = ""; }
      else gaps.push("Incomplete rename");
    }
    const ids = raw.match(/^\s*(?:-\s*)?Tasks?:\s*(\d+(?:\.\d+)*(?:\s*,\s*\d+(?:\.\d+)*)*)\s*$/);
    const owner = scenario ?? req;
    if (owner && ids) {
      metadata.add(line);
      owner.tasks = [...new Set([...owner.tasks, ...ids[1].split(/\s*,\s*/)])];
    }
  }
  finish(lines.length);
  if (from) gaps.push("Incomplete rename");
  return { requirements, renames, gaps };
}
