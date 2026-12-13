import { tasksFrom } from "./task-source.js";
export { tasksFrom } from "./task-source.js";
import { selectedPresetFiles } from "./openspec-presets.js";
import { committedBlob } from "./openspec-context.js";
import type { InstructionSnapshot } from "./openspec-snapshot.js";
import { createModelPolicySnapshot } from "./model-policy.js";
import { readInstructionResponse } from "./openspec-instructions.js";
import { assertSupportedOpenSpecDeclarations } from "./openspec-capabilities.js";
import type { ModelPolicySnapshot } from "./model-policy-types.js";
import { readModelPolicy } from "./model-policy-source.js";
import {
  readFileSync,
  readdirSync,
  lstatSync,
  realpathSync,
  existsSync,
} from "node:fs";
import { resolve, relative, sep } from "node:path";
import { createHash } from "node:crypto";
import { parse, stringify } from "yaml";
import { publishExclusive } from "./platform-files.js";
import { git, run } from "./system.js";
import { hasHarness, harnessIds } from "./harnesses/registry.js";
import type { AgentConfig, CopilotContextTier } from "./harnesses/types.js";
import { containedPath, unredirectedPath } from "./platform-paths.js";
import type { OpenSpecExecutor } from "./openspec-context.js";
export interface Assignment {
  model?: string;
  effort?: string | null;
  contextWindowTokens?: number | null;
  contextTier?: CopilotContextTier | null;
  taskType?: string;
  dependsOn: string[];
  parallel: boolean;
}
export interface Task {
  id: string;
  description: string;
  completed: boolean;
  line: number;
}
export interface Config {
  version: 1 | 2;
  defaultModel: string;
  defaultAgent: string;
  agents: Record<string, AgentConfig>;
  maxParallel: number;
  worktrees: "auto" | "git" | "worktrunk" | "orca";
  terminal: "auto" | "manual" | "herdr" | "orca";
  cleanup: "automatic" | "manual";
  setup: string[][];
  verifyIntegration: string[][];
}
export interface Plan {
  modelPolicy: ModelPolicySnapshot | null;
  change: string;
  directory: string;
  relativeDir: string;
  tasks: Task[];
  assignments: Record<string, Assignment>;
  config: Config;
  agent: string;
  fingerprint: string;
  files: string[];
  fileDigests?: Record<string, string>;
  instructionFiles?: string[];
}
const object = (x: unknown): x is Record<string, any> =>
  !!x && typeof x === "object" && !Array.isArray(x);
