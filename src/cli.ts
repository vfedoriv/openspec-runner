import { inspectScenarios } from "./scenario-diff.js";
import { executionProfileCommand, profilePatch } from "./execution-profile-cli.js";
import { lifecycleCommand } from "./lifecycle-cli.js";
import { conflictsCommand } from "./conflicts-cli.js";
import { planDiffCommand } from "./plan-diff-cli.js";
import { readMachineMap } from "./repository-map.js";
import { inspectPreset, resolveInstructionSnapshot } from "./openspec-presets.js";
import { parseArgs } from "node:util";
import { modelPolicyCommand, recommendModelsCommand, planningSupplementCommand, planningContextCommand } from "./model-policy-cli.js";
import { createPolicyPreflight, evaluatePlanPolicy } from "./model-policy-enforcement.js";
import { modelCatalog } from "./model-catalog.js";
import { editExecutionSettings } from "./execution-settings.js";
import { mkdirSync, existsSync, writeFileSync, readFileSync, openSync, closeSync, readSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Runner, launchIdentity } from "./runner.js";
import { Feature, type FeatureSettings } from "./feature.js";
import { readFeature } from "./feature-state.js";
import { initExecution, loadPlan, readiness, configFrom } from "./plan.js";
import { json, repository } from "./system.js";
import { sessionSettings } from "./codex.js";
import { getHarness, harnessIds, hasHarness } from "./harnesses/registry.js";
import type { HarnessSettings, HarnessCapabilities } from "./harnesses/types.js";
import { createInterface } from "node:readline/promises";
import { parse, stringify } from "yaml";
import { dashboardCommand } from "./dashboard-cli.js";
import { doctorCommand } from "./doctor.js";
import { summaryCommand, formatSummaryResult } from "./summary-cli.js";
import { linkedCommand, linkedHelp } from "./linked-cli.js";
import { hookCommand } from "./harnesses/copilot-hook-cli.js";
import { renderCommand } from "./platform-command.js";
import { resolveBoundExecutionContext } from "./execution-context.js";
import { initStore, storeProjectRoot } from "./store-setup.js";
import { checkStoreSettingsConnection, discoverStoreSettings, editStoreSettings, readStoreSettings, editUpstreamStoreSettings, readUpstreamStoreSettings } from "./store-settings.js";
import { readStoreConnections, editStoreConnections } from "./openspec-settings.js";
import type { SettingsPatch } from "./settings-types.js";
import { renderMigration, runMigration, migrationExitCode } from "./migration-cli.js";
export const help = `openspec-runner — explicit OpenSpec task batches in isolated harness worktrees

init [--agent ID|all]          Create runner.yaml and install selected project skills
init --store CHECKOUT --file MANIFEST   Create configuration only in declared v2 Store projects
init-execution <change> [--dry-run] [--json]   Generate starter execution.yaml
models [--agent ID] [--catalog] [--json]   Query the selected harness model capabilities
execution-profile preview CHANGE --profile ID [--file SETTINGS] [--store PATH --feature ID --component ID [--map FILE]] --dry-run --json
runner-settings --file PROJECT_PATCH (--dry-run | --confirm TOKEN) --json
execution-settings <change> --file PATCH [--dry-run | --confirm TOKEN]
model-policy [--store PATH [--component ID]] [--file PATCH (--dry-run | --confirm TOKEN) | --change CHANGE --check] --json
recommend-models CHANGE [--store PATH [--component ID]] --json
planning-supplement --agent ID [scope] [--file PATCH [--create] | --pointer PATH | --remove-pointer] [--dry-run | --confirm TOKEN] --json
lifecycle start CHANGE --kind create|apply [--preset NAME | --schema NAME] --operation ID (--dry-run | --confirm TOKEN) --json
lifecycle advance CHANGE --operation ID [--outcome created|failed] (--dry-run | --confirm TOKEN) --json
lifecycle list|history CHANGE --json
store migrate plan --store PATH --map FILE --file FILE [--json]
store migrate import --store PATH --map FILE --file FILE --confirm TOKEN [--json]
store migrate status ID --store PATH --map FILE [--component ID] [--json]
store migrate verify ID --store PATH --map FILE [--candidate | --delivery] [--component ID] [--json]
store migrate verify ID --store PATH --map FILE --component ID --review-ref REF [--json]
store migrate finalize ID --store PATH --map FILE --component ID (--dry-run | --confirm TOKEN) [--supersede OPERATION] [--json]
store migrate recover ID --store PATH --map FILE --operation OPERATION (--dry-run | --confirm TOKEN) [--abandon] [--json]
lifecycle decide|claim|report|recover CHANGE --operation ID --file INPUT (--dry-run | --confirm TOKEN) --json
conflicts CHANGE [--json]   Inspect advisory planning overlaps offline
conflicts --feature ID --store PATH --map FILE [--json]
plan diff CHANGE [--refresh] [--json]   Explain planning drift. Refresh may use OpenSpec caches and credentials.
presets inspect CHANGE [--store PATH --component ID] [--preset-map FILE] --json
store-connections [--file INPUT (--dry-run | --confirm TOKEN)] --json
  Register, setup, unregister, default-store, or bind/unbind an explicit planning project
store-settings --store PATH [--component ID] --kind runner|openspec|planning-rules|execution|coordination|metadata|machine-map [--preset-map FILE] [--agent ID] [--change ID] [--feature ID --map FILE] [--file PATCH --dry-run | --confirm TOKEN] --json
doctor [--agent ID] [--json]   Check project configuration and local execution tools
doctor --openspec [--change ID] [--update-preview] [--json]   Inspect planning health only
planning-rules --agent ID      Show versioned model/effort/context planning guidance (codex, claude, copilot)
feature <action> <change>      Manage an opt-in feature lifecycle
  start | adopt | status      Register or inspect a feature
  approve --file SETTINGS --dry-run   Preview a committed plan and resolved agents
  approve --file SETTINGS --confirm TOKEN   Record user plan approval
  review | fix [--dry-run] [--retry]  Run a fresh reviewer or bounded repair job
  integrate (--attempt ID | --continue | --abort)  Integrate or recover a repair
  approve --final --dry-run    Preview final result and advisory findings
  approve --final --confirm TOKEN    Record final user approval
  archive [--dry-run]          Archive, verify, and complete the feature
  worker | begin | report --attempt ID   Supervised feature job protocol
  recover --attempt ID        Record a provably stopped/interrupted job; never redispatch
dashboard [--change NAME] [--store PATH --map FILE] [--once] [--json]
summary CHANGE [--task ID] [--json]  Inspect a saved delivery summary
summary CHANGE [--task ID] --delivery-report [--export DIRECTORY] [--json]
  --refresh | --export DIRECTORY     Generate basic output or export portable files
summary publish CHANGE --source DIGEST --file NARRATIVE [--expected-revision HASH]
summary CHANGE --presentation-brief DIRECTORY --audience TEXT [--provider-config FILE] [--assets FILE]
coordination summary FEATURE --store PATH --map FILE [--json]
coordination summary FEATURE --store PATH --map FILE --delivery-report [--export DIRECTORY] [--json]
validate <change> [--json]      Validate task metadata and OpenSpec readiness
status <change> [--json]        Inspect dependencies, attempts, and session locations
launch <change> --tasks IDS     Launch exactly these comma-separated task numbers
  --agent ID                   Select one harness for this batch
  --dry-run --json             Preview without creating resources
  --default-model MODEL        Override captured calling-session default
  --default-effort EFFORT      Override inherited effort
  --base REF                   Initial committed base (default HEAD)
attach <change> <task>          Focus an existing pane or print a resume command
integrate <change> --tasks IDS  Sequentially merge completed results and check boxes
  --continue | --abort         Recover an interrupted integration
recover <change> <task>         Resume interrupted preparation before session creation
retry <change> <task>           Explicit new attempt after failed/blocked/stale result
cleanup <change> --tasks IDS    Remove selected integrated worktrees; retain branches
  --all                       Sweep every attempt after all planned tasks are satisfied
  --dry-run --json             Inspect cleanup without changing resources
  --attempt ID --confirm TOKEN Approve only the inspected attempt and contents
worker <change> <task> --attempt ID  Run the assigned supervised worker once
reconcile <change>              Adopt committed planning edits; invalidate old results
begin <change> <task> --attempt ID [--session ID]
report <change> <task> --attempt ID --file PATH

${linkedHelp}
Store execution: add --store CHECKOUT --feature ID --component ID --assignment ID.
Store planning: init-execution, validate, models, planning-rules and execution-settings
accept --store CHECKOUT [--component ID]; omit component for the shared project.
Store component integration records evidence without code-local task checkbox updates.
Run coordination inside Herdr or stablyai/orca for persistent automatic sessions. Otherwise launch
prints commands to run once in your terminals. Delivery and archival are explicit.
`;
export function init(
  cwd = process.cwd(),
  selected: string = "codex",
  defaultAgent?: string,
  defaultModel?: string,
) {
  if (selected !== "all" && !hasHarness(selected))
    throw new Error(`init --agent must be ${harnessIds().join(", ")}, or all`);
  if (defaultAgent && !hasHarness(defaultAgent))
    throw new Error(`Unknown default agent ${defaultAgent}; available: ${harnessIds().join(", ")}`);
  if (defaultAgent && selected !== "all")
    throw new Error("--default-agent is supported with init --agent all");
  const { root } = repository(cwd),
    config = resolve(root, "openspec/runner.yaml");
  const chosen = selected === "all" ? defaultAgent ?? "codex" : selected;
  const copilotDefault = chosen === "copilot" || chosen === "copilot-vscode";
  if (!existsSync(config) && copilotDefault && (!defaultModel || defaultModel === "session"))
    throw new Error("Copilot init requires --default-model with an explicit supported model");
  if (copilotDefault && defaultModel) getHarness(chosen).resolveSettings({ model: defaultModel, parallel: false, dependsOn: [] }, undefined);
  mkdirSync(dirname(config), { recursive: true });
  if (!existsSync(config)) {
    const created = copilotDefault
      ? stringify({ version: 2, defaultAgent: chosen, agents: { ...(selected === "all" ? { codex: { defaultModel: "session" }, claude: { defaultModel: "sonnet", permissionMode: "dontAsk", allowedTools: [] } } : {}), [chosen]: { defaultModel } }, maxParallel: 4, worktrees: "auto", terminal: "auto", cleanup: "automatic", setup: [], verifyIntegration: [] })
      : selected === "codex"
      ? stringify({ version: 2, defaultAgent: "codex", agents: { codex: { defaultModel: defaultModel ?? "session" } }, maxParallel: 4, worktrees: "auto", terminal: "auto", cleanup: "automatic", setup: [], verifyIntegration: [] })
      : selected === "claude"
        ? "version: 2\ndefaultAgent: claude\nagents:\n  claude:\n    defaultModel: sonnet\n    permissionMode: dontAsk\n    allowedTools: []\nmaxParallel: 4\nworktrees: auto\nterminal: auto\ncleanup: automatic\nsetup: []\nverifyIntegration: []\n"
        : `version: 2\ndefaultAgent: ${defaultAgent ?? "codex"}\nagents:\n  codex:\n    defaultModel: session\n  claude:\n    defaultModel: sonnet\n    permissionMode: dontAsk\n    allowedTools: []\nmaxParallel: 4\nworktrees: auto\nterminal: auto\ncleanup: automatic\nsetup: []\nverifyIntegration: []\n`;
    writeFileSync(
      config,
      created,
      { flag: "wx" },
    );
  }
  const names = [
    "openspec-runner-plan",
    "openspec-runner-coordinate",
    "openspec-runner-component",
    "openspec-runner-implement",
    "openspec-runner-review",
    "openspec-runner-repair",
    "openspec-runner-summarize",
    "openspec-runner-present",
  ];
  const targets = selected === "all" ? harnessIds() : [selected];
  const skills: string[] = [];
  for (const targetAgent of targets) for (const name of names) {
    const targetRoot = targetAgent === "claude" ? ".claude/skills" : targetAgent.startsWith("copilot") ? ".github/skills" : ".agents/skills";
    const target = resolve(root, targetRoot, name);
    mkdirSync(target, { recursive: true });
    const source = fileURLToPath(new URL(`../skills/${name}/SKILL.md`, import.meta.url));
    writeFileSync(resolve(target, "SKILL.md"), readFileSync(source, "utf8"));
    if (!skills.includes(target)) skills.push(target);
  }
  if (targets.some(id => id.startsWith("copilot"))) {
    const hookPath = resolve(root, ".github/hooks/openspec-runner.json");
    const hooks = Object.fromEntries(["UserPromptSubmit", "Stop", "SessionEnd", "PreToolUse", "ErrorOccurred"].map(event => [event, [{ type: "command", command: `openspec-runner hook ${event}`, powershell: process.platform === "win32"
      ? `${renderCommand([process.execPath, fileURLToPath(new URL("../bin/openspec-runner.js", import.meta.url)), "hook", event], "powershell")}; exit $LASTEXITCODE`
      : `& openspec-runner hook ${event}; exit $LASTEXITCODE`, timeoutSec: 10 }]]));
    const content = JSON.stringify({ version: 1, hooks }, null, 2) + "\n";
    if (existsSync(hookPath) && readFileSync(hookPath, "utf8").replace(/\r\n/g, "\n") !== content) {
      const legacyHooks = Object.fromEntries(["UserPromptSubmit", "Stop", "SessionEnd", "PreToolUse", "ErrorOccurred"].map(event => [event, [{ type: "command", command: `openspec-runner hook ${event}`, timeoutSec: 10 }]]));
      if (readFileSync(hookPath, "utf8").replace(/\r\n/g, "\n") !== JSON.stringify({ version: 1, hooks: legacyHooks }, null, 2) + "\n")
        throw new Error(`Runner hook file differs; preserve and review ${hookPath} before installing`);
      writeFileSync(hookPath, content);
    }
    mkdirSync(dirname(hookPath), { recursive: true });
    if (!existsSync(hookPath)) writeFileSync(hookPath, content, { flag: "wx" });
  }
  return {
    config,
    agents: targets,
    skills,
  };
}
function readSettingsInput(path: string): unknown {
  const fd = path === "-" ? 0 : openSync(resolve(path), "r");
  const bytes = Buffer.alloc(1024 * 1024 + 1);
  let length = 0;
  try {
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
  } finally {
    if (path !== "-") closeSync(fd);
  }
  if (length === bytes.length) throw new Error("Settings input exceeds 1 MiB");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
}

