import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { initializeTestRepository } from "./git-seed.mjs";
import { migrationOwner, withdrawalDigest } from "../../dist/migration-ownership.js";
import { migrationDigest } from "../../dist/migration-evidence.js";
import { prepareImport } from "../../dist/migration-plan.js";

import { importSelection, publishCandidate } from "../../dist/migration-publish.js";
import { prepareCleanup, finalizeComponent } from "../../dist/migration-cleanup.js";
import { checkDeliveryReady, observeDelivery } from "../../dist/migration-delivery.js";
import { verifyTree } from "../../dist/migration-verify.js";

const runGit = (cwd, args, env = undefined, input = undefined) => execFileSync("git", args, {
  cwd,
  env: env ? { ...process.env, ...env } : process.env,
  encoding: "utf8",
  input,
  stdio: input === undefined ? ["ignore", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
  windowsHide: true,
});

/** Build isolated Store/source repositories and an external selection plus machine map. */
export function migrationFixture(t, ids, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "managed migration "));
  t.after(() => {
    const unlock = path => {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) return;
      chmodSync(path, stat.isDirectory() ? 0o755 : 0o644);
      if (stat.isDirectory()) for (const name of readdirSync(path)) unlock(join(path, name));
    };
    unlock(dir);
    rmSync(dir, { recursive: true, force: true });
  });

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
  const cli = (...args) => {
    const executable = fileURLToPath(new URL("../../bin/openspec-runner.js", import.meta.url));
    const result = spawnSync(process.execPath, [executable, ...args], {
      cwd: store,
      encoding: "utf8",
      windowsHide: true,
      timeout: 60_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    let json;
    try { json = JSON.parse((result.stdout.trim() || result.stderr.trim())); } catch { /* Invalid CLI output remains inspectable as stderr. */ }
    return { exit: result.status ?? 1, json, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  };
  const snapshot = (root) => {
    const files = {};
    const visit = (directory, prefix = "") => {
      for (const name of readdirSync(directory).sort()) {
        const path = prefix ? `${prefix}/${name}` : name;
        const target = join(directory, name);
        const stat = lstatSync(target);
        if (stat.isSymbolicLink()) {
          files[path] = { kind: "link", mode: stat.mode & 0o7777, target: readlinkSync(target) };
        } else if (stat.isDirectory()) {
          files[path] = { kind: "directory", mode: stat.mode & 0o7777 };
          visit(target, path);
        } else if (stat.isFile()) {
          files[path] = { kind: "file", mode: stat.mode & 0o7777, bytes: readFileSync(target) };
        } else {
          files[path] = { kind: "special", mode: stat.mode & 0o7777 };
        }
      }
    };
    visit(root);
    return files;
  };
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

  const seedImport = () => {
    const preview = prepareImport({ store, map: mapPath, file });
    const candidate = preview.candidate;
    if (!candidate || preview.findings?.some(item => item.severity === "blocker"))
      throw new Error("Cannot seed a blocked or incomplete import candidate");
    const index = join(dir, `candidate-index-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const gitEnv = { GIT_INDEX_FILE: index };
    runGit(store, ["read-tree", candidate.parent], gitEnv);
    for (const edit of candidate.edits) {
      if (!edit.after) {
        runGit(store, ["update-index", "--force-remove", "--", edit.path], gitEnv);
        continue;
      }
      const object = runGit(store, ["hash-object", "-w", "--stdin"], undefined, edit.after.bytes).trim();
      runGit(store, ["update-index", "-z", "--index-info"], gitEnv, Buffer.from(`${edit.after.mode} ${object}\t${edit.path}\0`, "utf8"));
    }
    const tree = runGit(store, ["write-tree"], gitEnv).trim();
    const commitId = runGit(store, ["commit-tree", tree, "-p", candidate.parent, "-m", "Synthetic migration review"], undefined).trim();
    runGit(store, ["update-ref", candidate.expectedAbsentRef, commitId]);
    return candidate.expectedAbsentRef;
  };

  const deliver = (root, ref, mode = "merge") => {
    if (mode === "merge") runGit(root, ["merge", "--no-ff", "--no-edit", ref]);
    else if (mode === "squash") {
      runGit(root, ["merge", "--squash", ref]);
      runGit(root, ["commit", "-m", "Deliver synthetic migration review"]);
    } else throw new Error(`Unsupported fixture delivery mode: ${mode}`);
    return git(root, "rev-parse", "HEAD");
  };

  const rewriteRef = (ref, changes, onto = undefined) => {
    const original = git(store, "rev-parse", "--verify", `${ref}^{commit}`);
    const index = join(dir, `rewrite-index-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const gitEnv = { GIT_INDEX_FILE: index };
    runGit(store, ["read-tree", original], gitEnv);
    for (const [path, value] of Object.entries(changes)) {
      if (value === null) {
        runGit(store, ["update-index", "--force-remove", "--", path], gitEnv);
        continue;
      }
      const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
      const object = runGit(store, ["hash-object", "-w", "--stdin"], undefined, bytes).trim();
      runGit(store, ["update-index", "-z", "--index-info"], gitEnv, Buffer.from(`100644 ${object}\t${path}\0`, "utf8"));
    }
    const tree = runGit(store, ["write-tree"], gitEnv).trim();
    const parent = onto ?? original;
    const rewritten = runGit(store, ["commit-tree", tree, "-p", parent, "-m", "Synthetic review rewrite"]).trim();
    runGit(store, ["update-ref", ref, rewritten, original]);
    return rewritten;
  };

  const rebaseRef = (ref, onto) => {
    const checkout = join(dir, `rebase-checkout-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    runGit(store, ["worktree", "add", checkout, ref]);
    try { runGit(checkout, ["rebase", onto]); }
    finally { runGit(store, ["worktree", "remove", "--force", checkout]); }
    return git(store, "rev-parse", "--verify", `${ref}^{commit}`);
  };

  return {
    input: { store, map: mapPath, file },
    store,
    roots,
    selection,
    lookup: { store, map: mapPath, id: selection.id },
    git,
    commit,
    cli,
    seedImport,
    transition(component, mode = "merge") {
      const input = { store, map: mapPath, id: selection.id, component };
      const preview = prepareCleanup(input);
      const result = finalizeComponent({ ...input, confirm: preview.token });
      if (result.state !== "cleanup_prepared") throw new Error(JSON.stringify(result));
      const root = roots[component], ref = preview.candidate.expectedAbsentRef;
      const checkout = (path, repository, branch) => ({root: path, common: git(path, "rev-parse", "--path-format=absolute", "--git-common-dir"), repository, branch, head: git(path, "rev-parse", "HEAD")});
      checkDeliveryReady(checkout(store, "store-repo", "main"), checkout(root, components[component].repository, components[component].branch), selection.id, component, ref);
      if (mode === "merge") deliver(root, ref);
      else if (mode === "squash") {
        const message = git(root, "show", "-s", "--format=%B", ref);
        runGit(root, ["merge", "--squash", ref]);
        runGit(root, ["commit", "-m", message]);
      } else if (mode === "rebase") {
        commit(root, { "delivery-code.txt": "Independent code advance before replay\n" });
        runGit(root, ["cherry-pick", ref]);
      } else throw new Error(`Unsupported transition mode ${mode}`);
      return result;
    },
    delivery(component) {
      const checkout = (root, repository, branch) => ({root, common: git(root, "rev-parse", "--path-format=absolute", "--git-common-dir"), repository, branch, head: git(root, "rev-parse", "HEAD")});
      return observeDelivery(checkout(store, "store-repo", "main"), checkout(roots[component], components[component].repository, components[component].branch), selection.id, component);
    },
    owner(component) {
      return migrationOwner({ root: store, common: git(store, "rev-parse", "--git-common-dir"), repository: "store-repo", branch: "main", head: git(store, "rev-parse", "HEAD") }, component, components[component].repository);
    },
    withdraw(component) {
      const receipt = JSON.parse(readFileSync(join(store, `runner/migrations/${selection.id}/import.json`), "utf8"));
      const root = roots[component];
      const record = { schemaVersion: 1, migrationId: selection.id, component,
        receiptDigest: migrationDigest("receipt", receipt), repository: components[component].repository,
        restorationCommit: git(root, "rev-parse", "HEAD"), restorationTree: git(root, "rev-parse", "HEAD:openspec"),
        priorStoreTree: git(store, "rev-parse", `HEAD:components/${component}/openspec`), reason: "Reviewed fixture withdrawal", reconciliation: [] };
      const changes = Object.fromEntries(git(store, "ls-tree", "-r", "--name-only", "HEAD", `components/${component}`).split("\n").filter(Boolean).map(path => [path, null]));
      changes[`runner/migrations/${selection.id}/withdrawals/${component}.json`] = JSON.stringify(record) + "\n";
      commit(store, changes);
      rmSync(join(store, "components", component), { recursive: true, force: true });
      return { record, digest: withdrawalDigest(record) };
    },
    onboardByCli(ids = Object.keys(components)) {
      const run = (action, flags = [], positional = true) => {
        const result = cli("store", "migrate", action, ...(positional ? [selection.id] : []),
          "--store", store, "--map", mapPath, "--json", ...flags);
        if (result.exit !== 0) throw new Error(JSON.stringify(result));
        return result.json;
      };
      const plan = run("plan", ["--file", file], false);
      const imported = run("import", ["--file", file, "--confirm", plan.token], false);
      run("verify", ["--candidate"]);
      deliver(store, imported.effects[0].ref);
      run("verify");
      for (const component of ids) {
        const preview = run("finalize", ["--component", component, "--dry-run"]);
        const prepared = run("finalize", ["--component", component, "--confirm", preview.token]);
        const ref = prepared.effects[0].ref;
        run("verify", ["--component", component, "--review-ref", ref]);
        deliver(roots[component], ref);
        run("verify", ["--delivery", "--component", component]);
      }
      run("status");
      return run("verify", ["--delivery"]);
    },
    importAndDeliver() {
      const preview = prepareImport({store, map: mapPath, file});
      const result = importSelection({store, map: mapPath, file, confirm: preview.token});
      if (result.state !== "import_prepared") throw new Error(JSON.stringify(result));
      deliver(store, preview.candidate.expectedAbsentRef);
      return result;
    },
    interrupt(stage) {
      const preview = prepareImport({store, map: mapPath, file});
      let operation;
      publishCandidate({scope: preview.candidate.guardScope, confirm: preview.token,
        preview: () => prepareImport({store, map: mapPath, file}),
        validate: (candidate, commit) => verifyTree(candidate.guardScope, commit, "candidate"),
        stage(observed, journal) { operation = journal.operationId; if (observed === stage) throw new Error("Injected interruption"); },
      });
      if (!operation) throw new Error("Publication never persisted intent");
      return operation;
    },
    deliver,
    rewriteRef,
    rebaseRef,
    observe() {
      return {
        store: snapshot(store),
        components: Object.fromEntries(Object.entries(roots).map(([id, root]) => [id, snapshot(root)])),
        external: snapshot(dir),
      };
    },
    chmod(root, path, mode) {
      chmodSync(join(root, ...path.split("/")), mode);
    },
    metadata: { name: "Migration publisher", email: "publisher@example.invalid", date: "2026-01-02T03:04:05Z" },
    mapPath,
    file,
    dir,
  };
}