function keys(x: Record<string, any>, allowed: string[]) {
  for (const k of Object.keys(x))
    if (!allowed.includes(k))
      throw new Error(`Unknown configuration field: ${k}`);
}
function identifier(x: unknown): x is string {
  return typeof x === "string" && !!x.trim() && !/[\0\r\n]/.test(x);
}
export function configFrom(raw: unknown): Config {
  if (!object(raw) || ![1, 2].includes(raw.version))
    throw new Error("runner.yaml requires version: 1 or 2");
  const version = raw.version as 1 | 2;
  keys(
    raw,
    version === 1
      ? [
          "version",
          "defaultModel",
          "maxParallel",
          "worktrees",
          "terminal",
          "cleanup",
          "setup",
          "verifyIntegration",
        ]
      : [
          "version",
          "defaultAgent",
          "agents",
          "maxParallel",
          "worktrees",
          "terminal",
          "cleanup",
          "setup",
          "verifyIntegration",
        ],
  );
  if (version === 1) {
    const c = {
      version: 1 as const,
      defaultModel: "session",
      defaultAgent: "codex",
      agents: { codex: { defaultModel: "session" } },
      maxParallel: 4,
      worktrees: "auto" as const,
      terminal: "auto" as const,
      cleanup: "automatic" as const,
      setup: [] as string[][],
      verifyIntegration: [] as string[][],
      ...raw,
    } as Config;
    c.agents = { codex: { defaultModel: c.defaultModel } };
    return validateConfig(c);
  }
  if (raw.defaultAgent !== undefined && !hasHarness(raw.defaultAgent))
    throw new Error(
      `Unknown defaultAgent ${String(raw.defaultAgent)}; available harnesses: ${harnessIds().join(", ")}`,
    );
  if (!object(raw.agents)) throw new Error("version 2 runner.yaml requires agents mapping");
  const agents: Record<string, AgentConfig> = {};
  for (const [id, value] of Object.entries(raw.agents)) {
    if (!hasHarness(id))
      throw new Error(`Unknown harness configuration: ${id}; available harnesses: ${harnessIds().join(", ")}`);
    if (!object(value)) throw new Error(`Agent configuration must be a mapping: ${id}`);
    keys(value, ["defaultModel", "permissionMode", "allowedTools", "planningRules", ...(id.startsWith("copilot") ? ["options"] : [])]);
    if (value.options !== undefined && !object(value.options)) throw new Error(`Invalid options for ${id}`);
    const agent = {
      defaultModel: value.defaultModel,
      ...(value.options !== undefined ? { options: value.options } : {}),
      ...(value.permissionMode !== undefined ? { permissionMode: value.permissionMode } : {}),
      ...(value.allowedTools !== undefined ? { allowedTools: value.allowedTools } : {}),
      ...(value.planningRules !== undefined ? { planningRules: value.planningRules } : {}),
    } as AgentConfig;
    if (!identifier(agent.defaultModel)) throw new Error(`Invalid defaultModel for harness ${id}`);
    if (agent.permissionMode !== undefined && !identifier(agent.permissionMode))
      throw new Error(`Invalid permissionMode for harness ${id}`);
    if (agent.permissionMode === "bypassPermissions")
      throw new Error("bypassPermissions is not allowed; use an explicit reviewed permission policy");
    if (agent.planningRules !== undefined && (!identifier(agent.planningRules) || agent.planningRules.startsWith("/")))
      throw new Error(`Invalid planningRules path for harness ${id}`);
    if (
      agent.allowedTools !== undefined &&
      (!Array.isArray(agent.allowedTools) || agent.allowedTools.some((x) => !identifier(x)))
    )
      throw new Error(`allowedTools must contain safe strings for harness ${id}`);
    agents[id] = agent;
  }
  const defaultAgent = raw.defaultAgent as string | undefined;
  if (!defaultAgent || !agents[defaultAgent])
    throw new Error("version 2 runner.yaml defaultAgent must have an agents entry");
  const c = {
    version: 2 as const,
    defaultAgent,
    defaultModel: agents[defaultAgent].defaultModel,
    agents,
    maxParallel: 4,
    worktrees: "auto" as const,
    terminal: "auto" as const,
    cleanup: "automatic" as const,
    setup: [] as string[][],
    verifyIntegration: [] as string[][],
    ...raw,
  } as Config;
  return validateConfig(c);
}
function validateConfig(c: Config): Config {
  if (
    !identifier(c.defaultModel) ||
    !Number.isInteger(c.maxParallel) ||
    c.maxParallel < 1
  )
    throw new Error("Invalid defaultModel or maxParallel");
  if (
    !["auto", "git", "worktrunk", "orca"].includes(c.worktrees) ||
    !["auto", "manual", "herdr", "orca"].includes(c.terminal)
  )
    throw new Error("Invalid worktrees or terminal adapter");
  if (!["automatic", "manual"].includes(c.cleanup))
    throw new Error("Invalid cleanup policy; use automatic or manual");
  for (const commands of [c.setup, c.verifyIntegration])
    if (
      !Array.isArray(commands) ||
      commands.some(
        (a) =>
          !Array.isArray(a) ||
          !a.length ||
          a.some((s) => typeof s !== "string" || s.includes("\0")),
      )
    )
      throw new Error("Commands must be nonempty argument arrays");
  return c;
}

