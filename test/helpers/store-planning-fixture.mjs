import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { git } from "./feature-fixture.mjs";

export { git };

let seed;

export function storePlanningFixture(t, { prefix = "runner-store-planning-" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storeRoot = join(dir, "store"), code = join(dir, "code");
  const write = (path, content) => {
    mkdirSync(dirname(join(storeRoot, path)), { recursive: true });
    writeFileSync(join(storeRoot, path), content);
  };
  if (seed) {
    cpSync(seed.storeRoot, storeRoot, { recursive: true });
    cpSync(seed.code, code, { recursive: true });
  } else {
    for (const root of [storeRoot, code]) {
      mkdirSync(root);
      git(root, "init", "-b", "main");
      git(root, "config", "user.name", "Plan Test");
      git(root, "config", "user.email", "plan@example.test");
      git(root, "config", "core.autocrlf", "false");
    }
    git(storeRoot, "config", "openspec-runner.repository", "contracts");
    git(code, "commit", "--allow-empty", "-m", "Code base");
    const config = component => JSON.stringify({
      version: 2, defaultAgent: "codex", agents: { codex: { defaultModel: component, planningRules: "guidance.md" } },
    });
    for (const component of ["api", "web"]) {
      const project = `components/${component}`;
      write(`${project}/openspec/runner.yaml`, config(component));
      write(`${project}/openspec/config.yaml`, "schema: spec-driven\n");
      write(`${project}/openspec/changes/demo/tasks.md`, "- [ ] 1.1 Deliver change\n");
      write(`${project}/openspec/changes/demo/execution.yaml`, 'version: 2\ntasks:\n  "1.1": {}\n');
      write(`${project}/openspec/specs/contract/spec.md`, `Approved ${component} specification\n`);
      write(`${project}/guidance.md`, "\ufeffRules\r\n");
    }
    write("runner/features/feature/event.json", "{}");
    git(storeRoot, "add", "."); git(storeRoot, "commit", "-m", "Store plans");
    const seedDir = mkdtempSync(join(tmpdir(), "runner-store-seed-"));
    seed = { storeRoot: join(seedDir, "store"), code: join(seedDir, "code") };
    cpSync(storeRoot, seed.storeRoot, { recursive: true });
    cpSync(code, seed.code, { recursive: true });
    process.once("exit", () => rmSync(seedDir, { recursive: true, force: true }));
  }
  const revision = git(storeRoot, "rev-parse", "HEAD");
  const input = (component = "api") => {
    const execute = ({ cwd, args }) => {
      if (!readFileSync(join(cwd, "openspec/runner.yaml"), "utf8").includes("defaultAgent"))
        throw new Error(`Missing committed runner configuration in OpenSpec project: ${cwd}`);
      if (args[0] === "status") return JSON.stringify({
        root: { source: "nearest", path: cwd }, planningHome: { root: cwd },
        changeRoot: "openspec/changes/demo", artifactPaths: {},
      });
      if (args[0] === "doctor") return '{"references":[]}';
      if (args[0] === "instructions") return '{"state":"ready"}';
      if (args[0] === "validate" && args.includes("--strict")) return '{"items":[]}';
      throw new Error(`Unexpected OpenSpec command: ${args}`);
    };
    return { storeRoot, repository: "contracts", openspecRoot: `components/${component}/openspec`, change: "demo", revision, execute };
  };
  return { dir, code, storeRoot, write, input };
}
