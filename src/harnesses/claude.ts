import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, sep, dirname } from "node:path";
import type { Assignment } from "../plan.js";
import { containedPath, unredirectedPath } from "../platform-paths.js";
import type {
  AgentConfig,
  HarnessAdapter,
  HarnessCapabilities,
  HarnessSettings,
  Invocation,
  ModelDiscovery,
  PlanningRulesResult,
  StoreInvocationScope,
} from "./types.js";
import { run } from "../system.js";

const rulesFile = fileURLToPath(
  new URL("../../harnesses/claude/planning-rules.md", import.meta.url),
);

const contextWindow = {
  status: "unsupported" as const,
  reason: "Claude numeric context override is not verified for this deployment; choose an advertised extended-context model selector instead",
};

export function validateClaudeModelSettings(settings: HarnessSettings, capabilities?: HarnessCapabilities): void {
  if (settings.effort !== undefined &&
      (!settings.effort.trim() || /[\x00-\x1f\x7f]/.test(settings.effort) || capabilities &&
       (!capabilities.features.effort || capabilities.supportedEfforts && !capabilities.supportedEfforts.includes(settings.effort))))
    throw new Error(`Unsupported Claude effort: ${settings.effort}`);
  if (settings.contextWindowTokens !== undefined) {
    if (!Number.isSafeInteger(settings.contextWindowTokens) || settings.contextWindowTokens <= 0)
      throw new Error("Claude contextWindowTokens must be a positive safe integer");
    throw new Error(contextWindow.reason);
  }
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/[\0\r\n]/.test(value);
}

function optionConfig(config?: AgentConfig): Record<string, unknown> {
  return {
    permissionMode: config?.permissionMode ?? "dontAsk",
    allowedTools: config?.allowedTools ?? [],
  };
}

export function resolveClaudeSettings(
  assignment: Assignment,
  inherited?: HarnessSettings,
  config?: AgentConfig,
): HarnessSettings {
  if (assignment.contextTier !== undefined || inherited?.contextTier !== undefined) throw new Error("Context tiers are supported only by Copilot CLI");
  if (inherited?.harness && inherited.harness !== "claude")
    throw new Error("Claude cannot use settings resolved for another harness");
  const explicit = !!assignment.model && assignment.model !== "session";
  const callingSession = assignment.model === "session";
  const model = explicit
    ? assignment.model
    : callingSession
      ? inherited?.model
      : inherited?.model ?? config?.defaultModel;
  if (!model || !identifier(model))
    throw new Error(
      "Claude cannot inherit a calling-session model; pass --default-model or assign an explicit Claude model",
    );
  const sameModel = !assignment.model || assignment.model === "session" || assignment.model === inherited?.model;
  const effort = assignment.effort === null ? undefined : assignment.effort ?? (sameModel ? inherited?.effort : undefined);
  const contextWindowTokens = assignment.contextWindowTokens === null ? undefined : assignment.contextWindowTokens ?? (sameModel ? inherited?.contextWindowTokens : undefined);
  if (effort !== undefined && !identifier(effort))
    throw new Error(`Invalid Claude effort: ${effort}`);
  const options = optionConfig(config);
  return {
    harness: "claude",
    model,
    requestedModel: assignment.model ?? model,
    ...(effort ? { effort } : {}),
    ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
    options,
    sources: [
      explicit ? "task.model" : callingSession ? "calling-session" : inherited?.model ? "cli.default-model" : "agent.defaultModel",
      ...(assignment.effort ? ["task.effort"] : effort ? ["inherited.effort"] : ["claude.cli-default"]),
    ],
  };
}

function commonArgs(
  settings: HarnessSettings,
  cwd: string,
  commonGitDir: string,
  session: string,
  resume: boolean,
  store?: StoreInvocationScope,
): string[] {
  validateClaudeModelSettings(settings);
  const options = settings.options ?? {};
  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    settings.model,
    ...(resume ? ["--resume", session] : ["--session-id", session]),
    "--permission-mode",
    typeof options.permissionMode === "string" ? options.permissionMode : "dontAsk",
    "--add-dir",
    commonGitDir,
    "--add-dir",
    cwd,
    "--add-dir",
    store?.runtimeDir ?? dirname(cwd),
  ];
  if (settings.effort) args.splice(args.indexOf("--model"), 0, "--effort", settings.effort);
  const allowed = Array.isArray(options.allowedTools)
    ? options.allowedTools.filter((x): x is string => typeof x === "string")
    : [];
  // Claude accepts a comma- or space-separated value for this variadic
  // option. A single comma-separated argv value avoids shell-like parsing of
  // patterns such as Bash(git *), while retaining argument-array safety.
  if (allowed.length) args.push("--allowedTools", allowed.join(","));
  return args;
}

export function claudeArgs(
  settings: HarnessSettings,
  cwd: string,
  commonGitDir: string,
  session: string,
  resume = false,
  store?: StoreInvocationScope,
): string[] {
  // cwd is carried by the child process; retaining it in the signature keeps
  // invocation construction explicit and prevents shell interpolation.
  void cwd;
  return commonArgs(settings, cwd, commonGitDir, session, resume, store);
}