export function executionAgentFrom(raw: unknown): string {
  if (!object(raw) || raw.version !== 2)
    throw new Error("Unsupported execution format; regenerate execution.yaml with version: 2 and obtain fresh approval");

  if (raw.agent === undefined) return "";
  if (!hasHarness(raw.agent))
    throw new Error(
      `Unknown execution agent ${String(raw.agent)}; available harnesses: ${harnessIds().join(", ")}`,
    );
  return raw.agent;
}
export function assignmentsFrom(
  raw: unknown,
  tasks: Task[],
): Record<string, Assignment> {
  if (!object(raw) || raw.version !== 2 || !object(raw.tasks))
    throw new Error("Unsupported execution format; regenerate execution.yaml with version: 2 and tasks mapping, then obtain fresh approval");
  keys(raw, ["version", "agent", "tasks"]);
  {
    if (raw.agent !== undefined && !hasHarness(raw.agent))
      throw new Error(
        `Unknown execution agent ${String(raw.agent)}; available harnesses: ${harnessIds().join(", ")}`,
      );
  }
  const result: Record<string, Assignment> = {};
  for (const task of tasks) {
    const a = raw.tasks[task.id];
    if (!object(a)) throw new Error(`Missing assignment: ${task.id}`);
    if (Object.hasOwn(a, "reasoningEffort")) throw new Error("Unsupported effort alias; regenerate execution.yaml with effort and obtain fresh approval");
    keys(
      a,
      ["model", "effort", "contextWindowTokens", "contextTier", "taskType", "dependsOn", "parallel"],
    );
    if (a.model !== undefined && !identifier(a.model))
      throw new Error(`Invalid model: ${task.id}`);
    const effort = a.effort;
    if (effort !== undefined && effort !== null && !identifier(effort))
      throw new Error(`Invalid effort: ${task.id}`);
    if (a.taskType !== undefined && !identifier(a.taskType)) throw new Error(`Invalid taskType: ${task.id}`);
    if (a.contextTier !== undefined && a.contextTier !== null && !["default", "long_context"].includes(a.contextTier)) throw new Error(`Invalid contextTier: ${task.id}`);
    if (a.contextWindowTokens !== undefined && a.contextWindowTokens !== null && (!Number.isSafeInteger(a.contextWindowTokens) || a.contextWindowTokens <= 0)) throw new Error(`Invalid contextWindowTokens: ${task.id}`);
    if (a.parallel !== undefined && typeof a.parallel !== "boolean")
      throw new Error(`Invalid parallel permission: ${task.id}`);
    const deps = a.dependsOn === undefined ? [] : a.dependsOn;
    if (
      !Array.isArray(deps) ||
      deps.some(
        (d) => typeof d !== "string" || !tasks.some((t) => t.id === d),
      ) ||
      new Set(deps).size !== deps.length
    )
      throw new Error(`Invalid dependencies: ${task.id}`);
    result[task.id] = {
      ...(a.model !== undefined ? { model: a.model } : {}),
      ...(effort !== undefined ? { effort } : {}),
      ...(a.taskType !== undefined ? { taskType: a.taskType } : {}),
      ...(a.contextTier !== undefined ? { contextTier: a.contextTier } : {}),
      ...(a.contextWindowTokens !== undefined ? { contextWindowTokens: a.contextWindowTokens } : {}),
      dependsOn: deps,
      parallel: a.parallel === true,
    };
  }
  for (const id of Object.keys(raw.tasks))
    if (!result[id]) throw new Error(`Unknown task assignment: ${id}`);
  const visiting = new Set<string>(),
    visited = new Set<string>();
  function visit(id: string) {
    if (visiting.has(id)) throw new Error(`Dependency cycle at ${id}`);
    if (visited.has(id)) return;
    visiting.add(id);
    result[id].dependsOn.forEach(visit);
    visiting.delete(id);
    visited.add(id);
  }
  Object.keys(result).forEach(visit);
  return result;
}
export function projectPlanFiles(root: string, config: Config): string[] {
  const files = ["openspec/runner.yaml"];
  if (readModelPolicy(root).status === "present") files.push("openspec/model-policy.yaml");
  if (existsSync(resolve(root, "openspec/config.yaml"))) files.push("openspec/config.yaml");
  // Project planning-rule supplements are reviewed planning inputs too.
  for (const agent of Object.values(config.agents)) {
    if (!agent.planningRules) continue;
    const supplement = resolve(root, agent.planningRules);
    if (!containedPath(root, supplement) || !unredirectedPath(supplement))
      throw new Error("Planning rules supplement must remain inside the repository");
    if (!existsSync(supplement) || !lstatSync(supplement).isFile())
      throw new Error(`Planning rules supplement does not exist: ${agent.planningRules}`);
    if (lstatSync(supplement).isSymbolicLink())
      throw new Error(`Planning rules supplement cannot be a symlink: ${supplement}`);
    files.push(relative(root, supplement).split(sep).join("/"));
  }
  return files;
}
function changeDirectory(root: string, change: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(change))
    throw new Error("Expected a repository-local change name");
  const directory = resolve(root, "openspec", "changes", change);
  if (!containedPath(root, directory) || !unredirectedPath(directory))
    throw new Error("External planning stores are outside v1");
  return directory;
}

