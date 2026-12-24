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
