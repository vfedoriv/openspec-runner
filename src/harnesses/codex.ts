import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, sep } from "node:path";
import type { Assignment } from "../plan.js";
import { containedPath, unredirectedPath } from "../platform-paths.js";
import { scopedCodexInvocation, validateCodexInvocation } from "./codex-permissions.js";
import {
  codexArgs,
  models as codexModels,
  resolveSettings as resolveCodexSettings,
  type Settings,
} from "../codex.js";
import type {
  AgentConfig,
  HarnessAdapter,
  HarnessCapabilities,
  HarnessSettings,
  Invocation,
  ModelDiscovery,
  PlanningRulesResult,
} from "./types.js";

const rulesFile = fileURLToPath(
  new URL("../../harnesses/codex/planning-rules.md", import.meta.url),
);

export function validateCodexModelSettings(settings: HarnessSettings, capabilities: HarnessCapabilities): void {
  if (settings.effort !== undefined &&
      (!settings.effort.trim() || /[\x00-\x1f\x7f]/.test(settings.effort) || !capabilities.features.effort ||
       capabilities.supportedEfforts && !capabilities.supportedEfforts.includes(settings.effort)))
    throw new Error(`Unsupported Codex effort: ${settings.effort}`);
  if (settings.contextWindowTokens === undefined) return;
  if (!Number.isSafeInteger(settings.contextWindowTokens) || settings.contextWindowTokens <= 0)
    throw new Error("Codex contextWindowTokens must be a positive safe integer");
  const context = capabilities.contextWindow;
  if (capabilities.harness !== "codex" || !capabilities.supported || context?.status !== "supported")
    throw new Error(`Codex context override is unavailable: ${context?.reason ?? "context capability has not been verified"}`);
  if (context.discoveredMaximumTokens !== undefined && settings.contextWindowTokens > context.discoveredMaximumTokens)
    throw new Error(`Codex context override exceeds discovered maximum capacity (${context.discoveredMaximumTokens} tokens)`);
}

function rules(root?: string, config?: AgentConfig): PlanningRulesResult {
  const content = readFileSync(rulesFile, "utf8");
  const docs = [{
    source: "bundled:harnesses/codex/planning-rules.md",
    version: content.match(/^revision:\s*(.+)$/m)?.[1]?.trim() ?? "unknown",
    hash: createHash("sha256").update(content).digest("hex"),
    content,
  }];
  if (root && config?.planningRules) {
    const supplement = resolve(root, config.planningRules);
    if (!containedPath(root, supplement) || !unredirectedPath(supplement))
      throw new Error("Planning rules supplement must remain inside the repository");
    if (!existsSync(supplement)) throw new Error(`Planning rules supplement does not exist: ${config.planningRules}`);
    const supplementContent = readFileSync(supplement, "utf8");
    docs.push({
      source: config.planningRules,
      version: supplementContent.match(/^revision:\s*(.+)$/m)?.[1]?.trim() ?? "unknown",
      hash: createHash("sha256").update(supplementContent).digest("hex"),
      content: supplementContent,
    });
  }
  return { harness: "codex", documents: docs };
}

function resolveSettings(
  assignment: Assignment,
  inherited?: HarnessSettings,
  _config?: AgentConfig,
): HarnessSettings {
  if (assignment.contextTier !== undefined || inherited?.contextTier !== undefined) throw new Error("Context tiers are supported only by Copilot CLI");
  if (inherited?.harness && inherited.harness !== "codex")
    throw new Error("Codex cannot use settings resolved for another harness");
  const resolved = resolveCodexSettings(assignment, inherited as Settings | undefined);
  const sameModel = !assignment.model || assignment.model === "session" || assignment.model === inherited?.model;
  const effort = assignment.effort === null ? undefined : assignment.effort ??
    (sameModel ? inherited?.effort : undefined);
  const contextWindowTokens = assignment.contextWindowTokens === null ? undefined : assignment.contextWindowTokens ??
    (sameModel ? inherited?.contextWindowTokens : undefined);
  return {
    ...resolved,
    harness: "codex",
    requestedModel: assignment.model ?? inherited?.model ?? resolved.model,
    ...(effort ? { effort } : {}),
    ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
    sources: [
      assignment.model && assignment.model !== "session" ? "task.model" : inherited?.model ? "calling-session" : "agent.defaultModel",
      assignment.effort === null ? "codex.model-default" : assignment.effort ? "task.effort" : sameModel && inherited?.effort ? "calling-session.effort" : "codex.model-default",
    ],
  };
}

