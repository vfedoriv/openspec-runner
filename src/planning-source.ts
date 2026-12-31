import { inventory } from "./plan-diff.js";
import { decodeInstructionSnapshot, type InstructionSnapshot } from "./openspec-snapshot.js";
import { presetLinks, resolveInstructionSnapshot, portablePresetPaths, assertPinnedInstructionDeclarations } from "./openspec-presets.js";
import { createModelPolicySnapshot, parseModelPolicy } from "./model-policy.js";
import { readModelPolicy } from "./model-policy-source.js";
import { assertSupportedOpenSpecDeclarations } from "./openspec-capabilities.js";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { parse } from "yaml";
import {
  committedBlob, committedBlobs, committedTreeEntries, pinContext, pinReferenceContext, repinContext, resolveContext, safeContextPath,
  type ContextFile, type OpenSpecExecutor,
} from "./openspec-context.js";
import {
  applyInstructions, assignmentsFrom, configFrom, executionAgentFrom, loadPlan,
  tasksFrom, uncheckedTaskContent, type Config, type Plan,
} from "./plan.js";
import { samePath } from "./platform-paths.js";
import { assertRemovablePlanningTree } from "./store-cleanup.js";
import { assertRepositoryIdentity, git, repository, run } from "./system.js";

export interface StorePlanningSource {
  instructions?: InstructionSnapshot;
  kind: "store";
  repository: string;
  revision: string;
  openspecRoot: string;
  change: string;
  /** Paths are relative to the Store Git root. Content round-trips exact UTF-8 blob bytes. */
  files: ContextFile[];
  /** Approved selection roots, including the optional model policy path. */
  selections: string[];
  /** Independent of unrelated Store commits and completion marks on numbered tasks. */
  fingerprint: string;
}
export type PlanningSource = { kind: "local"; root: string; change: string } | StorePlanningSource;

