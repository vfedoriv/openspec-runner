import type { ActivityPage, ActivityPageOptions } from "./activity-types.js";
import type { Assignment, Task } from "./plan.js";
import type { NextAction, RecoveryEntry, Report, TaskAttempt } from "./runner.js";
import type { FeatureJob, FeatureState } from "./feature-state.js";
import type { ComponentBinding } from "./component-state.js";
import type { ComponentStatus, CoordinationStatus } from "./coordination-state.js";
import type { SummaryHandle } from "./summary-types.js";
import type { ExecutionContext } from "./execution-context.js";
import type { SettingsTarget, PlanningProjectSelection } from "./settings-types.js";
export type DashboardOptions = { cwd: string; change?: string; store?: string; map?: string; execution?: ExecutionContext };
export type SourceError = { source: string; message: string; stale: boolean };
export type AttentionItem = { id: string; source: string; targetId?: string; priority: number; message: string };
export type FeatureSummary = {
  runtimeDir?: string;
  executionScope?: { store: string; feature: string; component: string; assignment: string };
  deliverySummary?: SummaryHandle; summaryCommand?: string[];
  nextAction?: NextAction;
  recovery?: RecoveryEntry[];
  missingExecution?: boolean;
  planFingerprint?: string;
  execution?: { head: string; path: string; fingerprint: string; planFingerprint?: string; transaction?: boolean; cleanupPending?: boolean; automaticCleanup?: boolean };
  id: string; change?: string; origin: "local" | "shared"; phase?: FeatureState["phase"];
  completed: number; total: number; state?: FeatureState; taskIds: string[]; sessionIds: string[];
  coordination?: CoordinationStatus;
};
export type TaskSummary = {
  deliverySummary?: SummaryHandle;
  id: string; featureId: string; harness?: string; task: Task; assignment?: Assignment;
  ready: boolean; reasons: string[]; attempts: TaskAttempt[];
  satisfied?: boolean;
};
export type SessionSummary = {
  id: string; featureId: string; taskId?: string; role: "implementation" | "review" | "repair";
  attempt: TaskAttempt | FeatureJob; phase: TaskAttempt["phase"]; reportOutcome?: Report["outcome"];
  process: "running" | "exited" | "unknown"; terminal: "available" | "unavailable" | "unknown";
  log?: string; activityPath?: string; worktreeAvailable?: boolean;
};
export type AssignmentSummary = {
  deliverySummary?: SummaryHandle;
  id: string; featureId: string; componentId: string; repository: string; change: string; owner: string;
  assignmentId?: string; importedRevision?: string; inspectedRevision?: string; binding?: ComponentBinding;
  status?: ComponentStatus; stale: boolean;
};
export type DashboardSnapshot = {
  planningProjects?: PlanningProjectSelection[];
  settings?: { targets: SettingsTarget[]; errors: string[]; stale: boolean };
  executionSelection?: NonNullable<FeatureSummary["executionScope"]> & { change: string };
  version: 1; collectedAt: string;
  setup?: { configuration: "missing" | "invalid" | "ready"; scopedChange?: string };
  storeContext?: { store: string; map: string };
  repository: { root: string; common: string; stateDir: string; identity?: string; currentWorktree: string; maxParallel?: number; defaultHarness?: string };
  features: FeatureSummary[]; tasks: TaskSummary[]; sessions: SessionSummary[];
  assignments: AssignmentSummary[]; attention: AttentionItem[]; errors: SourceError[];
  sources: Record<string, { collectedAt: string; stale: boolean }>;
};
export type CollectorRequest = { version: 1; id: string; options: DashboardOptions; kind?: "snapshot" | "activity"; activity?: ActivityPageOptions };
export type CollectorResponse = { version: 1; id: string; snapshot?: DashboardSnapshot; activity?: ActivityPage; error?: string };
