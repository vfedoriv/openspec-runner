import { parseArgs } from "node:util";
import { prepareImport, publicResult } from "./migration-plan.js";
import type { Result } from "./migration-types.js";

import { importSelection } from "./migration-publish.js";
import { prepareCleanup, finalizeComponent } from "./migration-cleanup.js";
import { recoverOperation } from "./migration-recover.js";
import { verifyImport } from "./migration-verify.js";
import { summarizeMigration, deliveryResult, deliveryReadyResult } from "./migration-status.js";

function executeMigration(args: string[]): Result {
  const strings = ["store", "map", "file", "component", "confirm", "supersede", "operation", "review-ref"];
  const booleans = ["json", "candidate", "delivery", "dry-run", "abandon"];
  const options = Object.fromEntries([...strings.map(key => [key, { type: "string" as const }]), ...booleans.map(key => [key, { type: "boolean" as const }])]);
  const { values: parsedValues, positionals, tokens } = parseArgs({ args, allowPositionals: true, tokens: true, options });
  const values: Record<string, unknown> = parsedValues;
  const seen = new Set<string>();
  for (const token of tokens) if (token.kind === "option") {
    if (seen.has(token.name)) throw new Error(`Duplicate migration option: --${token.name}`);
    seen.add(token.name);
  }
  const [action, id] = positionals;
  const allowed: Record<string, string[]> = {
    plan: ["file"], import: ["file", "confirm"], status: ["component"],
    verify: ["component", "candidate", "delivery", "review-ref"],
    finalize: ["component", "dry-run", "confirm", "supersede"], recover: ["operation", "dry-run", "confirm", "abandon"],
  };
  if (!allowed[action] || positionals.length !== (["plan", "import"].includes(action) ? 1 : 2) ||
      typeof values.store !== "string" || typeof values.map !== "string" ||
      [...seen].some(key => !["store", "map", "json", ...allowed[action]].includes(key))) throw new Error("Invalid store migrate action or options.");
  const text = (key: string): string => { const value = values[key]; if (typeof value !== "string" || !value) throw new Error(`Require --${key}.`); return value; };
  const location = { store: text("store"), map: text("map") };
  const lookup = { ...location, id, ...(values.component ? { component: text("component") } : {}) };
  if (action === "plan") return publicResult(prepareImport({ ...location, file: text("file") }));
  if (action === "import") return importSelection({ ...location, file: text("file"), confirm: text("confirm") });
  if (action === "status") return summarizeMigration(lookup);
  if (action === "verify") {
    if (values.candidate && (values.delivery || values.component || values["review-ref"]) || values.delivery && values["review-ref"]) throw new Error("Conflicting verification options.");
    if (values["review-ref"]) return deliveryReadyResult({ ...lookup, component: text("component"), ref: text("review-ref") });
    if (values.delivery) return deliveryResult(lookup);
    const proof = verifyImport({ ...lookup, candidate: values.candidate === true });
    return { version: 1, action: "verify", migrationId: id, state: proof.findings.some(item => item.severity === "blocker") ? "blocked" : values.candidate ? "import_prepared" : "store_verified",
      components: {}, findings: proof.findings, nextActions: [], observedHeads: { store: proof.revision }, effects: [],
      scope: lookup.component ? [lookup.component] : Object.keys(proof.receipt.components), verifiedComponentIds: proof.verifiedComponentIds };
  }
  if (Boolean(values["dry-run"]) === Boolean(values.confirm)) throw new Error("Require exactly one of --dry-run and --confirm.");
  if (action === "finalize") {
    const input = { ...lookup, component: text("component"), ...(values.supersede ? { supersede: text("supersede") } : {}) };
    return values["dry-run"] ? { ...publicResult(prepareCleanup(input)), action: "finalize" } : finalizeComponent({ ...input, confirm: text("confirm") });
  }
  return { ...recoverOperation({ ...lookup, operation: text("operation"), ...(values.abandon ? { abandon: true } : {}),
    ...(values["dry-run"] ? { dryRun: true as const } : { confirm: text("confirm") }) }), action: "recover" };
}

/** Apply the shared public serializer to live observations and diagnostics. */
export function runMigration(args: string[]): Result {
  let result: Result;
  try { result = executeMigration(args); } catch {
    if (args[0] === "plan") throw new Error("Unable to verify store migrate plan. Use store migrate plan --store PATH --map FILE --file FILE [--json]; check the local selection, map, and selected branches.");
    throw new Error("Migration request could not be verified. Check the action, required options, local map, selected branches, and migration evidence.");
  }
  const clean = publicResult({ migrationId: result.migrationId, files: [], diffs: [], observations: Object.values(result.components),
    findings: result.findings, scope: result.scope, observedHeads: result.observedHeads });
  return { ...result, components: clean.components, findings: clean.findings };
}

export function migrationExitCode(result: Result): number {
  if (result.action === "status") return 0;
  return ["blocked", "uncertain", "recovery_required", "recovery_blocked"].includes(result.state) || result.findings.some(item => item.severity === "blocker") ? 1 : 0;
}

function humanValue(value: unknown, depth: number, key?: string): string[] {
  const indent = "  ".repeat(depth);
  const prefix = key === undefined ? indent : `${indent}${key}:`;
  if (typeof value === "string" && value.includes("\n")) {
    const lines = value.replace(/\r\n?/g, "\n").split("\n");
    const trailingNewlines = /\n+$/.exec(value)?.[0].length ?? 0;
    const style = trailingNewlines === 0 ? "|-" : trailingNewlines === 1 ? "|" : "|+";
    return [`${prefix} ${style}`, ...lines.map(line => `${indent}  ${line}`)];
  }
  if (value === null || typeof value !== "object")
    return [`${prefix} ${JSON.stringify(value)}`];
  if (Array.isArray(value)) {
    if (!value.length) return [`${prefix} []`];
    const output = [prefix];
    for (const item of value) {
      if (item && typeof item === "object") {
        output.push(`${indent}  -`);
        output.push(...humanValue(item, depth + 2));
      } else output.push(`${indent}  - ${JSON.stringify(item)}`);
    }
    return output;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (!entries.length) return [`${prefix} {}`];
  const output = key === undefined ? [] : [prefix];
  for (const [childKey, childValue] of entries) output.push(...humanValue(childValue, depth + (key === undefined ? 0 : 1), childKey));
  return output;
}

/** Render every field from the same sanitized result used by --json. */
export function renderMigration(result: Result): string {
  return [`Store migration ${result.action}: ${result.migrationId} (${result.state})`, "", ...humanValue(result, 0)].join("\n");
}
