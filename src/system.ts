import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  lstatSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  openSync,
  closeSync,
  fsyncSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { hostname } from "node:os";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { replaceJson } from "./platform-files.js";
import { resolveCommand, renderArgument, renderCommand } from "./platform-command.js";
import { canonicalPath, gitHooksPath } from "./platform-paths.js";

export function runRaw(cmd: string, args: string[], cwd: string, timeout?: number): string {
  try {
    const invocation = resolveCommand({ executable: cmd, args, cwd });
    return execFileSync(invocation.executable, invocation.args, {
      cwd,
      env: invocation.env,
      windowsHide: true,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024,
      timeout,
    });
  } catch (e: any) {
    throw Object.defineProperties(new Error(
      `${cmd} ${args[0] ?? ""}: ${[e.stderr?.toString().trim(), e.stdout?.toString().trim()].filter(Boolean).join("\n") || e.message}`,
    ), { status: { value: e.status }, stdout: { value: e.stdout } });
  }
}
export function runCheck(argv: string[], cwd: string) {
  try { return { stdout: runRaw(argv[0], argv.slice(1), cwd), exitCode: 0 }; }
  catch (failure: any) {
    return { stdout: String(failure.stdout ?? ""), exitCode: Number.isInteger(failure.status) ? Number(failure.status) : null, failure };
  }
}
export function run(cmd: string, args: string[], cwd: string, timeout?: number): string {
  return runRaw(cmd, args, cwd, timeout).trim();
}
export const git = (cwd: string, ...args: string[]) =>
  run("git", ["-c", `core.hooksPath=${gitHooksPath()}`, ...args], cwd);
export const gitRaw = (cwd: string, ...args: string[]) =>
  runRaw("git", ["-c", `core.hooksPath=${gitHooksPath()}`, ...args], cwd);
export function attempt<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}
export function json<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8"));
}
export function atomic(path: string, value: unknown): void {
  replaceJson(path, value);
}
export function repository(cwd = process.cwd()) {
  // A relative common directory would be relative to cwd, which can be a
  // subdirectory of a linked worktree. Ask Git for both absolute paths at once.
  const paths = git(cwd, "rev-parse", "--show-toplevel", "--path-format=absolute", "--git-common-dir").split(/\r?\n/);
  // Fall back to separate reads for paths containing newlines or older Git.
  const root = canonicalPath(paths.length === 2 ? paths[0] : git(cwd, "rev-parse", "--show-toplevel"));
  const common = canonicalPath(paths.length === 2 ? paths[1] : resolve(root, git(root, "rev-parse", "--git-common-dir")));
  return { root, common, stateDir: resolve(common, "openspec-runner") };
}
export function assertRepositoryIdentity(options: { root: string; repository: string }) {
  const identity = attempt(() => git(options.root, "config", "--get", "openspec-runner.repository")) ??
    attempt(() => git(options.root, "remote", "get-url", "origin"));
  if (!identity || identity !== options.repository) throw new Error(`Repository identity mismatch: expected ${options.repository}; set openspec-runner.repository or use its exact origin identity`);
}
/** Try to create an explicit local lock without waiting on another owner. */
export function tryAcquireLock(dir: string): (() => void) | undefined {
  mkdirSync(dir, { recursive: true });
  const file = resolve(dir, "lock.json"),
    token = JSON.stringify({
      pid: process.pid,
      host: hostname(),
      token: randomUUID(),
    });
  try { writeFileSync(file, token, { flag: "wx", mode: 0o600 }); }
  catch (error: any) {
    if (error?.code === "EEXIST") return undefined;
    throw new Error(
      `Cannot create runner lock at ${file}: ${error?.code ?? error?.message}`,
      { cause: error },
    );
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (attempt(() => readFileSync(file, "utf8")) === token) unlinkSync(file);
  };
}

/** Create a local lock, waiting briefly only for a live owner in another process. */
export function acquireLock(dir: string): () => void {
  const file = resolve(dir, "lock.json"), deadline = Date.now() + 3000;
  while (true) {
    const release = tryAcquireLock(dir);
    if (release) return release;
    try {
      // A supervisor and its reporting child may reach the short
      // critical section together. Wait only for a live, other local owner;
      // never delete/adopt a stale lock or wait for our own nested acquisition.
      if (Date.now() < deadline) {
        const owner = attempt(() => JSON.parse(readFileSync(file, "utf8")));
        if (owner?.host === hostname() && Number.isSafeInteger(owner.pid) && owner.pid > 0 && owner.pid !== process.pid &&
            attempt(() => { process.kill(owner.pid, 0); return true; })) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
          continue;
        }
        // The owner can release the lock between EEXIST and our owner
        // check. Retry exclusive creation only if the entry is now gone.
        if (attempt(() => !lstatSync(file, { throwIfNoEntry: false }))) continue;
      }
    } catch { /* The owner disappeared or the lock cannot be observed; fail below. */ }
    // Stale-lock removal is explicit: unlinking automatically races another contender.
    throw new Error(`Repository is locked: ${file}. If its owner is gone, remove the lock explicitly.`);
  }
}
export function locked<T>(dir: string, fn: () => T): T {
  const release = acquireLock(dir);
  try { return fn(); }
  finally { release(); }
}
export const quote = (s: string) => renderArgument(s, process.platform === "win32" ? "powershell" : "posix");
export const shellCommand = (args: string[]) => renderCommand(args, process.platform === "win32" ? "powershell" : "posix");
export function workerRunnerCommand(args: string[], agent: string): string {
  const command = process.platform === "win32" && agent === "codex"
    ? [process.execPath, fileURLToPath(new URL("../bin/openspec-runner.js", import.meta.url))]
    : ["openspec-runner"];
  return shellCommand([...command, ...args]);
}
export const clean = (cwd: string) => git(cwd, "--no-optional-locks", "status", "--porcelain") === "";

/** Read related commit metadata in one fresh Git invocation. */
export function commitMetadata(root: string, revision: string): { parents: string[]; message: string } {
  const output = gitRaw(root, "show", "-s", "--format=%P%x00%B", revision);
  const separator = output.indexOf("\0");
  if (separator < 0) throw new Error("Git returned incomplete commit metadata");
  return { parents: output.slice(0, separator).trim().split(" "), message: output.slice(separator + 1).trim() };
}
