import { getHarness } from "./harnesses/registry.js";
import type { PolicyModel } from "./model-policy-types.js";
import type { CopilotContextTier, ContextWindowCapability } from "./harnesses/types.js";

export type CatalogProvenance = "discovered" | "example" | "configured" | "saved";
export interface CatalogEntry {
  selector: string;
  label?: string;
  providerLabel?: string;
  source: CatalogProvenance;
  provenance: CatalogProvenance[];
  hidden?: boolean;
  efforts?: string[];
  contextTiers?: CopilotContextTier[];
  defaultEffort?: string;
  effortSupport?: "supported" | "unsupported" | "unknown";
  discoveredContextWindowTokens?: number;
  declaredContextWindowTokens?: number;
  contextWindow?: ContextWindowCapability;
}
export interface ModelCatalog {
  harness: string;
  status: "available" | "unavailable" | "partial";
  exhaustive: boolean;
  reason?: string;
  entries: CatalogEntry[];
  scope: string;
  fetchedAt: string;
}
export interface ModelCatalogOptions { models?: PolicyModel[]; savedSelectors?: string[] }
const selectorText = (value: unknown): value is string => typeof value === "string" && !!value.trim() && !/[\x00-\x1f\x7f]/.test(value);
const capacity = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
/** Discovery is read-only; callers supply policy/manual rows and saved selectors separately. */
export async function modelCatalog(harness: string, cwd = process.cwd(), configured?: string, includeHidden = false, options: ModelCatalogOptions = {}): Promise<ModelCatalog> {
  const adapter = getHarness(harness);
  const entries = new Map<string, CatalogEntry>();
  const add = (selector: string, source: CatalogProvenance, fields: Partial<CatalogEntry> = {}) => {
    if (!selectorText(selector)) return;
    const previous = entries.get(selector);
    entries.set(selector, { ...previous, selector, source, ...fields, provenance: [...new Set([...(previous?.provenance ?? []), source])] });
  };
  if (configured && configured !== "session") add(configured, "configured");
  // VS Code remains outside policy controls.
  const policySupported = harness !== "copilot-vscode";
  if (policySupported) {
    for (const model of options.models ?? []) add(model.selector, "configured", { label: model.label, declaredContextWindowTokens: model.declaredContextWindowTokens });
    for (const saved of options.savedSelectors ?? []) add(saved, "saved");
  }
  try {
    const result = await adapter.models({ includeHidden, discover: true, cwd });
    const seeds = [...entries.values()]; entries.clear();
    for (const example of result.examples ?? []) add(example, "example");
    for (const seed of seeds) {
      const previous = entries.get(seed.selector);
      entries.set(seed.selector, { ...previous, ...seed, provenance: [...new Set([...(previous?.provenance ?? []), ...seed.provenance])] });
    }
    for (const model of result.models ?? []) {
      if (!model || typeof model !== "object") continue;
      const row = model as Record<string, unknown>;
      const selector = row.model ?? row.id;
      if (!selectorText(selector) || !includeHidden && row.hidden === true) continue;
      const effortDisabled = harness === "copilot-vscode";
      const efforts = !effortDisabled && Array.isArray(row.supportedReasoningEfforts)
        ? row.supportedReasoningEfforts.flatMap((value: unknown) => {
          const effort = typeof value === "object" && value !== null ? (value as Record<string, unknown>).reasoningEffort : value;
          return typeof effort === "string" && /^[a-z][a-z0-9-]*$/.test(effort) ? [effort] : [];
        }) : undefined;
      // Copilot fields have already crossed the bounded SDK allowlist boundary.
      // Validate whole lists again rather than interpreting partial malformed lists.
      const copilotEfforts = Array.isArray(row.supportedReasoningEfforts) && row.supportedReasoningEfforts.every(value => typeof value === "string" && /^[a-z][a-z0-9-]*$/.test(value)) ? [...new Set(row.supportedReasoningEfforts as string[])] : undefined;
      const tiers = Array.isArray(row.supportedContextTiers) && row.supportedContextTiers.every(value => value === "default" || value === "long_context") ? [...new Set(row.supportedContextTiers as CopilotContextTier[])] : undefined;
      const capabilities = row.capabilities as { supports?: { reasoningEffort?: unknown }; limits?: { max_context_window_tokens?: unknown } } | undefined;
      const supportedEfforts = harness === "copilot" ? copilotEfforts : efforts;
      const supportsEffort = harness === "copilot" ? capabilities?.supports?.reasoningEffort : undefined;
      const existing = entries.get(selector);
      add(selector, "discovered", {
        providerLabel: typeof (row.displayName ?? row.name) === "string" ? String(row.displayName ?? row.name) : undefined,
        efforts: supportedEfforts && [...new Set(supportedEfforts)],
        ...(harness === "copilot" && tiers !== undefined ? { contextTiers: tiers } : {}),
        effortSupport: effortDisabled || supportsEffort === false || supportedEfforts?.length === 0 ? "unsupported" : supportsEffort === true || supportedEfforts?.length ? "supported" : "unknown",
        label: (existing?.provenance.includes("configured") ? existing.label : undefined) ?? (typeof (row.displayName ?? row.name) === "string" ? String(row.displayName ?? row.name) : undefined),
        ...(row.hidden === true ? { hidden: true } : {}),
        defaultEffort: !effortDisabled && typeof row.defaultReasoningEffort === "string" && (supportedEfforts === undefined || supportedEfforts.includes(row.defaultReasoningEffort)) ? row.defaultReasoningEffort : undefined,
        ...(harness === "copilot" && capacity(capabilities?.limits?.max_context_window_tokens) ? { discoveredContextWindowTokens: capabilities.limits.max_context_window_tokens } : {}),
        ...(policySupported && harness !== "copilot" && capacity(row.discoveredContextWindowTokens) ? { discoveredContextWindowTokens: row.discoveredContextWindowTokens } : {}),
      });
    }
    return { harness, status: result.status, exhaustive: result.exhaustive === true, reason: result.reason, entries: [...entries.values()], scope: cwd, fetchedAt: new Date().toISOString() };
  } catch (error) {
    return { harness, status: "unavailable", exhaustive: false, reason: error instanceof Error ? error.message : String(error), entries: [...entries.values()], scope: cwd, fetchedAt: new Date().toISOString() };
  }
}
