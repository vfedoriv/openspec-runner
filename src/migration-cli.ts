import { parseArgs } from "node:util";
import { prepareImport, publicResult } from "./migration-plan.js";
import type { Result } from "./migration-types.js";

/** Execute the currently shipped read-only migration command. */
export function runMigration(args: string[]): Result {
  let values: Record<string, unknown>;
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        store: { type: "string" },
        map: { type: "string" },
        file: { type: "string" },
        json: { type: "boolean" },
      },
    }));
  } catch {
    throw new Error("Invalid store migrate plan arguments. Use store migrate plan --store PATH --map FILE --file FILE [--json]");
  }
  if (positionals.length !== 1 || positionals[0] !== "plan" || typeof values.store !== "string" ||
      typeof values.map !== "string" || typeof values.file !== "string")
    throw new Error("Use store migrate plan --store PATH --map FILE --file FILE [--json]");
  try {
    return publicResult(prepareImport({ store: values.store, map: values.map, file: values.file }));
  } catch {
    throw new Error("Unable to prepare this migration plan. Check the selection, machine map, Store checkout, and selected local branches, then rerun the plan.");
  }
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
  return [`Store migration plan: ${result.migrationId} (${result.state})`, "", ...humanValue(result, 0)].join("\n");
}
