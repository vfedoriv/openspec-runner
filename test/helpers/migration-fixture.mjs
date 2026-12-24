import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { tmpdir } from "node:os";
import { initializeTestRepository } from "./git-seed.mjs";

const runGit = (cwd, args, env = undefined) => execFileSync("git", args, {
  cwd,
  env: env ? { ...process.env, ...env } : process.env,
  encoding: "utf8",
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});

/** Build isolated Store/source repositories and an external selection plus machine map. */
export function migrationFixture(t, ids, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "managed migration "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const store = join(dir, "store checkout");
  mkdirSync(store, { recursive: true });
  initializeTestRepository(store, { name: "Migration fixture", email: "migration@example.invalid", repository: "store-repo" });
  writeFileSync(join(store, ".store-seed"), "Empty Store seed\n");
  const storeGit = (...args) => runGit(store, args);
  storeGit("add", ".");
  storeGit("commit", "-m", "Seed empty Store");

  const roots = {};
  const components = {};
  const map = { "store-repo": relative(dir, store) };
  for (const id of ids) {
    const root = join(dir, `source ${id}`);
    const repository = `source-${id}`;
    const branch = `delivery-${id}`;
    mkdirSync(root, { recursive: true });
    initializeTestRepository(root, { branch, name: `Owner ${id}`, email: `${id}@example.invalid`, repository });
    mkdirSync(join(root, "openspec", "specs"), { recursive: true });
    writeFileSync(join(root, "openspec", "specs", `${id}.md`), `# ${id}\n\nFixture specification.\n`);
    const sourceGit = (...args) => runGit(root, args);
    sourceGit("add", ".");
    sourceGit("commit", "-m", `Seed ${id} source`);
    roots[id] = root;
    map[repository] = relative(dir, root);
    components[id] = { repository, branch };
  }

  const missingUnselected = join(dir, "offline unselected checkout");
  map["unselected-offline"] = relative(dir, missingUnselected);

  const selection = {
    version: 1,
    id: options.id ?? "initial-import",
    store: { id: options.storeId ?? "team", repository: "store-repo", branch: "main" },
    components,
  };
  const mapPath = join(dir, "repositories.json");
  const file = join(dir, "migration.json");
  writeFileSync(mapPath, JSON.stringify(map, null, 2) + "\n");
  writeFileSync(file, JSON.stringify(selection, null, 2) + "\n");

  const git = (root, ...args) => runGit(root, args).trim();
  const commit = (root, changes) => {
    for (const [path, value] of Object.entries(changes)) {
      const target = join(root, ...path.split("/"));
      if (value === null) {
        try { unlinkSync(target); } catch (error) { if (error.code !== "ENOENT") throw error; }
      } else {
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, value);
      }
    }
    runGit(root, ["add", "-A"]);
    runGit(root, ["commit", "-m", "Fixture update"]);
    return git(root, "rev-parse", "HEAD");
  };

  return {
    input: { store, map: mapPath, file },
    store,
    roots,
    selection,
    lookup: { store, map: mapPath, id: selection.id },
    git,
    commit,
    metadata: { name: "Migration publisher", email: "publisher@example.invalid", date: "2026-01-02T03:04:05Z" },
    mapPath,
    file,
    dir,
  };
}
