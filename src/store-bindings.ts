import { fileURLToPath } from "node:url";
import type { BindingOperation } from "./settings-types.js";
import { assertIdleClone, withIdleClone } from "./store-ownership.js";
import { pendingStoreSettingsOperations } from "./store-settings-guards.js";
import { withStoreSettingsMutation } from "./store-settings-mutation.js";
import { assertSupportedOpenSpecConfiguration, dedicatedContracts } from "./openspec-capabilities.js";
import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { parse } from "yaml";
import type { OpenSpecExecutor } from "./openspec-context.js";
import { readOpenSpecJson } from "./openspec-instructions.js";
import { storeId, unredirectedStorePath } from "./planning-source.js";
import { file, gitObservation, invoke } from "./store-observation.js";
import { attempt, git, gitRaw, repository } from "./system.js";

export interface BindingObservation {
  mode: "shared" | "dedicated" | "none";
  id?: string;
  path?: string;
  binding?: string;
  code?: string;
  fix?: string;
  identity?: string;
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const yaml = (bytes: string) => parse(Buffer.from(bytes, "base64").toString("utf8"), { uniqueKeys: true });
const executeOpenSpec: OpenSpecExecutor = ({ args, cwd }) => {
  const result = invoke(args, cwd);
  if (result.exitCode) throw Object.assign(new Error(result.stdout || result.stderr), result);
  return result.stdout;
};

function directory(path: string) {
  if (typeof path !== "string" || !isAbsolute(path) || /[\x00-\x1f]/.test(path) || resolve(path) !== path ||
      realpathSync(unredirectedStorePath(path)) !== path) throw new Error("Expected an absolute canonical directory");
  const stat = lstatSync(path);
  if (!stat.isDirectory()) throw new Error("Expected a real directory");
  return { path, dev: stat.dev, ino: stat.ino, created: stat.birthtimeMs };
}

function declaration(project: string) {
  const redirects = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_NAMESPACE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"];
  if (redirects.some(name => process.env[name] !== undefined)) throw new Error("Clear Git redirection variables before inspecting a project binding");
  const location = directory(project);
  const files = ["config.yaml", "config.yml"].map(name => file(unredirectedStorePath(project, "openspec", name)));
  const configs = files.filter(value => value !== null);
  if (configs.length > 1) throw new Error("Ambiguous Store configuration");
  const config = configs.length ? yaml(configs[0]) : {};
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Expected a project configuration mapping");
  const pointer = config.store;
  if (pointer === undefined) return;
  const scalar = typeof pointer === "string";
  if (!scalar && (!pointer || typeof pointer !== "object" || Array.isArray(pointer) ||
      Object.keys(pointer).some(key => !["id", "checkout", "remote"].includes(key)) ||
      pointer.remote !== undefined && typeof pointer.remote !== "string")) throw new Error("Invalid Store pointer");
  const id = storeId(scalar ? pointer : pointer.id);
  const mode: unknown = scalar || pointer.checkout === undefined ? "shared" : pointer.checkout;
  if (mode !== "shared" && mode !== "dedicated") throw new Error("Unsupported Store checkout mode");
  const binding = unredirectedStorePath(project, "openspec", ".local", "store-checkout.yaml");
  return { location, config, configDigest: digest(files), id, mode, binding, bytes: file(binding) } as const;
}

function checkout(path: string, id: string) {
  const location = directory(path);
  const bytes = file(unredirectedStorePath(path, ".openspec-store", "store.yaml"));
  const metadata = bytes && yaml(bytes);
  if (metadata?.version !== 1 || metadata.id !== id) throw new Error("Store metadata ID/version mismatch");
  const state = gitObservation(path);
  if (!state?.commit) throw new Error("Store checkout requires a Git commit");
  const repository = attempt(() => git(path, "config", "--get", "openspec-runner.repository"));
  const origin = attempt(() => git(path, "remote", "get-url", "origin"));
  // Keep credentials in remote URLs out of previews. A local clone can name
  // the registered checkout itself as origin even when that has its own remote.
  const originPath = origin?.startsWith("file://") ? fileURLToPath(origin) : origin;
  const originIdentity = originPath && isAbsolute(originPath) ? digest(resolve(originPath)) : origin && digest(origin);
  return { location, repository, originIdentity, common: state.common, admin: state.admin, branch: state.branch,
    head: state.commit, identity: digest({ location, state, bytes, repository, originIdentity }) };
}

function verifyTarget(target: ReturnType<typeof checkout>, registered: ReturnType<typeof checkout>) {
  if (target.location.path === registered.location.path || target.admin.real === registered.admin.real)
    throw new Error("Cannot bind the registered checkout");
  if (registered.repository && target.repository) {
    if (registered.repository !== target.repository) throw new Error("Store repository identity mismatch");
    return;
  }
  if (target.common.real === registered.common.real || target.originIdentity === digest(registered.location.path)) return;
  if (!target.originIdentity || target.originIdentity !== registered.originIdentity)
    throw new Error("Store repository identity mismatch; verify origin or configure matching openspec-runner.repository IDs");
}

export function inspectBinding(project: string, execute = executeOpenSpec): BindingObservation {
  const declared = declaration(project);
  if (!declared) return { mode: "none" };
  const { mode, id, binding, bytes } = declared;
  const base = { mode, id, ...(mode === "dedicated" ? { binding } : {}) };
  try {
    const context = readOpenSpecJson(project, ["context", "--json"], execute);
    const root = context.root;
    if (root?.store_id !== id || root.source !== "declared" || typeof root.path !== "string")
      throw new Error("OpenSpec root does not match the selected project Store");
    const registered = registration(project, id, execute);
    let selected = registered;
    if (mode === "dedicated") {
      const entry = bytes && yaml(bytes);
      if (entry?.version !== 1 || entry.project !== project || entry.store !== id || entry.path !== root.path || root.binding !== binding)
        throw new Error("Store binding does not match selected project and checkout");
      selected = checkout(root.path, id);
      verifyTarget(selected, registered);
    } else if (root.path !== registered.location.path || root.binding !== undefined || bytes !== null) {
      throw new Error("Shared checkout does not match registration");
    }
    return { ...base, path: root.path, identity: digest({ declared, registered, selected, root }) };
  } catch (error: any) {
    if (!error.upstream) throw error;
    return { ...base, code: error.code, fix: error.fix ?? error.message };
  }
}

function registration(project: string, id: string, execute: OpenSpecExecutor) {
  const list = readOpenSpecJson(project, ["store", "list", "--json"], execute);
  const matches = Array.isArray(list.stores) && list.stores.filter((entry: any) => entry?.id === id);
  if (!matches || matches.length !== 1) throw new Error("Expected one Store registration");
  return checkout(matches[0].root, id);
}

export function bindingOperation(input: unknown): BindingOperation | undefined {
  if (!input || typeof input !== "object" || !("kind" in input) || input.kind !== "bind" && input.kind !== "unbind") return;
  const keys = input.kind === "bind" ? ["kind", "project", "path"] : ["kind", "project"];
  if (Object.getPrototypeOf(input) !== Object.prototype || Object.keys(input).some(key => !keys.includes(key)))
    throw new Error("Unknown binding operation field");
  const op = input as BindingOperation;
  for (const path of op.kind === "bind" ? [op.project, op.path] : [op.project]) {
    if (typeof path !== "string" || !isAbsolute(path) || resolve(path) !== path || /[\x00-\x1f]/.test(path))
      throw new Error("Binding paths must be absolute and canonical");
  }
  return op;
}

export function bindingArguments(op: BindingOperation) {
  return ["store", op.kind, ...(op.kind === "bind" ? [op.path] : []), "--json"];
}

function work(path: string) {
  const dirty = gitRaw(path, "--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all").split("\0").filter(Boolean);
  const untracked = dirty.filter(entry => entry.startsWith("?? ")).map(entry => file(unredirectedStorePath(path, entry.slice(3))));
  const upstream = attempt(() => git(path, "rev-parse", "--verify", "@{upstream}"));
  const ahead = upstream ? Number(git(path, "rev-list", "--count", upstream + "..HEAD")) : "unknown";
  return { dirty, upstream, ahead, fingerprint: digest([untracked, gitRaw(path, "diff", "--binary", "HEAD"), gitRaw(path, "diff", "--cached", "--binary")]) };
}

function observe(op: BindingOperation, execute: OpenSpecExecutor) {
  const project = declaration(op.project);
  if (project?.mode !== "dedicated") throw new Error("Project must explicitly request a dedicated Store checkout");
  assertSupportedOpenSpecConfiguration({ ...project.config, store: project.id });
  const implementation = repository(op.project);
  const projectGit = gitObservation(implementation.root);
  if (!projectGit) throw new Error("Expected a Git planning project");
  assertIdleClone(implementation);
  if (pendingStoreSettingsOperations(op.project).length) throw new Error("Active planning project operation; finish or retire it first");
  const version = execute({ command: "openspec", cwd: op.project, args: ["--version"] }).trim();
  const installed = { version, identity: digest([dedicatedContracts(op.project, execute, version), process.env.PATH]) };
  const selected = inspectBinding(op.project, execute);
  if (selected.id !== project.id || selected.mode !== project.mode) throw new Error("Project declaration changed during inspection");
  if (op.kind === "bind" && (project.bytes !== null || selected.code !== "store_checkout_unbound"))
    throw new Error(selected.code && selected.code !== "store_checkout_unbound" ? selected.code : "Already bound; unbind before reassignment");
  const path = op.kind === "bind" ? op.path : selected.path;
  if (!path) throw new Error(selected.code ?? "No checkout to unbind");
  const registered = registration(op.project, project.id, execute);
  const target = checkout(path, project.id);
  if (pendingStoreSettingsOperations(path).length) throw new Error("Active checkout operation; finish or retire it first");
  verifyTarget(target, registered);
  if (target.common.real === implementation.common) throw new Error("Cannot bind the planning project to itself");
  return { installed, implementation, projectGit: digest(projectGit), project: project.location, configDigest: project.configDigest,
    bindingDigest: digest(project.bytes), selected, registered, target, work: work(path) };
}

export interface BindingPreview {
  operation: BindingOperation;
  token: string;
  command: string[];
  effects: string[];
  before: ReturnType<typeof observe>;
  applied: false;
}

export interface BindingResult extends Omit<BindingPreview, "applied"> {
  applied: boolean;
  attempted: true;
  payload?: unknown;
  after?: BindingObservation;
  outcomeError?: string;
  observationError?: string;
  partialEffects: boolean;
  nextSteps: string[];
}

export function editStoreBinding(input: BindingOperation, confirm?: string, execute = executeOpenSpec): BindingPreview | BindingResult {
  const operation = bindingOperation(input);
  if (!operation) throw new Error("Expected bind or unbind");
  const before = observe(operation, execute);
  const args = bindingArguments(operation), token = digest({ operation, before });
  const effects = ["Change only the project-local checkout binding. Keep the checkout and all commits.",
    "Preserve dirty or unpushed work separately. Remote evidence uses local tracking refs only."];
  const preview: BindingPreview = { operation, token, command: ["openspec", ...args], effects, before, applied: false };
  if (confirm === undefined) return preview;
  if (confirm !== token) throw new Error("Binding preview is stale");
  const cwd = operation.project;
  return withStoreSettingsMutation(cwd, () => withIdleClone(before.implementation, () => {
    if (digest({ operation, before: observe(operation, execute) }) !== token) throw new Error("Binding preview is stale");
    let payload, outcomeError, after, observationError;
    const path = before.target.location.path;
    try {
      payload = readOpenSpecJson(cwd, args, execute);
      if (payload.project !== cwd || payload.path !== path || !Array.isArray(payload.status) ||
          payload.status.some((item: any) => !["warning", "info"].includes(item?.severity) || typeof item.code !== "string" || typeof item.message !== "string") ||
          (operation.kind === "bind" ? payload.store !== before.selected.id || payload.binding !== before.selected.binding || payload.changed !== true : payload.removed !== true))
        throw new Error("Unexpected binding mutation response");
    } catch (error) { outcomeError = String(error); }
    try {
      after = inspectBinding(cwd, execute);
      const project = declaration(cwd);
      if (project?.configDigest !== before.configDigest || digest(project.location) !== digest(before.project) ||
          (operation.kind === "bind" ? after.path !== path : after.code !== "store_checkout_unbound" || project.bytes !== null) ||
          registration(cwd, project.id, execute).identity !== before.registered.identity ||
          checkout(path, project.id).identity !== before.target.identity || digest(work(path)) !== digest(before.work))
        throw new Error("Binding, registration or retained checkout could not be verified");
    } catch (error) { observationError = String(error); }
    const partialEffects = !!(outcomeError || observationError);
    return { ...preview, attempted: true, applied: !partialEffects, payload, after, outcomeError, observationError, partialEffects,
      nextSteps: partialEffects ? ["Inspect project binding and retained Git checkout. No rollback or retry was performed."] : [] };
  }));
}