export function claudeInvocation(
  settings: HarnessSettings,
  cwd: string,
  commonGitDir: string,
  prompt: string,
  session: string = randomUUID(),
  store?: StoreInvocationScope,
): Invocation {
  return {
    executable: "claude",
    args: claudeArgs(settings, cwd, commonGitDir, session, false, store),
    cwd,
    stdin: prompt,
    env: { OPENSPEC_RUNNER_SESSION: session, ...(settings.effort ? { CLAUDE_CODE_EFFORT_LEVEL: settings.effort } : {}) },
  };
}

export function claudeResumeInvocation(
  settings: HarnessSettings,
  cwd: string,
  commonGitDir: string,
  session: string,
  store?: StoreInvocationScope,
): Invocation {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(session))
    throw new Error("Claude resume requires a confirmed session UUID");
  return {
    executable: "claude",
    args: claudeArgs(settings, cwd, commonGitDir, session, true, store),
    cwd,
    env: { OPENSPEC_RUNNER_SESSION: session, ...(settings.effort ? { CLAUDE_CODE_EFFORT_LEVEL: settings.effort } : {}) },
  };
}

export async function claudeCapabilities(cwd = process.cwd()): Promise<HarnessCapabilities> {
  try {
    const version = run("claude", ["--version"], cwd, 10000);
    const help = run("claude", ["--help"], cwd, 10000);
    const required = ["-p", "--output-format", "stream-json", "--verbose", "--model", "--session-id", "--resume", "--permission-mode", "--add-dir"];
    const missing = required.filter((flag) => !help.includes(flag));
    if (!help.includes("--allowedTools") && !help.includes("--allowed-tools")) missing.push("--allowedTools");
    const effortIndex = help.indexOf("--effort");
    const effortLine = effortIndex < 0 ? "" : help.slice(effortIndex, effortIndex + 300);
    const effortChoices = effortLine.match(/\(([^)]+)\)/)?.[1];
    const supportedEfforts = effortChoices
      ? effortChoices.split(",").map((value) => value.trim()).filter(Boolean)
      : [...effortLine.matchAll(/"([a-z]+)"/g)].map((match) => match[1]);
    return {
      harness: "claude",
      contextWindow,
      installed: true,
      version,
      supported: missing.length === 0,
      reasons: missing.length ? [`Claude CLI lacks required capabilities: ${missing.join(", ")}`] : [],
      ...(supportedEfforts.length ? { supportedEfforts } : {}),
      features: {
        supervisedExecution: true,
        sessionOwnership: true,
        workerReports: true,
        inspection: true,
        callingSessionInheritance: false,
        modelDiscovery: false,
        exactResume: missing.length === 0,
        effort: help.includes("--effort"),
      },
    };
  } catch (error: any) {
    return {
      harness: "claude",
      contextWindow,
      installed: false,
      supported: false,
      reasons: [error.message],
      features: {
        supervisedExecution: true,
        sessionOwnership: true,
        workerReports: true,
        inspection: true,
        callingSessionInheritance: false,
        modelDiscovery: false,
        exactResume: false,
        effort: false,
      },
    };
  }
}

export async function claudeModels(options?: { discover?: boolean; cwd?: string }): Promise<ModelDiscovery> {
  let reason = "Use an alias or selector from Claude Code's model picker";
  if (options?.discover) {
    try {
      const { dashboardChild } = await import("../dashboard-action-runner.js");
      const request = { type: "control_request", request_id: "catalog", request: { subtype: "initialize" } };
      const { stdout } = await dashboardChild("claude", [
        "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
      ], options.cwd ?? process.cwd(), AbortSignal.timeout(15_000), false, Buffer.from(JSON.stringify(request) + "\n"), true);
      // Validate the complete JSONL stream before trusting any successful response.
      const messages = stdout.split("\n").filter(Boolean).map(line => JSON.parse(line));
      for (const message of messages) {
        const response = message.type === "control_response" ? message.response : undefined;
        if (response?.request_id !== request.request_id || response.subtype !== "success") continue;
        const entries: unknown = response.response?.models;
        if (!Array.isArray(entries) || !entries.length) break;
        const models = entries.flatMap(row => row && typeof row.value === "string" && row.value.trim() && !/[\x00-\x1f\x7f]/.test(row.value) ? [{
          model: row.value, displayName: row.displayName, ...(row.hidden === true ? { hidden: true } : {}),
          supportedReasoningEfforts: row.supportsEffort === false ? [] : row.supportedEffortLevels,
        }] : []);
        if (models.length) return { harness: "claude", status: "available", exhaustive: false, models };
      }
    } catch { /* Older or unavailable CLIs retain the alias fallback. */ }
    reason = "Claude catalog unavailable. " + reason;
  }
  return {
    harness: "claude",
    status: "unavailable",
    reason,
    examples: ["haiku", "sonnet", "opus"],
    exhaustive: false,
  };
}

function rules(root?: string, config?: AgentConfig): PlanningRulesResult {
  const content = readFileSync(rulesFile, "utf8");
  const docs = [{
    source: "bundled:harnesses/claude/planning-rules.md",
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
  return { harness: "claude", documents: docs };
}

export const claudeHarness: HarnessAdapter = {
  id: "claude",
  displayName: "Claude Code",
  planningRulesPath: rulesFile,
  resolveSettings: resolveClaudeSettings,
  validateModelSettings: validateClaudeModelSettings,
  capabilities: claudeCapabilities,
  models: claudeModels,
  initialInvocation: claudeInvocation,
  resumeInvocation: claudeResumeInvocation,
  planningRules: rules,
};
