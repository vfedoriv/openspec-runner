import type { Assignment } from "../plan.js";

export type HarnessId = string;
export type CopilotContextTier = "default" | "long_context";

export interface WorkerReceipt {
  linuxNonce?: string;
  linuxIdentity?: import("../platform-process.js").LinuxProvenance;
  linuxObserved?: import("../platform-process.js").ProcessIdentity[];
  linuxStop?: { version: 1; binding: string; integrity: string; receipt: import("../platform-process.js").LinuxStopReceipt };
  token: string;
  pid?: number;
  processStart?: string;
  processPlatform?: NodeJS.Platform;
  terminationUncertain?: boolean;
  exitedAt?: string;
  exitCode?: number | null;
  log: string;
  completion?: { source: "process-exit" | "agent-stop"; at: string; session: string };
  launcher?: { pid?: number; processStart?: string; exitedAt?: string; exitCode?: number | null };
}

export interface HarnessSettings {
  /** Stable harness identity saved with the attempt. */
  harness?: HarnessId;
  /** Requested model or alias. This is intentionally not normalized by core. */
  model: string;
  requestedModel?: string;
  /** Common v2 effort name, when the harness supports one. */
  effort?: string;
  /** Requested per-process context override; omission retains the provider default. */
  contextWindowTokens?: number;
  /** Requested Copilot CLI context mode; omission retains the harness default. */
  contextTier?: CopilotContextTier;
  /** Adapter-owned, versioned options. Core treats this as opaque. */
  options?: Record<string, unknown>;
  observedModel?: string;
  /** Sources make preview output explainable without changing execution. */
  sources?: string[];
}

export interface AgentConfig {
  defaultModel: string;
  permissionMode?: string;
  allowedTools?: string[];
  planningRules?: string;
  options?: Record<string, unknown>;
}

export interface HarnessCapabilities {
  harness: HarnessId;
  installed: boolean;
  version?: string;
  supported: boolean;
  reasons: string[];
  supportedEfforts?: string[];
  contextWindow?: ContextWindowCapability;
  contextTier?: { status: "unsupported" | "supported" | "conditional"; tiers: CopilotContextTier[]; reason: string };
  features: {
    supervisedExecution: boolean;
    sessionOwnership: boolean;
    workerReports: boolean;
    inspection: boolean;
    callingSessionInheritance: boolean;
    modelDiscovery: boolean;
    exactResume: boolean;
    effort: boolean;
    structuredActivity?: boolean;
    /** CLI can deny writes while granting scoped Store context/skill reads. */
    storeReadPermissions?: boolean;
  };
}

/** Runtime override support, separate from a user-declared model capacity. */
export interface ContextWindowCapability {
  status: "unsupported" | "supported" | "conditional";
  reason: string;
  discoveredMaximumTokens?: number;
}

export interface Invocation {
  executable: string;
  args: string[];
  cwd: string;
  stdin?: string;
  env?: Record<string, string>;
  /** Runtime directories created by the coordinator before a managed launch. */
  prepareDirectories?: string[];
}

export interface ManagedInvocationContext {
  common: string;
  gitDir: string;
  branch: string;
  store?: StoreInvocationScope;
}
export interface StoreInvocationScope {
  selection?: { storeRoot: string; featureId: string; componentId: string; assignmentId: string; change: string };
  root: string;
  common: string;
  runtimeDir: string;
  contextPaths: string[];
}

export interface ModelDiscovery {
  harness: HarnessId;
  status: "available" | "unavailable" | "partial";
  models?: unknown[];
  examples?: string[];
  exhaustive: boolean;
  reason?: string;
}

export interface SessionEvidence {
  sessionId?: string;
  terminal?: boolean;
  subtype?: string;
  metadata?: Record<string, unknown>;
}

export interface HarnessAdapter {
  readonly id: HarnessId;
  readonly displayName: string;
  readonly planningRulesPath: string;
  readonly lifecycle?: {
    transport: "process" | "editor";
    ownership: "environment" | "stream" | "hook";
    reservedSession: boolean;
    skillPrefix: string;
  };
  resolveSettings(
    assignment: Assignment,
    inherited: HarnessSettings | undefined,
    config?: AgentConfig,
  ): HarnessSettings;
  capabilities(cwd?: string, settings?: HarnessSettings): Promise<HarnessCapabilities>;
  validateModelSettings?(settings: HarnessSettings, capabilities: HarnessCapabilities): void;
  models(options?: { includeHidden?: boolean; discover?: boolean; cwd?: string }): Promise<ModelDiscovery>;
  initialInvocation(
    settings: HarnessSettings,
    cwd: string,
    commonGitDir: string,
    prompt: string,
    session: string,
    store?: StoreInvocationScope,
  ): Invocation;
  activityInvocation?(invocation: Invocation, capabilities: HarnessCapabilities): Invocation;
  managedInvocation?(invocation: Invocation, context: ManagedInvocationContext): Invocation;
  validateManagedInvocation?(invocation: Invocation, context: ManagedInvocationContext): void;
  resumeInvocation(
    settings: HarnessSettings,
    cwd: string,
    commonGitDir: string,
    session: string,
    store?: StoreInvocationScope,
  ): Invocation;
  planningRules(root?: string, config?: AgentConfig): PlanningRulesResult;
}

export interface PlanningRulesDocument {
  source: string;
  version: string;
  hash: string;
  content: string;
}

export interface PlanningRulesResult {
  harness: HarnessId;
  documents: PlanningRulesDocument[];
}

/** Validate persisted resolved settings at the release contract boundary. */
export function validateResolvedSettings(value: unknown): asserts value is HarnessSettings {
  const settings = value as HarnessSettings;
  if (settings && typeof settings === "object") {
    if (settings.contextTier !== undefined && (settings.harness !== "copilot" || !["default", "long_context"].includes(settings.contextTier)) ||
        settings.harness?.startsWith("copilot") && settings.contextWindowTokens !== undefined ||
        settings.contextTier !== undefined && settings.contextWindowTokens !== undefined)
      throw new Error("Unsupported context settings for harness");
    if (settings.harness === "copilot" && (["auto", "fusion", "session"].includes(settings.model) ||
        settings.effort !== undefined && !["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(settings.effort)))
      throw new Error("Unsupported Copilot model or effort");
    if (settings.harness === "copilot-vscode" && settings.effort !== undefined) throw new Error("VS Code effort is unsupported");
  }
  if (!settings || typeof settings !== "object" || Array.isArray(settings) || Object.hasOwn(settings, "reasoningEffort") ||
      typeof settings.model !== "string" || !settings.model.trim() || /[\x00-\x1f\x7f]/.test(settings.model) ||
      settings.effort !== undefined && (typeof settings.effort !== "string" || !settings.effort.trim() || /[\x00-\x1f\x7f]/.test(settings.effort)) ||
      settings.contextWindowTokens !== undefined && (!Number.isSafeInteger(settings.contextWindowTokens) || settings.contextWindowTokens <= 0))
    throw new Error("Unsupported resolved settings; regenerate and obtain fresh approval using effort and a positive contextWindowTokens");
}
