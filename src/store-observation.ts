import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { resolveCommand } from "./platform-command.js";
import { samePath } from "./platform-paths.js";

export function invoke(args: string[], cwd: string) {
  try {
    const command = resolveCommand({ executable: "openspec", args, cwd });
    const result = spawnSync(command.executable, command.args, { cwd, env: command.env, windowsHide: true, encoding: "utf8", timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
    return { stdout: result.stdout ?? "", stderr: `${result.stderr ?? ""}${result.error ? String(result.error) : ""}`, exitCode: result.error ? -1 : result.status ?? -1 };
  } catch (error: any) {
    return { stdout: String(error.stdout ?? ""), stderr: String(error.stderr ?? error.message), exitCode: typeof error.status === "number" ? error.status : -1 };
  }
}
export function file(path: string) {
  try { const stat = lstatSync(path); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) throw new Error(`Unsafe connection file: ${path}`); return readFileSync(path).toString("base64"); }
  catch (error: any) { if (error.code === "ENOENT") return null; throw error; }
}
export function gitObservation(path: string) {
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
