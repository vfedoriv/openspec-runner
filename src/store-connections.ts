import { verifiedOpenSpecVersion, storeCommandContracts, supportsOpenSpecFlags, assertSupportedOpenSpecDeclarations } from "./openspec-capabilities.js";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { parse } from "yaml";
import { resolveCommand } from "./platform-command.js";
import { samePath } from "./platform-paths.js";
import { locked } from "./system.js";
import { storeId } from "./planning-source.js";
import type { StoreConnectionOperation } from "./settings-types.js";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function invoke(args: string[], cwd: string) {
  try {
    const command = resolveCommand({ executable: "openspec", args, cwd });
    const result = spawnSync(command.executable, command.args, { cwd, env: command.env, windowsHide: true, encoding: "utf8", timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
    return { stdout: result.stdout ?? "", stderr: `${result.stderr ?? ""}${result.error ? String(result.error) : ""}`, exitCode: result.error ? -1 : result.status ?? -1 };
  } catch (error: any) {
    return { stdout: String(error.stdout ?? ""), stderr: String(error.stderr ?? error.message), exitCode: typeof error.status === "number" ? error.status : -1 };
  }
}
function json(args: string[], cwd: string) {
  const result = invoke(args, cwd);
  if (result.exitCode) throw new Error(`OpenSpec ${args.join(" ")}: ${result.stdout || result.stderr}`);
  const value = JSON.parse(result.stdout);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid OpenSpec JSON response");
  return value;
}
function plain(args: string[], cwd: string) {
  const result = invoke(args, cwd);
  if (result.exitCode) throw new Error(`OpenSpec capability unavailable: ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}
export function storeConnectionArguments(input: unknown): string[] {
  const op = validateOperation(input);
  switch (op.kind) {
    case "register": return ["store", "register", op.path, ...(op.id ? ["--id", op.id] : []), ...(op.createMetadata ? ["--yes"] : []), "--json"];
    case "setup": return ["store", "setup", op.id, "--path", op.path, op.initGit ? "--init-git" : "--no-init-git", ...(op.remote ? ["--remote", op.remote] : []), "--json"];
    case "unregister": return ["store", "unregister", op.id, "--json"];
    case "default-store": return op.id === null ? ["config", "unset", "defaultStore"] : ["config", "set", "defaultStore", op.id, "--string"];
  }
}
function validateOperation(input: unknown): StoreConnectionOperation {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) throw new Error("Invalid connection operation");
  const op = input as any;
  const keys: Record<string, string[]> = { register: ["kind", "path", "id", "createMetadata"], setup: ["kind", "id", "path", "remote", "initGit"], unregister: ["kind", "id"], "default-store": ["kind", "id"] };
  if (!Object.hasOwn(keys, op.kind) || Object.keys(op).some(key => !keys[op.kind].includes(key))) throw new Error("Unknown connection operation field");
  if (!(op.kind === "default-store" && op.id === null) && !(op.kind === "register" && op.id === undefined)) storeId(op.id);
  if (["register", "setup"].includes(op.kind)) {
    if (typeof op.path !== "string" || !isAbsolute(op.path) || /[\x00-\x1f]/.test(op.path)) throw new Error("Connection path must be absolute");
    if (typeof op[op.kind === "register" ? "createMetadata" : "initGit"] !== "boolean") throw new Error("Explicit metadata/Git consent is required");
    if (op.remote !== undefined && (typeof op.remote !== "string" || !op.remote.trim() || /[\x00-\x1f]/.test(op.remote))) throw new Error("Invalid remote");
  }
  return { ...op, ...(op.path ? { path: resolve(op.path) } : {}) };
}
function file(path: string) {
  try { const stat = lstatSync(path); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) throw new Error(`Unsafe connection file: ${path}`); return readFileSync(path).toString("base64"); }
  catch (error: any) { if (error.code === "ENOENT") return null; throw error; }
}
function gitObservation(path: string) {
  let gitEntry;
  try { gitEntry = lstatSync(join(path, ".git")); }
  catch (error: any) { if (error.code === "ENOENT") return null; throw new Error(`Cannot safely inspect Store Git entry: ${String(error)}`); }
  if (gitEntry.isSymbolicLink() || !gitEntry.isFile() && !gitEntry.isDirectory()) throw new Error("Unsupported Store Git entry; use a real Git directory or Git file");
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };
  for (const name of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete (env as NodeJS.ProcessEnv)[name];
  const query = (args: string[], allowMissing = false) => {
    const command = resolveCommand({ executable: "git", args: ["-C", path, ...args], cwd: path, env });
    const result = spawnSync(command.executable, command.args, { cwd: path, env: command.env, encoding: "utf8", windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 });
    if (allowMissing && result.status === 1) return null;
    if (result.error || result.status !== 0) throw new Error(`Cannot safely observe Store Git state; inspect Git checkout/admin paths: ${result.stderr || result.error}`);
    return result.stdout.trim();
  };
  const root = query(["rev-parse", "--show-toplevel"]);
  if (!root || !samePath(root, path)) throw new Error("Store Git checkout root differs from selected path; inspect registration");
  const admin = query(["rev-parse", "--absolute-git-dir"])!, common = query(["rev-parse", "--path-format=absolute", "--git-common-dir"])!;
  const identity = (directory: string) => { const stat = lstatSync(directory); if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsupported Store Git admin path; use a real directory"); return { real: realpathSync(directory), ino: stat.ino, dev: stat.dev }; };
  const commit = query(["rev-parse", "--verify", "--quiet", "HEAD"], true), branch = query(["symbolic-ref", "--quiet", "HEAD"], true);
  if (commit !== null && !/^[a-f0-9]{40,64}$/.test(commit)) throw new Error("Unsupported Store Git HEAD; inspect checkout");
  if (commit === null && branch === null) throw new Error("Cannot safely observe unborn Store Git HEAD");
  return { commit, branch, admin: identity(admin), common: identity(common), head: file(join(admin, "HEAD")), config: file(join(common, "config")), worktreeConfig: file(join(admin, "config.worktree")), gitFile: gitEntry.isFile() ? file(join(path, ".git")) : null };
}
function pathObservation(path: string): unknown {
  try {
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Connection destination must be a real directory: ${path}`);
    const metadata = join(path, ".openspec-store", "store.yaml");
    return { real: realpathSync(path), ino: stat.ino, dev: stat.dev, entries: readdirSync(path).sort(), metadata: file(metadata), git: gitObservation(path) };
  } catch (error: any) {
    if (error.code !== "ENOENT") throw error;
    let parent = dirname(path);
    while (!existsSync(parent) && dirname(parent) !== parent) parent = dirname(parent);
    const stat = lstatSync(parent);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Setup destination ancestor must be a real directory");
    return { absent: path, parent: { path: parent, real: realpathSync(parent), ino: stat.ino, dev: stat.dev } };
  }
}
export type StoreConnections = { version: string; stores: Array<{ id: string; root: string; metadata_path?: string }>; doctor: unknown; config: Record<string, unknown>; configPath: string; registryPath: string; status: unknown[]; localReferences: Array<{ id: string; path: string }>; referenceObservations: Array<{ path: string; digest?: string; error?: string }> };
function localReferences(stores: StoreConnections["stores"]) {
  const references: StoreConnections["localReferences"] = [], observations: StoreConnections["referenceObservations"] = [];
  for (const store of stores) {
    const projects = [store.root];
    const components = join(store.root, "components");
    try { if (existsSync(components)) for (const item of readdirSync(components, { withFileTypes: true })) { if (item.isDirectory() && !item.isSymbolicLink()) projects.push(join(components, item.name)); else observations.push({ path: join(components, item.name), error: "Not inspected: component is not a real directory" }); } }
    catch (error) { observations.push({ path: components, error: String(error) }); }
    for (const project of projects) for (const name of ["config.yaml", "config.yml"]) {
      const path = join(project, "openspec", name);
      try {
        const bytes = file(path); observations.push({ path, digest: digest(bytes) });
        if (!bytes) continue;
        const value = parse(Buffer.from(bytes, "base64").toString("utf8"), { uniqueKeys: true });
        for (const reference of value?.references ?? []) { const id = typeof reference === "string" ? reference : reference?.id; if (typeof id === "string") references.push({ id, path }); }
        if (typeof value?.store === "string") references.push({ id: value.store, path });
      } catch (error) { observations.push({ path, error: String(error) }); }
    }
  }
  return { localReferences: references, referenceObservations: observations };
}
function capabilities(cwd: string, op?: StoreConnectionOperation) {
  const version = plain(["--version"], cwd);
  if (op && !verifiedOpenSpecVersion(version)) throw new Error("Store mutations require verified OpenSpec 2.1.1, 2.3.0 or 2.4.0; inspect installed version/help");
  const commands = [["store", "list"], ["store", "doctor"], ["config", "list"], ["config", "path"], ...(op ? op.kind === "default-store" ? [["config", op.id === null ? "unset" : "set"]] : [["store", op.kind]] : [])];
  const help = commands.map(command => plain([...command, "--help"], cwd));
  commands.forEach((command, index) => {
    const required = storeCommandContracts.find(contract => contract.command.join(" ") === command.join(" "))?.flags ?? [];
    if (!supportsOpenSpecFlags(help[index], required)) throw new Error(`OpenSpec ${command.join(" ")} capability unavailable; inspect installed help`);
  });
  const resolved = resolveCommand({ executable: "openspec", args: [], cwd });
  if (!isAbsolute(resolved.executable)) {
    const entry = (process.env.PATH ?? "").split(delimiter).map(directory => resolve(directory, resolved.executable)).find(path => existsSync(path) && statSync(path).isFile());
    if (entry) resolved.executable = entry;
  }
  const executable = { executable: resolved.executable, args: resolved.args, searchPath: process.env.PATH ?? process.env.Path,
    contents: [resolved.executable, ...resolved.args].filter(path => isAbsolute(path) && existsSync(path)).map(path => ({ path, size: statSync(path).size, modified: statSync(path).mtimeMs, ...(statSync(path).size <= 4 * 1024 * 1024 ? { digest: digest(readFileSync(path)) } : {}) })) };
  return { version, help, executable, cwd: resolve(cwd) };
}
export function readStoreConnections(cwd = process.cwd()): StoreConnections {
  const { version } = capabilities(cwd);
  const list = json(["store", "list", "--json"], cwd);
  if (!Array.isArray(list.stores) || list.stores.some((store: any) => typeof store.id !== "string" || typeof store.root !== "string" || !isAbsolute(store.root))) throw new Error("Invalid OpenSpec Store list");
  const doctorResult = invoke(["store", "doctor", "--json"], cwd);
  let doctor: any; try { doctor = JSON.parse(doctorResult.stdout); } catch { throw new Error(`OpenSpec doctor response unavailable: ${doctorResult.stderr}`); }
  const config = json(["config", "list", "--json"], cwd);
  const configPath = plain(["config", "path"], cwd);
  if (!isAbsolute(configPath)) throw new Error("OpenSpec config path must be absolute");
  const dataHome = process.env.XDG_DATA_HOME || (process.platform === "win32" ? process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local") : join(homedir(), ".local", "share"));
  const registryPath = join(dataHome, "openspec", "stores", "registry.yaml");
  return { version, stores: list.stores, doctor, config, configPath, registryPath, status: [...(list.status ?? []), ...(doctor?.status ?? [])], ...localReferences(list.stores) };
}
function observe(cwd: string, op: StoreConnectionOperation) {
  const installed = capabilities(cwd, op), state = readStoreConnections(cwd);
  const paths = [...new Set([...state.stores.map(store => store.root), ...("path" in op ? [op.path] : [])])];
  return { installed, state, registry: file(state.registryPath), config: file(state.configPath), paths: paths.map(path => ({ path, observation: pathObservation(path) })) };
}
function eligible(op: StoreConnectionOperation, state: StoreConnections) {
  const found = state.stores.find(store => store.id === op.id);
  if (op.kind === "setup" && (found || existsSync(op.path))) throw new Error("Setup requires a new ID and absent destination");
  if (op.kind === "register") {
    if (!existsSync(op.path)) throw new Error("Register requires an existing checkout");
    if (found && !samePath(found.root, op.path)) throw new Error("Existing Store ID cannot be repointed; unregister explicitly first");
    const metadata = file(join(op.path, ".openspec-store", "store.yaml"));
    if (metadata) {
      const identity = parse(Buffer.from(metadata, "base64").toString("utf8"));
      if (!identity?.id || op.id && identity.id !== op.id) throw new Error("Store metadata/selected ID mismatch");
      const registration = state.stores.find(store => store.id === identity.id);
      if (registration && !samePath(registration.root, op.path)) throw new Error("Metadata ID is registered at another path; unregister explicitly first");
    }
    if (state.stores.some(store => samePath(store.root, op.path) && op.id && store.id !== op.id)) throw new Error("Checkout is registered under a different ID");
  }
  if ((op.kind === "unregister" || op.kind === "default-store" && op.id !== null) && !found) throw new Error("Selected Store registration is absent");
}
function successfulOutcome(op: StoreConnectionOperation, payload: unknown, before: StoreConnections, after: StoreConnections | undefined): string | undefined {
  if (!after) return "Post-operation state could not be verified";
  if (op.kind === "default-store") return op.id === null ? Object.hasOwn(after.config, "defaultStore") ? "Default Store was not cleared" : undefined : after.config.defaultStore === op.id ? undefined : "Default Store does not match requested ID";
  const object = (value: unknown): value is Record<string, any> => !!value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
  if (!object(payload) || !object(payload.store) || !object(payload.registry) || !Array.isArray(payload.status) || payload.status.some(status => !object(status) || typeof status.severity !== "string" || typeof status.code !== "string" || typeof status.message !== "string" || status.severity === "error")) return "Unsupported or error-bearing OpenSpec mutation response";
  const { store, registry } = payload;
  if (typeof store.id !== "string" || typeof store.root !== "string" || !isAbsolute(store.root) || typeof registry.path !== "string" || !samePath(registry.path, before.registryPath) || op.id !== undefined && store.id !== op.id) return "Mutation identity/registry does not match requested operation";
  if (op.kind === "unregister") {
    const prior = before.stores.find(item => item.id === op.id);
    if (!prior || !samePath(store.root, prior.root) || registry.removed !== true || !object(payload.files) || payload.files.deleted !== false || payload.files.deleted_path !== null || typeof payload.files.left_on_disk !== "string" || !samePath(payload.files.left_on_disk, prior.root)) return "Unregister response does not establish registration-only removal with files retained";
    if (after.stores.some(item => item.id === op.id)) return "Store remains registered after unregister";
    if (!existsSync(prior.root)) return "Unregister target files were not retained";
    return undefined;
  }
  if (!samePath(store.root, op.path) || typeof store.metadata_path !== "string" || !samePath(store.metadata_path, join(op.path, ".openspec-store", "store.yaml")) || typeof registry.registered !== "boolean" || typeof registry.already_registered !== "boolean" || !(registry.registered || registry.already_registered) || !object(payload.git) || ["is_repository", "initialized", "committed"].some(key => typeof payload.git[key] !== "boolean") || !Array.isArray(payload.created_files) || payload.created_files.some(path => typeof path !== "string")) return "Unsupported register/setup mutation response";
  if (!after.stores.some(item => item.id === store.id && samePath(item.root, op.path))) return "Requested Store registration is absent or points elsewhere after mutation";
  try { const bytes = file(join(op.path, ".openspec-store", "store.yaml")); const metadata = bytes ? parse(Buffer.from(bytes, "base64").toString("utf8")) : undefined; if (metadata?.id !== store.id) return "Store metadata does not match resulting registration"; if (op.kind === "setup" && op.remote !== undefined && metadata.remote !== op.remote) return "Setup metadata remote differs from requested remote"; }
  catch { return "Resulting Store metadata could not be verified"; }
  if (op.kind === "setup" && (op.initGit ? !payload.git.is_repository || !payload.git.initialized || !payload.git.committed : payload.git.is_repository || payload.git.initialized || payload.git.committed)) return "Setup Git outcome differs from explicit Git choice";
  if (op.kind === "register" && (payload.git.initialized || payload.git.committed)) return "Register unexpectedly reports Git initialization/commit";
  try { const git = gitObservation(op.path); if (!!git !== payload.git.is_repository) return "Reported Git state does not match observed checkout"; if (op.kind === "setup" && op.initGit && !git?.commit) return "Setup Git commit could not be verified"; }
  catch { return "Resulting Git state could not be verified"; }
  return undefined;
}
export function editStoreConnections(input: unknown, confirm?: string, cwd = process.cwd()) {
  assertSupportedOpenSpecDeclarations(cwd);
  const operation = validateOperation(input), before = observe(cwd, operation);
  eligible(operation, before.state);
  const token = digest({ operation, before });
  const effects = ["Machine registry/configuration operation through public OpenSpec CLI", "No atomic rollback; external OpenSpec processes do not share the runner lock", ...(operation.kind === "setup" ? [operation.initGit ? "Creates destination and metadata; initializes Git and makes an initial commit" : "Creates destination and metadata without Git initialization", "Remote records metadata only; no fetch/pull"] : operation.kind === "register" ? [operation.createMetadata ? "Consent to create Store identity metadata if missing" : "No metadata creation consent; upstream may reject missing metadata"] : operation.kind === "unregister" ? ["Unregister keeps all checkout files on disk", `Dependent default selection: ${String(before.state.config.defaultStore ?? "unset")}; inspect local reference declarations separately; no repairs are performed`] : ["Other global preferences are inspect only; upstream set/unset preserves unrelated fields"])];
  if (operation.kind === "unregister") effects.push(...before.state.localReferences.filter(reference => reference.id === operation.id).map(reference => `Dependent local reference: ${reference.path} → ${reference.id}`), ...before.state.referenceObservations.filter(item => item.error).map(item => `Reference inspection incomplete: ${item.path}: ${item.error}`), "Reference inspection covers registered local Stores and their components; unregistered/external projects are unknown");
  const preview = { operation, token, command: ["openspec", ...storeConnectionArguments(operation)], effects, before: before.state, beforeObservations: before.paths, applied: false };
  if (confirm === undefined) return preview;
  return locked(join(dirname(before.state.registryPath), "runner-connections"), () => {
    const fresh = observe(cwd, operation);
    if (confirm !== token || digest({ operation, before: fresh }) !== token) throw new Error("Connection preview is stale; read and preview again");
    eligible(operation, fresh.state);
    const result = invoke(storeConnectionArguments(operation), cwd);
    let payload: unknown, malformed = false;
    if (operation.kind !== "default-store") { try { payload = JSON.parse(result.stdout); if (!payload || typeof payload !== "object") malformed = true; } catch { payload = { malformedOutput: result.stdout }; malformed = true; } }
    let after: ReturnType<typeof observe> | undefined, observationError: string | undefined;
    try { after = observe(cwd, operation); } catch (error) { observationError = String(error); }
    // Independently reread targets even when malformed registry/config blocks the public listing.
    const targetEvidence = before.paths.map(({ path }) => { try { return { path, observation: pathObservation(path) }; } catch (error) { return { path, error: String(error) }; } });
    const fileEvidence = [before.state.registryPath, before.state.configPath].map(path => { try { return { path, bytes: file(path) }; } catch (error) { return { path, error: String(error) }; } });
    const outcomeError = successfulOutcome(operation, payload, before.state, after?.state);
    const uncertain = result.exitCode !== 0 || !!observationError || malformed || !!outcomeError;
    return { ...preview, applied: !uncertain, attempted: true, exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr, payload, after: after?.state, afterObservations: targetEvidence, fileEvidence, observationsChanged: after ? digest(after) !== digest(before) : undefined, observationError, outcomeError, partialEffects: uncertain, nextSteps: uncertain ? [outcomeError ?? "Upstream mutation failed or returned invalid output", "Inspect registry, target metadata and Git state; partial effects may remain. No rollback or retry was performed."] : [] };
  });
}

/** Read-only supported registry evidence for canonical metadata edits; no registry writes. */
export function observeStoreRegistration(root: string, id: string) {
  const dataHome = process.env.XDG_DATA_HOME || (process.platform === "win32" ? process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local") : join(homedir(), ".local", "share"));
  const path = join(dataHome, "openspec", "stores", "registry.yaml"), bytes = file(path);
  if (bytes !== null) {
    const value = parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(bytes, "base64")), { uniqueKeys: true });
    if (!value || value.version !== 1 || !value.stores || typeof value.stores !== "object" || Array.isArray(value.stores)) throw new Error("Unsupported Store registry; inspect registration before editing metadata");
    for (const [registeredId, entry] of Object.entries(value.stores) as Array<[string, any]>) {
      const registeredRoot = entry?.backend?.local_path;
      if (typeof registeredRoot !== "string") throw new Error("Unsupported Store registration path");
      if (registeredId === id && !samePath(registeredRoot, root) || samePath(registeredRoot, root) && registeredId !== id) throw new Error("Store metadata ID/registration mismatch");
    }
  }
  return { path, bytes };
}

export const observeStoreGit = gitObservation;