export interface StarterExecutionResult {
  change: string;
  path: string;
  agent: string;
  taskIds: string[];
  yaml: string;
  created: boolean;
}

export function initExecution(root: string, change: string, { dryRun }: { dryRun: boolean }): StarterExecutionResult {
  const directory = changeDirectory(root, change);
  const configPath = resolve(root, "openspec/runner.yaml");
  const tasksPath = resolve(directory, "tasks.md");
  for (const file of [configPath, tasksPath]) {
    if (!existsSync(file)) {
      if (file === configPath) throw new Error("Missing openspec/runner.yaml; run openspec-runner init");
      throw new Error(`Missing tasks.md for change ${change}`);
    }
    if (!containedPath(root, file) || !unredirectedPath(file) || !lstatSync(file).isFile())
      throw new Error(`Expected a regular repository-local file: ${file}`);
  }
  const { defaultAgent: agent } = configFrom(parse(readFileSync(configPath, "utf8")));
  const tasks = tasksFrom(readFileSync(tasksPath, "utf8"));
  const taskIds = tasks.map(task => task.id);
  const yaml = stringify({ version: 2, agent, tasks: Object.fromEntries(taskIds.map(id => [id, {}])) });
  const document = parse(yaml);
  assignmentsFrom(document, tasks);
  executionAgentFrom(document);
  const path = `openspec/changes/${change}/execution.yaml`;
  if (!dryRun) {
    try {
      publishExclusive(resolve(root, path), Buffer.from(yaml));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST")
        throw new Error(`${path} already exists; edit the existing file`);
      throw error;
    }
  }
  return { change, path, agent, taskIds, yaml, created: !dryRun };
}

