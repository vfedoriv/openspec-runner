import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const seeds = new Map();
process.once("exit", () => {
  for (const seed of seeds.values()) rmSync(seed, { recursive: true, force: true });
});
/** Copy an uncommitted repository template. Every fixture owns its Git files. */
export function initializeTestRepository(root, { branch = "main", name, email, repository } = {}) {
  const key = JSON.stringify([branch, name, email, repository]);
  let seed = seeds.get(key);
  if (!seed) {
    seed = mkdtempSync(join(tmpdir(), "runner-git-seed-"));
    const run = (...args) => execFileSync("git", args, { cwd: seed, stdio: "pipe", windowsHide: true });
    run("init", "-b", branch);
    run("config", "user.name", name);
    run("config", "user.email", email);
    if (repository) run("config", "openspec-runner.repository", repository);
    seeds.set(key, seed);
  }
  mkdirSync(root, { recursive: true });
  cpSync(seed, root, { recursive: true });
}