export function storeId(value: string): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(value) ||
      ["__proto__", "constructor", "prototype"].includes(value) || /^(?:aux|con|prn|nul|com[0-9]|lpt[0-9])$/i.test(value))
    throw new Error(`Unsafe Store path ID: ${value}`);
  return value;
}
function filePath(value: string): string {
  safeContextPath(value);
  if (value.split("/").some(part => /[<>:"|?*]|[. ]$/.test(part) ||
      /^(?:\.git|\.openspec-runner)$/i.test(part) || /^(?:aux|con|prn|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))
    throw new Error(`Unsafe portable Store file path: ${value}`);
  return value;
}
function projectPath(openspecRoot: string) {
  const match = /^components\/([^/]+)\/openspec$/.exec(filePath(openspecRoot));
  if (!match) throw new Error("Expected a component OpenSpec root under components/<component>/openspec");
  return `components/${storeId(match[1])}`;
}
/** Reject redirected directories, including dangling links, before using paths for commands or writes. */
export function unredirectedStorePath(root: string, ...parts: string[]): string {
  const path = resolve(root, ...parts);
  const rel = relative(root, path);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) throw new Error("Path escapes the selected Store root");
  for (let ancestor = path; ; ancestor = dirname(ancestor)) {
    if (lstatSync(ancestor, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error(`Redirected Store path contains a symlink: ${ancestor}`);
    if (dirname(ancestor) === ancestor) return path;
  }
}
export function storeCheckout(root: string, identity: string) {
  const path = unredirectedStorePath(root);
  const repo = repository(path);
  if (!samePath(path, repo.root)) throw new Error("Store checkout must be a Git repository root");
  assertRepositoryIdentity({ root: repo.root, repository: identity });
  return repo;
}

type StoreSelection = Pick<StorePlanningSource, "repository" | "revision" | "openspecRoot" | "change">;
function validateSelection(source: StoreSelection) {
  if (typeof source.repository !== "string" || !source.repository.trim() || isAbsolute(source.repository) ||
      /^(?:file:|\.|[a-z]:|\\)/i.test(source.repository) || /[\x00-\x1f]/.test(source.repository))
    throw new Error("Expected a portable Store repository identity");
  if (typeof source.revision !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(source.revision))
    throw new Error("Store plan requires a full Git revision");
  storeId(source.change);
  return projectPath(source.openspecRoot);
}
function supplementPaths(config: Config, project: string) {
  const paths = Object.values(config.agents).flatMap(agent => agent.planningRules ? [`${project}/${filePath(agent.planningRules)}`] : []);
  return [...new Set(paths)];
}
function closedObject(value: unknown, fields: string[], label: string) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype)
    throw new Error(`Invalid Store ${label}`);
  for (const field of Object.keys(value))
    if (!fields.includes(field)) throw new Error(`Unknown Store ${label} field: ${field}`);
}
function assertPortableInventory(paths: string[]) {
  const seen = new Map<string, { spelling: string; directory: boolean }>();
  for (const path of paths) {
    const parts = filePath(path).split("/");
    let spelling = "";
    for (const [index, part] of parts.entries()) {
      spelling = spelling ? `${spelling}/${part}` : part;
      const key = spelling.normalize("NFC").toUpperCase(), previous = seen.get(key);
      const directory = index < parts.length - 1;
      if (previous && (previous.spelling !== spelling || !previous.directory || !directory))
        throw new Error(`Conflicting portable Store paths: ${previous.spelling} and ${spelling}`);
      seen.set(key, { spelling, directory });
    }
  }
}
function parseStorePlan(source: StoreSelection & { files: ContextFile[]; selections?: string[]; instructions?: InstructionSnapshot }, mode: "pinned" | "comparison" = "pinned"): Plan {
  const project = validateSelection(source);
  const directory = `${source.openspecRoot}/changes/${source.change}`;
  const contents = new Map<string, string>();
  if (!Array.isArray(source.files)) throw new Error("Store planning source requires a file inventory");
  for (const file of source.files) {
    closedObject(file, ["path", "content"], "planning file");
    if (typeof file.content !== "string" || typeof file.path !== "string" || !file.path.startsWith(`${project}/`))
      throw new Error("Store planning file is outside its component project or lacks UTF-8 content");
    if (contents.has(file.path)) throw new Error(`Duplicate Store planning path: ${file.path}`);
    contents.set(file.path, file.content);
  }
  assertPortableInventory([...contents.keys()]);
  if (!Array.isArray(source.selections) || !source.selections.includes(`${source.openspecRoot}/model-policy.yaml`)) throw new Error("Unsupported Store planning pin; regenerate and obtain fresh approval including model-policy selection");
  {
    if (!Array.isArray(source.selections) || !source.selections.length ||
        source.selections.some(path => typeof path !== "string" || !filePath(path).startsWith(`${project}/`)) ||
        JSON.stringify(source.selections) !== JSON.stringify([...new Set(source.selections)].sort()) ||
        [...contents.keys()].some(path => !source.selections!.some(selection => path === selection || path.startsWith(`${selection}/`))))
      throw new Error("Invalid Store planning selection scope");
  }
  const read = (path: string): string => {
    const content = contents.get(path);
    if (content === undefined) throw new Error(`Missing committed Store planning file: ${path}`);
    return content;
  };
  if (source.instructions !== undefined) decodeInstructionSnapshot(source.instructions);
  const projectSettings = parse(contents.get(`${source.openspecRoot}/config.yaml`) ?? "{}");
  const metadata = parse(contents.get(`${directory}/.openspec.yaml`) ?? "{}");
  if (mode === "comparison") {
    const links = presetLinks(projectSettings?.presets);
    if (metadata?.preset !== undefined && !links.some(link => link.use.includes(metadata.preset)))
      throw new Error("Selected Store preset is not linked");
  } else {
    assertPinnedInstructionDeclarations(source.files, source.openspecRoot, source.change, source.instructions);
    if ((projectSettings?.presets !== undefined || metadata?.preset !== undefined) && !source.instructions) throw new Error("Preset declarations require a verified instruction snapshot; obtain fresh coordinator approval");
    if (source.instructions && metadata?.preset !== source.instructions.preset?.name) throw new Error("Pinned preset selection differs from instruction snapshot");
  }
  const tasksPath = `${directory}/tasks.md`, tasks = tasksFrom(read(tasksPath));
  const config = configFrom(parse(read(`${source.openspecRoot}/runner.yaml`)));
  if (config.version !== 2) throw new Error("Unsupported planning config; regenerate runner.yaml with version: 2 and obtain fresh approval");
  for (const path of supplementPaths(config, project)) read(path);
  const execution = parse(read(`${directory}/execution.yaml`));
  const files = [...contents.keys()].sort();
  const hash = createHash("sha256");
  hash.update(JSON.stringify([source.repository, source.openspecRoot, source.change]));
  if (source.selections) hash.update(JSON.stringify(source.selections));
  for (const path of files) {
    const content = read(path);
    hash.update(JSON.stringify([path, path === tasksPath ? uncheckedTaskContent(content, tasks) : content]));
  }
  return {
    modelPolicy: contents.has(`${source.openspecRoot}/model-policy.yaml`) ? createModelPolicySnapshot(parseModelPolicy(read(`${source.openspecRoot}/model-policy.yaml`))) : null,
    change: source.change, directory, relativeDir: directory, tasks, assignments: assignmentsFrom(execution, tasks),
    config, agent: executionAgentFrom(execution) || config.defaultAgent, fingerprint: hash.digest("hex"), files,
  };
}
export function loadSourcePlan(source: PlanningSource): Plan {
  if (source.kind === "local") return loadPlan(source.root, source.change);
  return loadStorePlan(source);
}
function loadStorePlan(source: StorePlanningSource): Plan {
  if (source?.kind !== "store") throw new Error("Expected a Store planning source");
  closedObject(source, ["kind", "repository", "revision", "openspecRoot", "change", "files", "fingerprint", "selections", "instructions"], "planning source");
  const plan = parseStorePlan(source);
  if (source.fingerprint !== plan.fingerprint) throw new Error("Store planning source fingerprint mismatch");
  return plan;
}

type PinOptions = StoreSelection & { storeRoot: string; execute?: OpenSpecExecutor; kind?: "store"; selections?: string[]; repositories?: Readonly<Record<string,string>> };

/** Materialize the committed component for discovery, including auxiliary schema inputs and binary assets. */
function withCommittedProject<T>(options: PinOptions, inspect: (root: string, cwd: string) => T): T {
  const project = validateSelection(options), store = storeCheckout(options.storeRoot, options.repository);
  unredirectedStorePath(store.root, options.openspecRoot, "changes", options.change);
  if (git(store.root, "rev-parse", `${options.revision}^{commit}`) !== options.revision)
    throw new Error("Store plan revision must identify a commit");
  const entries = committedTreeEntries(store.root, options.revision, project);
  if (!entries.length) throw new Error(`Missing committed Store project: ${project}`);
  assertPortableInventory(entries.map(entry => entry.path));
  for (const entry of entries) {
    if (!entry.path.startsWith(`${project}/`) || entry.type !== "blob" || !["100644", "100755"].includes(entry.mode))
      throw new Error(`Committed Store project cannot contain a symlink or non-file: ${entry.path}`);
  }
  const runtime = resolve(store.root, ".openspec-runner");
  let createdRuntime = false, scratch: string | undefined;
  try {
    while (!scratch) {
      unredirectedStorePath(store.root, runtime);
      try { mkdirSync(runtime, { mode: 0o700 }); createdRuntime = true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      try { scratch = mkdtempSync(unredirectedStorePath(runtime, "validate-")); }
      catch (error) {
        // A finishing preview can remove its empty parent between mkdir and mkdtemp.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        createdRuntime = false;
      }
    }
    const blobs = committedBlobs({ root: store.root, objects: entries.map(entry => entry.object) });
    for (const [index, entry] of entries.entries()) {
      const path = unredirectedStorePath(scratch, entry.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, blobs[index], { flag: "wx", mode: 0o600 });
    }
    return inspect(store.root, resolve(scratch, project));
  } finally {
    if (scratch) {
      const removable = unredirectedStorePath(runtime, scratch);
      assertRemovablePlanningTree(removable);
      rmSync(removable, { recursive: true, force: true });
    }
    if (createdRuntime) {
      try { rmdirSync(runtime); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOTEMPTY") throw error; }
    }
  }
}
function pinProject(options: PinOptions, root: string, cwd: string): StorePlanningSource {
  const collectionPaths = portablePresetPaths(cwd);
  const instructions = resolveInstructionSnapshot(cwd, options.change, options.execute, options.repositories);
  assertSupportedOpenSpecDeclarations(cwd, options.change, !!instructions);
  const project = projectPath(options.openspecRoot), changeRoot = resolve(cwd, "openspec/changes", options.change);
  const context = resolveContext({ cwd, change: options.change, execute: options.execute, expectedProjectRoot: cwd });
  unredirectedStorePath(context.changeRoot);
  if (!samePath(context.implementationRoot, root) || !samePath(context.planningRoot, cwd) || !samePath(context.changeRoot, changeRoot))
    throw new Error("OpenSpec returned a planning root or change root outside the selected Store project");
  for (const path of context.artifactPaths) unredirectedStorePath(path);
  const { repository: identity, revision, openspecRoot, change } = options;
  // Git selection paths are Store-relative; the tool reported paths in the isolated component.
  const planningRoot = resolve(root, project);
  const fromSnapshot = (path: string) => unredirectedStorePath(planningRoot, relative(cwd, path));
  const pin = pinContext({ planningRepositoryRoot: root, context: { ...context, planningRoot, changeRoot: fromSnapshot(changeRoot),
    artifactPaths: context.artifactPaths.map(fromSnapshot) }, repository: identity, revision, extraPaths: collectionPaths.map(path => `${project}/${path}`) });
  const files = new Map(pin.files.map(file => [file.path, file]));
  const runner = files.get(`${openspecRoot}/runner.yaml`);
  if (!runner) throw new Error("Missing committed Store runner.yaml");
  const supplements = [...supplementPaths(configFrom(parse(runner.content)), project), ...(readModelPolicy(cwd).status === "present" ? [`${openspecRoot}/model-policy.yaml`] : [])].filter(path => !files.has(path));
  if (supplements.length) {
    for (const file of pinReferenceContext({ root, repository: identity, revision, relevantPaths: supplements }).files)
      files.set(file.path, file);
  }
  for (const path of files.keys()) unredirectedStorePath(root, filePath(path));
  const source = { ...(instructions ? { instructions } : {}), kind: "store" as const, repository: identity, revision, openspecRoot, change,
    selections: [...new Set([...(pin.selections ?? []), ...supplements, `${openspecRoot}/model-policy.yaml`])].sort(),
    files: [...files.keys()].sort().map(path => files.get(path)!) };
  return { ...source, fingerprint: parseStorePlan(source).fingerprint };
}
/** Resolve OpenSpec from the approved Git project and pin its portable file inventory. */
export function pinStorePlan(options: PinOptions): StorePlanningSource {
  return withCommittedProject(options, (root, cwd) => pinProject(options, root, cwd));
}

/** Observe pinned inputs and default project selections using Git only; no tool or scratch checkout. */
export function readStorePlanRevision(options: { storeRoot: string; source: StorePlanningSource; revision: string }): StorePlanningSource {
  const candidate = observeStoreRevision(options, true);
  return { ...candidate, fingerprint: parseStorePlan(candidate).fingerprint };
}

// Deleted optional artifacts are findings for diagnosis. Execution continues
// to require every pinned path via readStorePlanRevision.
export function currentStoreInventory(options: { storeRoot: string; source: StorePlanningSource; revision: string },
  inspectTasks: (text: string) => void, inspectFiles?: (files: ContextFile[]) => void) {
  const candidate = observeStoreRevision(options, false);
  const tasks = candidate.files.find(file => file.path === `${candidate.openspecRoot}/changes/${candidate.change}/tasks.md`);
  if (tasks) inspectTasks(tasks.content);
  // Only declarations are observable offline. The approved digest stays
  // unknown for the current revision and cannot authorize execution.
  const plan = parseStorePlan(candidate, "comparison");
  inspectFiles?.(candidate.files);
  return inventory(plan, candidate.files, options.source.instructions);
}
function observeStoreRevision(options: { storeRoot: string; source: StorePlanningSource; revision: string }, requirePinned: boolean) {
  const { source, revision } = options;
  loadSourcePlan(source);
  const root = storeCheckout(options.storeRoot, source.repository).root;
  const pinned = repinContext({ root, revision, context: { version: 1, repository: source.repository,
    revision: source.revision, files: requirePinned ? source.files.filter(file => file.path !== `${source.openspecRoot}/model-policy.yaml`) : [],
    selections: source.selections, fingerprint: "" } });
  return { ...source, revision, files: pinned.files };
}

/** Approval checks must inspect the committed component project and run OpenSpec in that project. */
export function validateStorePlanReadiness(options: { storeRoot: string; source: StorePlanningSource; execute?: OpenSpecExecutor; repositories?: Readonly<Record<string,string>> }) {
  const { source, storeRoot, execute } = options;
  loadStorePlan(source);
  const project = projectPath(source.openspecRoot), root = storeCheckout(storeRoot, source.repository).root;
  function assertRevision() {
    if (git(root, "--no-optional-locks", "diff", "--no-ext-diff", "--name-only", source.revision, "--", project) ||
        git(root, "ls-files", "--others", "-z", "--", project))
      throw new Error("OpenSpec validation requires the committed component project at the approved revision");
    // Git's index can suppress worktree stat checks. Read each selected input as well.
    for (const file of source.files) {
      const actual = readFileSync(unredirectedStorePath(root, file.path), "utf8");
      if (actual.replace(/\r\n/g, "\n") !== file.content.replace(/\r\n/g, "\n"))
        throw new Error(`OpenSpec validation requires committed planning bytes: ${file.path}`);
    }
  }
  assertRevision();
  const pin = { ...source, storeRoot, execute, repositories: options.repositories };
  return withCommittedProject(pin, (store, cwd) => {
    const pinned = pinProject(pin, store, cwd);
    const approved = new Map(source.files.map(file => [file.path, file.content]));
    if (pinned.files.length !== approved.size || pinned.files.some(file => approved.get(file.path) !== file.content))
      throw new Error("Store plan bytes differ from the selected Git revision");
    if (pinned.instructions?.digest !== source.instructions?.digest) throw new Error("Store effective instructions changed; obtain fresh approval");
    const instructions = applyInstructions(cwd, source.change, execute, source.instructions);
    const args = ["validate", source.change, "--strict", "--json"];
    if (execute) execute({ command: "openspec", args, cwd });
    else run("openspec", args, cwd);
    assertRevision();
    return instructions;
  });
}

export function storeInventory(source: StorePlanningSource) {
  return inventory(loadSourcePlan(source), source.files, source.instructions);
}
