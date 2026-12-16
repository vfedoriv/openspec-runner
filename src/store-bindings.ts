import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { parse } from "yaml";
import type { OpenSpecExecutor } from "./openspec-context.js";
import { readOpenSpecJson } from "./openspec-instructions.js";
import { storeId, unredirectedStorePath } from "./planning-source.js";
import { file, gitObservation, invoke } from "./store-observation.js";
import { attempt, git } from "./system.js";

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
  const location = directory(project);
  const configs = ["config.yaml", "config.yml"].map(name => file(unredirectedStorePath(project, "openspec", name))).filter(value => value !== null);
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
  const mode = scalar || pointer.checkout === undefined ? "shared" : pointer.checkout;
  if (mode !== "shared" && mode !== "dedicated") throw new Error("Unsupported Store checkout mode");
  const binding = unredirectedStorePath(project, "openspec", ".local", "store-checkout.yaml");
  return { location, config, configDigest: digest(configs), id, mode, binding, bytes: file(binding) };
}

function checkout(path: string, id: string) {
  const location = directory(path);
  const bytes = file(unredirectedStorePath(path, ".openspec-store", "store.yaml"));
  const metadata = bytes && yaml(bytes);
  if (metadata?.version !== 1 || metadata.id !== id) throw new Error("Store metadata ID/version mismatch");
  const state = gitObservation(path);
  if (!state?.commit) throw new Error("Store checkout requires a Git commit");
  const repository = attempt(() => git(path, "config", "--get", "openspec-runner.repository"));
  return { location, repository, common: state.common, admin: state.admin, branch: state.branch,
    head: state.commit, identity: digest({ location, state, bytes, repository }) };
}

function verifyTarget(target: ReturnType<typeof checkout>, registered: ReturnType<typeof checkout>) {
  if (target.location.path === registered.location.path || target.admin.real === registered.admin.real)
    throw new Error("Cannot bind the registered checkout");
  if (registered.repository && target.repository && registered.repository !== target.repository)
    throw new Error("Store repository identity mismatch");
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
    if (!error.message.startsWith("OpenSpec structured error:") && !error.code?.startsWith("store_")) throw error;
    return { ...base, code: error.code, fix: error.message };
  }
}

function registration(project: string, id: string, execute: OpenSpecExecutor) {
  const list = readOpenSpecJson(project, ["store", "list", "--json"], execute);
  const matches = Array.isArray(list.stores) && list.stores.filter((entry: any) => entry?.id === id);
  if (!matches || matches.length !== 1) throw new Error("Expected one Store registration");
  return checkout(matches[0].root, id);
}