export const codexHarness: HarnessAdapter = {
  id: "codex",
  displayName: "Codex",
  planningRulesPath: rulesFile,
  resolveSettings,
  validateModelSettings: validateCodexModelSettings,
  async capabilities(cwd = process.cwd()): Promise<HarnessCapabilities> {
    try {
      const { run } = await import("../system.js");
      const version = run("codex", ["--version"], cwd, 10000);
      const help = run("codex", ["exec", "--help"], cwd, 10000);
      const resumeHelp = run("codex", ["resume", "--help"], cwd, 10000);
      const contextConfig = help.includes("--config") && resumeHelp.includes("--config");
      const missing = ["--add-dir", "--model", "--cd"].filter((x) => !help.includes(x));
      return {
        harness: "codex", installed: true, supported: !missing.length, version,
        contextWindow: {
          status: contextConfig ? "supported" : "unsupported",
          reason: contextConfig
            ? "Codex per-invocation --config model_context_window; effective provider capacity remains unverified"
            : "Installed Codex lacks per-invocation --config",
        },
        reasons: missing.length ? [`Codex exec lacks required capabilities: ${missing.join(", ")}`] : [],
        features: {
          supervisedExecution: true, sessionOwnership: true, workerReports: true,
          inspection: true, callingSessionInheritance: true, modelDiscovery: true,
          exactResume: true,
          effort: true,
          structuredActivity: /(?:^|\s)--json(?:\s|,|$)/m.test(help),
        },
      };
    } catch (error: any) {
      return {
        harness: "codex", installed: false, supported: false, reasons: [error.message],
        contextWindow: { status: "unsupported", reason: "Codex CLI is unavailable" },
        features: {
          supervisedExecution: true, sessionOwnership: true, workerReports: true,
          inspection: true, callingSessionInheritance: true, modelDiscovery: true,
          exactResume: true,
          effort: true,
        },
      };
    }
  },
  async models(options): Promise<ModelDiscovery> {
    return {
      harness: "codex",
      status: "available",
      models: await codexModels(options),
      exhaustive: true,
    };
  },
  initialInvocation(settings, cwd, commonGitDir, prompt, _session, store): Invocation {
    return { executable: "codex", args: ["exec", ...codexArgs(settings, cwd, undefined, commonGitDir), ...(store ? ["--add-dir", store.runtimeDir] : []), "-"], cwd, stdin: prompt };
  },
  managedInvocation: (invocation, context) => process.platform === "win32" ? scopedCodexInvocation(invocation, context) : invocation,
  validateManagedInvocation: (invocation, context) => { if (process.platform === "win32") validateCodexInvocation(invocation, context); },
  activityInvocation(invocation, capabilities): Invocation {
    if (!capabilities.supported || !capabilities.features.structuredActivity ||
        invocation.args[0] !== "exec" || invocation.args[1] === "resume" ||
        invocation.args.includes("--json")) return invocation;
    return { ...invocation, args: ["exec", "--json", ...invocation.args.slice(1)] };
  },
  resumeInvocation(settings, cwd, commonGitDir, session, store): Invocation {
    return { executable: "codex", args: [...codexArgs(settings as Settings, cwd, session, commonGitDir), ...(store ? ["--add-dir", store.runtimeDir] : [])], cwd };
  },
  planningRules: rules,
};
