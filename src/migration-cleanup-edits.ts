import { createHash } from "node:crypto";
import type { Blob, Edit, Finding, Receipt } from "./migration-types.js";

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const start = "<!-- openspec-runner:migration -->";
const end = "<!-- /openspec-runner:migration -->";
const order = (a: { path: string }, b: { path: string }) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path));

/** Pure byte projection shared by preparation and historical delivery reproduction. */
export function projectCleanupEdits(all: readonly Blob[], receipt: Receipt, component: string): { edits: Edit[]; docs: string[]; findings: Finding[] } {
  const findings: Finding[] = [];
  const edits: Edit[] = all.filter(blob => blob.path.startsWith("openspec/")).map(before => ({ path: before.path, before, after: null, reason: "Remove the exact inventoried planning file after Store delivery." }));
  const docs = ["AGENTS.md", ...["README.md", "CLAUDE.md"].filter(path => all.some(blob => blob.path === path && /openspec/i.test(blob.bytes.toString("utf8"))))];
  for (const path of docs) {
    const before = all.find(blob => blob.path === path) ?? null;
    if (before && !["100644", "100755"].includes(before.mode)) throw new Error(`Resolve redirected guidance ${path}.`);
    const text = before ? new TextDecoder("utf-8", { fatal: true }).decode(before.bytes) : "";
    const starts = text.split(start).length - 1, ends = text.split(end).length - 1;
    if (starts !== ends || starts > 1 || starts === 1 && text.indexOf(start) > text.indexOf(end)) throw new Error(`Resolve malformed migration markers in ${path}.`);
    const nl = text.includes("\r\n") ? "\r\n" : "\n";
    const block = [start, `Migration: ${receipt.migrationId}; component: ${component}.`,
      `Planning ownership: Store ${receipt.storeRepository}, branch ${receipt.storeBranch}, path components/${component}/openspec/.`,
      `Read and edit planning in the Store. Historical archives are in components/${component}/openspec/changes/archive/.`,
      `Receipt: runner/migrations/${receipt.migrationId}/import.json. Review documentation and tests before delivering this transition.`, end].join(nl);
    const next = starts ? text.slice(0, text.indexOf(start)) + block + text.slice(text.indexOf(end) + end.length) : text + (text && !text.endsWith("\n") ? nl : "") + block + nl;
    const outside = starts ? text.slice(0, text.indexOf(start)) + text.slice(text.indexOf(end) + end.length) : text;
    outside.split(/\r?\n/).forEach((line, index) => { if (/openspec/i.test(line)) findings.push({ code: "stale_source_guidance", severity: "warning", phase: "cleanup", scope: "component", component, path,
      remediation: `Review existing OpenSpec prose at line ${index + 1}; confirmation acknowledges documentation review.` }); });
    const bytes = Buffer.from(next);
    const after: Blob = { path, mode: before?.mode ?? "100644", bytes, digest: sha(bytes) };
    edits.push({ path, before, after, reason: "Record reviewed Store planning ownership in managed guidance." });
  }
  edits.sort(order);
  return { edits, docs, findings };
}