function publicJson(value: unknown): string {
  return JSON.stringify(value, (key, item) => key === "prompt" && typeof item === "string" && item.includes("Approved OpenSpec guidance (") ? "Approved guidance is retained in protected worker inputs; see instructionDigest." : key === "instructions" && item?.version === 1 && typeof item.digest === "string" && Array.isArray(item.context)
    ? { version: item.version, schema: item.schema, ...(item.preset ? { preset: item.preset } : {}), digest: item.digest, contextCount: item.context.length, ruleArtifacts: Object.keys(item.rules), applyGuidanceCount: item.apply.guidance.length, archiveGuidanceCount: item.archive.guidance.length }
    : item, 2);
}

export async function main(args = process.argv.slice(2)) {
  let jsonOutput = args.includes("--json");
  try {
    if (args[0] === "store" && args[1] === "migrate") {
      const result = runMigration(args.slice(2));
      console.log(args.includes("--json") ? JSON.stringify(result, null, 2) : renderMigration(result));
      process.exitCode = migrationExitCode(result);
      return;
    }
    if (["execution-profile", "runner-settings"].includes(args[0])) {
      if (args.includes("--help")) { console.log(help); return; }
      console.log(publicJson(executionProfileCommand(args, process.cwd(), readSettingsInput)));
      return;
    }
    if (args[0] === "conflicts") {
      if (args.includes("--help")) { console.log(help); return; }
      const report = conflictsCommand(args.slice(1), process.cwd());
      console.log(jsonOutput ? publicJson(report) : report);
      return;
    }
    if (args[0] === "lifecycle") {
      if (args.includes("--help")) { console.log(help); return; }
      return lifecycleCommand(args.slice(1), process.cwd());
    }
    if (args[0] === "plan") {
      if (args.includes("--help")) { console.log(help); return; }
      const diff = planDiffCommand(args.slice(1), process.cwd());
      console.log(publicJson(diff));
      if (diff.baseline === "unavailable" || diff.errors?.length) process.exitCode = 1;
      return;
    }
    if (["model-policy", "recommend-models", "planning-supplement", "planning-rules"].includes(args[0]) || args[0] === "models" && args.includes("--catalog")) {
      const command = args[0];
      let interrupted: number | undefined;
      const sigint = () => { interrupted ??= 130; }, sigterm = () => { interrupted ??= 143; };
      if (command === "models") { process.on("SIGINT", sigint); process.on("SIGTERM", sigterm); }
      let result: unknown;
      try { result = await (command === "model-policy" ? modelPolicyCommand(args.slice(1), process.cwd())
        : command === "recommend-models" ? recommendModelsCommand(args.slice(1), process.cwd())
        : command === "planning-supplement" ? planningSupplementCommand(args.slice(1), process.cwd())
        : planningContextCommand(command === "models" ? "catalog" : "guidance", args.slice(1), process.cwd()));
        if (interrupted) throw Object.assign(new Error(`Model catalog interrupted${(result as any)?.catalog?.reason?.includes("Process termination is uncertain") ? "; process termination is uncertain" : ""}`), { exitCode: interrupted });
      } finally { if (command === "models") { process.removeListener("SIGINT", sigint); process.removeListener("SIGTERM", sigterm); } }
      console.log(publicJson(result));
      if (command === "model-policy" && args.includes("--check") && (result as any).valid === false) process.exitCode = 1;
      return;
    }
    if (args[0] === "presets") {
      const { values, positionals } = parseArgs({ args: args.slice(1), allowPositionals: true, options: { json: { type: "boolean" }, store: { type: "string" }, component: { type: "string" }, "preset-map": { type: "string" } } });
      if (positionals.length !== 2 || positionals[0] !== "inspect" || values.component && !values.store) throw new Error("Use presets inspect CHANGE [--store PATH --component ID] [--preset-map FILE] --json");
      const cwd = values.store ? storeProjectRoot(values.store, values.component) : repository().root;
      const repositories = values["preset-map"] ? readMachineMap(values["preset-map"]) : undefined;
      const selected = inspectPreset(cwd, positionals[1], undefined, repositories);
      const instructions = resolveInstructionSnapshot(cwd, positionals[1], undefined, repositories);
      console.log(JSON.stringify({ ...selected, ...(instructions ? { instructionDigest: instructions.digest, provenance: instructions.preset } : {}) }, null, 2));
      return;
    }
    if (args[0] === "store-connections") {
      const { values, positionals } = parseArgs({ args: args.slice(1), allowPositionals: true, options: { file: { type: "string" }, "dry-run": { type: "boolean" }, confirm: { type: "string" }, json: { type: "boolean" } } });
      if (positionals.length || (values.file ? !!values["dry-run"] === !!values.confirm : !!values["dry-run"] || values.confirm !== undefined)) throw new Error("Use store-connections [--file INPUT (--dry-run | --confirm TOKEN)] --json");
      console.log(JSON.stringify(values.file ? editStoreConnections(readSettingsInput(values.file), values.confirm) : readStoreConnections(), null, 2));
      return;
    }
    if (args[0] === "store-settings") {
      const { values, positionals } = parseArgs({ args: args.slice(1), allowPositionals: true, options: {
        change: { type: "string" }, feature: { type: "string" }, map: { type: "string" }, store: { type: "string" }, component: { type: "string" }, kind: { type: "string" }, agent: { type: "string" },
        "preset-map": { type: "string" }, file: { type: "string" }, "connection-check": { type: "boolean" }, "dry-run": { type: "boolean" }, confirm: { type: "string" }, json: { type: "boolean" },
      } });
      if (values["preset-map"] && values.kind !== "openspec") throw Error("--preset-map requires --kind openspec");
      if (positionals.length || !values.store || !["runner", "openspec", "planning-rules", "execution", "coordination", "metadata", "machine-map"].includes(values.kind ?? "") || (values.kind === "planning-rules" ? !values.agent : !!values.agent) ||
          (values.file ? !!values["dry-run"] === !!values.confirm : !!values["dry-run"] || values.confirm !== undefined))
        throw new Error("Use store-settings --store PATH [--component ID] --kind runner|openspec|planning-rules|execution|coordination|metadata|machine-map [--preset-map FILE] [--agent ID] [--change ID] [--feature ID --map FILE] [--file PATCH (--dry-run | --confirm TOKEN)] --json");
      if (values.kind === "execution" && !values.change || values.kind !== "execution" && values.change) throw new Error("Execution settings require --change ID");
      if (values.kind === "coordination" ? !values.feature || !!values.component : values.kind === "machine-map" ? !values.map || !!values.feature || !!values.component : !!values.feature || !!values.map) throw new Error("Coordination settings require --feature ID and optional --map FILE");
      const target = discoverStoreSettings({ storeRoot: values.store, ...(values.feature ? { featureId: values.feature } : {}), ...(values.map ? { mapPath: values.map } : {}), ...(values.change ? { change: values.change } : {}), ...(values.component ? { componentId: values.component } : {}), ...(values.agent ? { agent: values.agent } : {}) })
        .find(target => target.kind === values.kind);
      if (!target) throw new Error("Selected settings target is unavailable; planning-rules requires a configured supplement and --agent ID");
      if (values["connection-check"] && (target.kind !== "machine-map" || values.file)) throw new Error("Connection check requires a saved map and no patch");
      if (values.file && ["runner", "coordination"].includes(target.kind)) {
        const { patch, evidence } = profilePatch(readSettingsInput(values.file) as SettingsPatch, target.path, process.cwd());
        console.log(publicJson(editStoreSettings(target, patch, values.confirm, evidence)));
        return;
      }
      const result = values["connection-check"] ? checkStoreSettingsConnection(target) : ["runner", "execution", "coordination", "metadata", "machine-map"].includes(target.kind)
          ? values.file ? editStoreSettings(target, readSettingsInput(values.file) as SettingsPatch, values.confirm) : readStoreSettings(target)
          : values.file ? await editUpstreamStoreSettings(target, readSettingsInput(values.file) as SettingsPatch, values.confirm, values["preset-map"] ? readMachineMap(values["preset-map"]) : undefined) : await readUpstreamStoreSettings(target);
      console.log(publicJson(result));
      return;
    }
    if (args[0] === "init-execution") {
      const { values, positionals } = parseArgs({
        args: args.slice(1),
        allowPositionals: true,
        options: {
          help: { type: "boolean", short: "h" },
          "dry-run": { type: "boolean" },
          json: { type: "boolean" },
          store: { type: "string" },
          component: { type: "string" },
        },
      });
      jsonOutput = values.json === true;
      if (values.help) {
        console.log("init-execution <change> [--dry-run] [--json]");
        return;
      }
      if (positionals.length !== 1) throw new Error("Use init-execution <change> [--dry-run] [--json]");
      if (values.component && !values.store) throw new Error("--component requires --store");
      const root = values.store ? storeProjectRoot(values.store, values.component) : repository().root;
      const result = initExecution(root, positionals[0], { dryRun: values["dry-run"] === true });
      if (jsonOutput) console.log(publicJson(result));
      else if (!result.created) process.stdout.write(result.yaml);
      else console.log(`Created ${result.path}\nReview the settings, then run openspec-runner validate ${result.change} --json`);
      return;
    }
    if (args[0] === "hook") { await hookCommand(args.slice(1)); return; }
    if (args[0] === "dashboard") { await dashboardCommand(args.slice(1)); return; }
    if (args[0] === "doctor") { await doctorCommand(args.slice(1)); return; }
    if (args[0] === "summary" || (args[0] === "coordination" && args[1] === "summary")) {
      summaryCommand({ cwd: process.cwd(), args }); return;
    }
    if (["coordination", "component"].includes(args[0])) {
      const result = await linkedCommand(args);
      if (args.includes("--help") || args.includes("-h")) console.log(linkedHelp);
      else {
        console.log(publicJson(result));
        if (!jsonOutput && result && typeof result === "object" && "summary" in result) console.log(formatSummaryResult((result as any).summary));
      }
      return;
    }
    const { values: v, positionals: p } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        help: { type: "boolean", short: "h" },
        json: { type: "boolean" },
        tasks: { type: "string" },
        "dry-run": { type: "boolean" },
        "default-model": { type: "string" },
        "default-effort": { type: "string" },
        catalog: { type: "boolean" },
        agent: { type: "string" },
        "default-agent": { type: "string" },
        base: { type: "string" },
        continue: { type: "boolean" },
        abort: { type: "boolean" },
        attempt: { type: "string" },
        session: { type: "string" },
        file: { type: "string" },
        all: { type: "boolean" },
        confirm: { type: "string" },
        final: { type: "boolean" },
        retry: { type: "boolean" },
        "expected-state": { type: "string" },
        "expected-launch": { type: "string" },
        "preset-map": { type: "string" },
        store: { type: "string" },
        feature: { type: "string" },
        component: { type: "string" },
        assignment: { type: "string" },
      },
    });
    const [command, change, task] = p;
    if (!command || v.help) {
      console.log(help);
      return;
    }
    if (args.filter((arg) => arg === "--agent" || arg.startsWith("--agent=")).length > 1)
      throw new Error("Specify --agent at most once");
    if (v.agent !== undefined && !hasHarness(v.agent) && v.agent !== "all")
      throw new Error(`Unknown agent ${v.agent}; available: ${harnessIds().join(", ")}`);
    if (v.agent !== undefined && ["worker", "begin", "report"].includes(command))
      throw new Error("Worker lifecycle commands use the saved batch harness; do not pass --agent");
    if (v["expected-state"] !== undefined &&
        (!["launch", "retry", "recover", "integrate", "reconcile", "feature"].includes(command) || !/^[a-f0-9]{64}$/.test(v["expected-state"])))
      throw new Error("Invalid expected runner state");
    if (v["expected-launch"] !== undefined &&
        (!["launch", "retry"].includes(command) || !/^[a-f0-9]{64}$/.test(v["expected-launch"])))
      throw new Error("Invalid expected launch settings");
    let result: unknown;
    const planningCommand = ["models", "planning-rules", "validate", "execution-settings"].includes(command);
    const planningProject = v.store && planningCommand ? storeProjectRoot(v.store, v.component) : undefined;
    if ((v.feature || v.component || v.assignment) && !v.store) throw new Error("Store scope identifiers require --store");
    if (v.store && command !== "init" && !planningCommand && (!v.feature || !v.component || !["feature", "launch", "retry", "worker", "begin", "report", "status", "integrate", "recover", "reconcile", "attach", "cleanup"].includes(command)))
      throw new Error("Store execution requires --store, --feature and --component on an execution command");
    if (v.store && (["worker", "begin", "report"].includes(command) || command === "feature" && ["worker", "begin", "report"].includes(change)) && !v.assignment) throw new Error("Store callbacks require --assignment");
    const execution = v.store && command !== "init" && !planningCommand ? resolveBoundExecutionContext({ implementationRoot: process.cwd(), storeRoot: v.store,
      featureId: v.feature!, componentId: v.component!, change: command === "feature" ? task : change, assignmentId: v.assignment }) : undefined;
    if (v.all && command !== "cleanup") throw new Error("--all requires cleanup");
    if (v.confirm && !["cleanup", "feature", "execution-settings"].includes(command))
      throw new Error("--confirm requires cleanup, feature approve, or execution-settings");
    if (v["dry-run"] && !["cleanup", "launch", "retry", "feature", "execution-settings"].includes(command))
      throw new Error("--dry-run is supported only for cleanup, launch/retry, feature previews, and execution-settings");
    if ((v.final || v.retry) && command !== "feature") throw new Error("--final and --retry require feature");
    if (v["default-agent"] !== undefined && command !== "init")
      throw new Error("--default-agent is supported only by init");
    if (command === "feature") {
      const action = change, name = task, feature = new Feature(process.cwd(), v["expected-state"], execution, v["preset-map"]);
      if (!action || !name || p.length !== 3) throw new Error("Use feature <action> <change>");
      if (v["expected-state"] && (v["dry-run"] || !["start", "adopt", "approve", "review", "fix", "integrate", "recover", "archive"].includes(action)))
        throw new Error("Expected runner state requires a managed operation");
      if (v.agent || v["default-model"] || v["default-effort"] || v.base || v.tasks)
        throw new Error("Feature agents/base are frozen by plan approval; use --file SETTINGS with feature approve");
      if (v["dry-run"] && !["approve", "review", "fix", "archive"].includes(action))
        throw new Error("This feature action does not support --dry-run");
      if (v.confirm && (action !== "approve" || v["dry-run"])) throw new Error("--confirm requires feature approve without --dry-run");
      if (v.final && action !== "approve") throw new Error("--final requires feature approve");
      if (v.retry && !["review", "fix"].includes(action)) throw new Error("--retry requires feature review/fix");
      if ((v.continue || v.abort) && (action !== "integrate" || v.continue && v.abort || v.attempt))
        throw new Error("Use feature integrate with --attempt, --continue, or --abort");
      switch (action) {
        case "start": case "adopt": result = feature.start(name, action === "adopt"); break;
        case "status": result = feature.status(name); break;
        case "approve":
          if (v.final) result = v["dry-run"] ? feature.finalPreview(name) : feature.approveFinal(name, v.confirm ?? "");
          else {
            if (!v.file) throw new Error("Plan approval requires --file SETTINGS containing implementation, review, and repair settings");
            const input = readSettingsInput(v.file) as FeatureSettings;
            result = v["dry-run"] ? { ...await feature.verifiedPlanPreview(name, input), scenarioReview: [inspectScenarios(feature.read(name).planningRoot, name)] } : await feature.approve(name, input, v.confirm ?? "");
          }
          break;
        case "review": case "fix": {
          const role = action === "review" ? "review" : "repair";
          result = v["dry-run"] ? await feature.verifiedJobPreview(name, role, v.retry) : await feature.launch(name, role, v.retry);
          break;
        }
        case "integrate": result = feature.integrate(name, v.attempt, v.continue ? "continue" : v.abort ? "abort" : undefined); break;
        case "archive":
          result = v["dry-run"] ? feature.archivePreview(name) : feature.archive(name);
          if ((result as any)?.lifecycle?.key?.hook === "change.archive.before") process.exitCode = 1;
          break;
        case "worker": case "begin": case "report": case "recover":
          if (!v.attempt) throw new Error("Feature job protocol requires --attempt");
          if (action === "worker") result = await feature.worker(name, v.attempt);
          else if (action === "recover") result = feature.recover(name, v.attempt);
          else if (action === "begin") result = feature.begin(name, v.attempt, v.session);
          else {
            if (!v.file) throw new Error("Feature report requires --file");
            result = feature.report(name, v.attempt, json(v.file));
          }
          break;
        default: throw new Error(`Unknown feature action: ${action}`);
      }
    }
    else if (command === "init") {
      if (v.store) {
        if (!v.file || v.feature || v.component || v.assignment || v.agent || v["default-agent"] || v["default-model"])
          throw new Error("Store setup requires init --store CHECKOUT --file MANIFEST; harness settings come from the manifest");
        result = initStore({ storeRoot: v.store, manifest: readSettingsInput(v.file) });
      } else result = init(process.cwd(), v.agent ?? "codex", v["default-agent"], v["default-model"]);
    }
    else if (command === "models") {
      let configuredVersion: 1 | 2 | undefined;
      let defaultAgent: string | undefined;
      let configured: ReturnType<typeof configFrom> | undefined;
      let catalogCwd = process.cwd();
      if (!v.agent || v.catalog) {
        try {
          const root = planningProject ?? repository(process.cwd()).root;
          const path = resolve(root, "openspec/runner.yaml");
          if (existsSync(path)) {
            const config = configFrom(parse(readFileSync(path, "utf8")));
            configured = config;
            catalogCwd = root;
            configuredVersion = config.version;
            defaultAgent = config.defaultAgent;
          }
        } catch {
          // Outside a configured project, preserve the unqualified Codex command.
        }
      }
      const adapter = getHarness(v.agent ?? defaultAgent ?? "codex");
      if (v.catalog) {
        let interrupted: number | undefined;
        const sigint = () => { interrupted ??= 130; }, sigterm = () => { interrupted ??= 143; };
        // Own only this read-only catalog request, never mutation commands.
        process.on("SIGINT", sigint); process.on("SIGTERM", sigterm);
        try {
          const catalog = await modelCatalog(adapter.id, catalogCwd, configured?.agents[adapter.id]?.defaultModel);
          result = catalog;
          if (interrupted) {
            const uncertain = catalog.reason?.includes("Process termination is uncertain") ? "; process termination is uncertain" : "";
            throw Object.assign(new Error(`Model catalog interrupted${uncertain}`), { exitCode: interrupted });
          }
        } finally {
          process.removeListener("SIGINT", sigint); process.removeListener("SIGTERM", sigterm);
        }
      }
      else {
        const discovered = await adapter.models();
        result = v.agent || configuredVersion === 2
        ? discovered
        : adapter.id === "codex"
          ? discovered.models
          : discovered;
      }
    } else if (command === "execution-settings") {
      if (!change || p.length !== 2 || !v.file || !!v["dry-run"] === !!v.confirm)
        throw new Error("Use execution-settings <change> --file PATCH with --dry-run or --confirm TOKEN");
      if (planningProject && v.assignment) throw new Error("Imported settings are frozen; edit Store planning inputs and obtain renewed coordinator approval");
      result = editExecutionSettings(change, readSettingsInput(v.file), v.confirm, v.store ?? process.cwd(), planningProject);
    }
    else {
      if (!change) throw new Error("Specify a change name");
      const r = new Runner(process.cwd(), v["expected-state"], execution, v["preset-map"]),
        ids = v.tasks?.split(",").map((x) => x.trim()) ?? [];
      switch (command) {
        case "validate": {
          const plan = planningProject ? loadPlan(planningProject, change) : r.plan(change);
          const state = r.read(change), approval = readFeature(r.repo.stateDir, change)?.approval;
          const modelPolicy = evaluatePlanPolicy(plan, { inherited: approval?.implementation, satisfied: task => !!state && r.satisfied(state, task) });
          const instructionSnapshot = planningProject
            ? resolveInstructionSnapshot(planningProject, change, undefined, v["preset-map"] ? readMachineMap(v["preset-map"]) : undefined)
            : r.resolveInstructions(change);
          const checkedReadiness = readiness(planningProject ?? r.repo.root, change, instructionSnapshot);
          const visibleReadiness = instructionSnapshot ? { status: checkedReadiness.status, instructions: {
            schemaName: instructionSnapshot.schema, ...(instructionSnapshot.preset ? { preset: instructionSnapshot.preset.name } : {}),
            state: checkedReadiness.instructions.state, instructionDigest: instructionSnapshot.digest,
            contextCount: instructionSnapshot.context.length, guidanceCount: instructionSnapshot.apply.guidance.length,
          } } : checkedReadiness;
          result = {
            valid: true,
            agent: plan.agent,
            harness: plan.agent,
            tasks: plan.tasks,
            assignments: plan.assignments,
            modelPolicy,
            fingerprint: plan.fingerprint,
            openspec: visibleReadiness,
            ...(planningProject ? { planningRoot: planningProject, implementationRoot: r.repo.root } : {}),
          };
          break;
        }
        case "status":
          result = readFeature(r.repo.stateDir, change) ? new Feature(process.cwd(), undefined, execution).status(change) : r.status(change);
          break;
        case "launch":
        case "retry": {
          const plan = r.plan(change),
            selected = command === "retry" ? [task] : ids,
            selectedAgent = v.agent ?? plan.agent ?? plan.config.defaultAgent ?? "codex",
            adapter = getHarness(selectedAgent),
            agentConfig = plan.config.agents[selectedAgent];
          if (selected.some((x) => !x))
            throw new Error("Specify a task for retry");
          let inherited: HarnessSettings | undefined;
          const managed = readFeature(r.repo.stateDir, change);
          if (managed && (v.agent || v["default-model"] || v["default-effort"] || v.base))
            throw new Error("Managed execution uses approved settings and base; revise plan approval to change them");
          const configured = v["default-model"] ?? agentConfig?.defaultModel ?? plan.config.defaultModel;
          if (managed) {
            // Runner.preview uses the fully resolved per-task approval snapshot.
          } else if (configured !== "session")
            inherited = {
              model: configured,
              ...(v["default-effort"] ? { effort: v["default-effort"] } : {}),
            };
          else {
            if (selectedAgent === "codex") {
              try {
                inherited = await sessionSettings();
              } catch (e) {
                if (
                  selected.some(
                    (id) =>
                      !plan.assignments[id]?.model ||
                      plan.assignments[id].model === "session",
                  )
                )
                  throw e;
              }
            } else if (selected.some((id) => !plan.assignments[id]?.model || plan.assignments[id].model === "session")) {
              throw new Error(`${adapter.displayName} calling-session model inheritance is unsupported; pass --default-model or assign explicit models`);
            }
          }
          if (inherited && v["default-effort"]) inherited.effort = v["default-effort"];
          // Explicit different models must use their own advertised default, never global config effort.
          const defaults = new Map<string, string>();
          const preview = r.preview(
            change,
            selected,
            inherited,
            v.base,
            command === "retry",
            selectedAgent,
          );
          if (!managed && selectedAgent === "codex") {
            const catalog = await modelCatalog(selectedAgent, r.repo.root, undefined, true);
            for (const entry of catalog.entries)
              if (entry.defaultEffort) defaults.set(entry.selector, entry.defaultEffort);
            for (const { settings } of preview.tasks) {
              const entry = catalog.entries.find(item => item.selector === settings.model);
              if (settings.effort && entry?.efforts?.length && !entry.efforts.includes(settings.effort))
                throw new Error(`Codex model ${settings.model} does not advertise effort ${settings.effort}; choose ${entry.efforts.join(", ")}`);
            }
            for (const t of preview.tasks)
              if (
                !t.settings.effort &&
                !defaults.has(t.settings.model)
              )
                throw new Error(
                  `No default effort advertised for ${t.settings.model}; set effort in execution.yaml or --default-effort for inherited tasks`,
                );
          }
          let capabilities: HarnessCapabilities | undefined;
          const preflight = createPolicyPreflight();
          const modelPolicy = managed ? readFeature(r.repo.stateDir, change)!.approval!.modelPolicy : plan.modelPolicy;
          for (const item of preview.tasks) capabilities = await preflight({ settings: { ...item.settings, harness: selectedAgent,
            effort: item.settings.effort ?? defaults.get(item.settings.model) }, modelPolicy,
            subject: "task", role: "implementation", taskType: plan.assignments[item.task].taskType }, r.repo.root) ?? capabilities;
          capabilities ??= await adapter.capabilities(r.repo.root, preview.tasks[0]?.settings);
          if (selectedAgent === "claude" && capabilities.supported) {
            const unsupported = preview.tasks.find(({ settings }) => settings.effort &&
              (!capabilities.features.effort || capabilities.supportedEfforts?.length && !capabilities.supportedEfforts.includes(settings.effort)));
            if (unsupported) throw new Error(`Claude CLI does not support effort ${unsupported.settings.effort}`);
          }
          if (v["dry-run"]) {
            result = {
              ...preview,
              executionIdentity: launchIdentity(preview, defaults),
              capabilities,
              permissionPolicy: {
                permissionMode: agentConfig?.permissionMode ?? (selectedAgent === "claude" ? "dontAsk" : undefined),
                allowedTools: agentConfig?.allowedTools ?? [],
              },
              tasks: preview.tasks.map((t) => ({
                ...t,
                ...(!managed && { modelSource: plan.assignments[t.task].model && plan.assignments[t.task].model !== "session"
                  ? "Explicit task assignment takes precedence"
                  : v["default-model"] ? "Launch default" : configured === "session" ? "Calling session" : "Project default" }),
                settings: {
                ...t.settings,
                  effort:
                    t.settings.effort ??
                    defaults.get(t.settings.model),
                },
              })),
            };
          } else {
            if (!capabilities.supported)
              throw new Error(`${adapter.displayName} is not ready: ${capabilities.reasons.join("; ")}`);
            result = await r.launch(
              change,
              selected,
              inherited,
              v.base,
              command === "retry",
              defaults,
              selectedAgent,
              v["expected-launch"],
            );
          }
          break;
        }
        case "recover":
          if (!task) throw new Error("Specify a task");
          result = r.recover(change, task);
          break;
        case "attach":
          if (!task) throw new Error("Specify a task");
          result = r.attach(change, task);
          break;
        case "integrate":
          if (
            (v.continue && v.abort) ||
            ((v.continue || v.abort) && ids.length)
          )
            throw new Error("Use either --tasks, --continue, or --abort");
          result = r.integrate(
            change,
            ids,
            v.continue ? "continue" : v.abort ? "abort" : undefined,
          );
          break;
        case "cleanup":
          result = r.cleanup(change, ids, { all: v.all, dryRun: v["dry-run"], attempt: v.attempt, confirm: v.confirm });
          break;
        case "worker":
          if (!task || !v.attempt) throw new Error("Specify task and --attempt");
          result = await r.worker(change, task, v.attempt);
          break;
        case "reconcile":
          result = r.reconcile(change);
          break;
        case "begin":
          if (!task || !v.attempt)
            throw new Error("Specify task and --attempt");
          result = r.begin(change, task, v.attempt, v.session);
          break;
        case "report":
          if (!task || !v.attempt || !v.file)
            throw new Error("Specify task, --attempt, and --file");
          result = r.report(change, task, v.attempt, json(v.file));
          break;
        default:
          throw new Error(`Unknown command: ${command}`);
      }
      const cleanup = command === "cleanup" ? result as any : (result as any)?.cleanup;
      if (!jsonOutput && !v["dry-run"] && !v.confirm && process.stdin.isTTY && cleanup?.results) {
        const input = createInterface({ input: process.stdin, output: process.stdout });
        try {
          for (const item of cleanup.results) {
            if (item.status !== "confirmation-required") continue;
            console.log(`${item.path}\n${item.reasons.join("\n")}\n${item.changes ?? ""}\nIgnored build/dependency files also disappear. Branches and reports remain.`);
            const answer = await input.question("Delete this worktree and close the reviewed terminal? Type delete to confirm; Enter keeps it: ");
            if (answer.trim() === "delete") {
              const approved = r.cleanup(change, cleanup.scope.tasks, { all: cleanup.scope.all, attempt: item.attempt, confirm: item.token });
              Object.assign(item, approved.results[0]);
            }
          }
        } finally { input.close(); }
      }
      if (command === "cleanup" && cleanup?.results?.some((x: any) => x.status === "failed")) process.exitCode = 1;
    }
    if (jsonOutput) console.log(publicJson(result));
    else if (Array.isArray(result) && result.some((x) => x.command))
      for (const entry of result)
        console.log(
          `${entry.task} (${entry.phase})\n${entry.error ? entry.error + "\n" : ""}${entry.command}\n`,
        );
    else {
      console.log(publicJson(result));
      if (result && typeof result === "object" && "summary" in result) console.log(formatSummaryResult((result as any).summary));
    }
  } catch (e: any) {
    const message = String(e.message).replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
    console.error(
      jsonOutput ? JSON.stringify({ error: message, ...(e.gate ? { lifecycle: e.gate } : {}), ...(e.code === "stale-preview" || /stale/i.test(message) && ["model-policy", "planning-supplement"].includes(args[0]) ? { code: "stale-preview" } : {}) }) : `Error: ${message}`,
    );
    process.exitCode = e.exitCode === 130 || e.exitCode === 143 ? e.exitCode : 1;
  }
}