export function loadPlan(root: string, change: string, executionDraft?: string): Plan {
  const directory = changeDirectory(root, change);
  const tasks = tasksFrom(readFileSync(resolve(directory, "tasks.md"), "utf8"));
  const config = configFrom(
    parse(readFileSync(resolve(root, "openspec/runner.yaml"), "utf8")),
  );
  if (config.version !== 2) throw new Error("Unsupported planning config; regenerate runner.yaml with version: 2 and obtain fresh approval");
  const executionPath = resolve(directory, "execution.yaml");
  const execution = parse(executionDraft ?? readFileSync(executionPath, "utf8"));
  const assignments = assignmentsFrom(execution, tasks);
  const files: string[] = [];
  function walk(dir: string) {
    for (const entry of readdirSync(dir).sort()) {
      const p = resolve(dir, entry);
      const s = lstatSync(p);
      if (s.isSymbolicLink())
        throw new Error(`Planning artifact cannot be a symlink: ${p}`);
      if (s.isDirectory()) walk(p);
      else if (s.isFile()) files.push(relative(root, p).split(sep).join("/"));
    }
  }
  walk(directory);
  const executionFile = relative(root, executionPath).split(sep).join("/");
  if (executionDraft !== undefined && !files.includes(executionFile)) files.push(executionFile);
  files.push(...projectPlanFiles(root, config));
  const instructionFiles = selectedPresetFiles(root, change);
  files.push(...instructionFiles.filter(file => !files.includes(file)));
  const evidence = localEvidence(files, instructionFiles, relative(root, resolve(directory, "tasks.md")).split(sep).join("/"), tasks,
    path => path === executionFile && executionDraft !== undefined ? Buffer.from(executionDraft) : readFileSync(resolve(root, path)));
  // config.yml was never part of the Git fingerprint. Track its rules as
  // advisory evidence without changing the identity of existing approvals.
  const alternate = resolve(root, "openspec/config.yml");
  if (existsSync(alternate) && unredirectedPath(alternate) && lstatSync(alternate).isFile()) {
    evidence.fileDigests["openspec/config.yml"] = createHash("sha256")
      .update(readFileSync(alternate, "utf8").replace(/\r\n/g, "\n")).digest("hex");
  }
  return {
    modelPolicy: (() => { const source = readModelPolicy(root); return source.status === "present" ? createModelPolicySnapshot(source.policy) : null; })(),
    change,
    directory,
    relativeDir: relative(root, directory).split(sep).join("/"),
    tasks,
    assignments,
    config,
    agent: executionAgentFrom(execution) || config.defaultAgent,
    ...evidence, files,
    ...(instructionFiles.length ? { instructionFiles } : {}),
  };
}
export function localEvidence(files: string[], instructionFiles: string[], tasksPath: string, tasks: Task[], read: (path: string) => Buffer) {
  const hash = createHash("sha256");
  const fileDigests: Record<string, string> = Object.create(null);
  for (const p of files.sort()) {
    if (instructionFiles.includes(p)) {
      const bytes = read(p);
      fileDigests[p] = createHash("sha256").update(bytes).digest("hex");
      hash.update(p).update("\0").update(bytes).update("\0");
      continue;
    }
    let content = read(p).toString("utf8").replace(/\r\n/g, "\n");
    if (p === tasksPath) {
      content = uncheckedTaskContent(content, tasks);
    }
    fileDigests[p] = createHash("sha256").update(content).digest("hex");
    hash.update(p).update("\0").update(content).update("\0");
  }
  return { fingerprint: hash.digest("hex"), fileDigests };
}

export function uncheckedTaskContent(content: string, tasks: Task[]): string {
  const lines = content.split("\n");
  for (const task of tasks) lines[task.line] = lines[task.line].replace(/\[[ xX]\]/, "[ ]");
  return lines.join("\n");
}
export function assertCommitted(root: string, plan: Pick<Plan, "files" | "instructionFiles">, ref = "HEAD") {
  for (const file of plan.files) {
    if (plan.instructionFiles?.includes(file)) {
      const bytes = committedBlob({ root, object: git(root, "rev-parse", `${ref}:${file}`) });
      if (!bytes.equals(readFileSync(resolve(root, file)))) throw new Error(`Commit current preset source before launch: ${file}`);
      continue;
    }
    // Compare bytes against the selected commit, including untracked planning files.
    const committed = run("git", ["show", `${ref}:${file}`], root);
    if (committed.replace(/\r\n/g, "\n") !== readFileSync(resolve(root, file), "utf8").replace(/\r\n/g, "\n").trim())
      throw new Error(
        `Commit current planning artifact before launch: ${file}`,
      );
  }
  if (git(root, "--no-optional-locks", "status", "--porcelain", "--", ...plan.files))
    throw new Error("Planning artifacts must be committed");
}
function openspecJson<T>(root: string, args: string[], execute?: OpenSpecExecutor): T {
  const command = `openspec ${args.join(" ")}`,
    output = execute ? execute({ command: "openspec", args, cwd: root }) : run("openspec", args, root);
  if (!output) throw new Error(`${command} returned empty stdout`);
  try {
    return JSON.parse(output) as T;
  } catch (e: any) {
    throw new Error(`${command} returned invalid JSON: ${e.message}`);
  }
}
export function readiness(root: string, change: string, instructions?: InstructionSnapshot) {
  assertSupportedOpenSpecDeclarations(root, change, !!instructions);
  const status = openspecJson(root, ["status", "--change", change, "--json"]);
  return { status, instructions: applyInstructions(root, change, undefined, instructions) };
}
export function applyInstructions(root: string, change: string, execute?: OpenSpecExecutor, instructions?: InstructionSnapshot) {
  return readInstructionResponse(root, "apply", change, execute, instructions);
}
