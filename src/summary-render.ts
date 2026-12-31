import type { SummaryBundle, SummaryNarrative } from "./summary-types.js";

export function renderBasicSummary(bundle: SummaryBundle): string {
  const e = bundle.evidence;
  return [`# Work summary`, `Source: ${bundle.digest}`, `Lifecycle: ${e.lifecycle}`, ...[
    ["Intent", ["intent"]], ["Implemented work", ["work", "repair"]], ["Verification", ["verification", "review"]],
    ["Limitations", ["limitation"]], ["Delivery", ["delivery"]],
  ].flatMap(([title, categories]) => [`## ${title}`, ...e.facts.filter(f => (categories as string[]).includes(f.category))
    .map(f => `- ${f.text} [${f.authority}; ${f.id}]`)]),
  "## Evidence gaps", ...e.gaps.map(g => `- ${g}`), ""].join("\n\n");
}
export function renderNarrative(narrative: SummaryNarrative): string {
  return Object.entries(narrative.sections).map(([name, claims]) => `## ${name}\n\n${claims.length ? claims.map(c =>
    `- ${c.expectedBenefit ? "Expected benefit: " : ""}${c.text} [${c.evidenceIds.join(", ")}]`).join("\n") : "No supported evidence supplied."}`).join("\n\n") + "\n";
}

export function renderDeliveryReport(report: import("./delivery-report.js").DeliveryReport): string {
  const lines = ["# Delivery report", "", ...Object.entries(report.subject).map(([key, value]) => "- " + key + " · " + value),
    "- Report " + report.digest, "- Source " + report.summaryDigest];
  for (const section of ["scope", "requirement links", "scenarios", "scenario tests", "integrated work", "checks", "review and repair", "approved inputs", "actions", "risks", "delivery"]) {
    const rows = report.rows.filter(r => r.section === section);
    lines.push("", "## " + section[0].toUpperCase() + section.slice(1), "");
    if (!rows.length) lines.push("No recorded evidence.");
    for (const row of rows) lines.push("- " + row.claim + " (" + row.authority + ") " + row.refs.map(id => "`" + id + "`").join(" "));
  }
  lines.push("", "## Coverage gaps", "", ...report.gaps.map(g => "- " + g), "", "## Reference index", "");
  for (const r of report.references) lines.push("- " + [r.id, r.repository, r.commit, r.path, r.recordId].filter(Boolean).map(v => "`" + v + "`").join(" "));
  return lines.join("\n") + "\n";
}
