import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync, readdirSync } from "node:fs";
import type { Stats } from "node:fs";
import { join, resolve } from "node:path";
import { resolveCommand } from "./platform-command.js";
import { gitHooksPath } from "./platform-paths.js";
import type { CommitMetadata } from "./migration-journal.js";
import type { Blob, Candidate, Checkout, Finding } from "./migration-types.js";

const maxBlobBytes = 16 * 1024 * 1024;
const maxBatchBytes = 256 * 1024 * 1024;
const maxTreeEntries = 50_000;
const attributeNames = ["filter", "text", "eol", "working-tree-encoding", "ident"] as const;

interface TreeEntry {
  path: string;
  mode: string;
  object: string;
  bytes?: Buffer;
}

export interface TreeMeasure {
  entries: number;
  bytes: number;
  maxBlobBytes: number;
}

function git(repo: Checkout, args: string[], input?: Buffer, maxBuffer = maxBatchBytes): Buffer {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  Object.assign(env, {
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_NO_LAZY_FETCH: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    GIT_PAGER: "cat",
  });
  const commandArgs = [
    "--no-optional-locks",
    "-c", `core.hooksPath=${gitHooksPath()}`,
    "-c", "core.fsmonitor=false",
    "-c", "core.untrackedCache=false",
    "-c", "core.pager=cat",
    "-c", "diff.external=",
    "--work-tree", resolve(repo.root),
    ...args,
  ];
  const command = resolveCommand({ executable: "git", args: commandArgs, cwd: repo.root, env });
  try {
    return execFileSync(command.executable, command.args, {
      cwd: repo.root,
      env: command.env,
      windowsHide: true,
      input: input ?? undefined,
      stdio: [input ? "pipe" : "ignore", "pipe", "pipe"],
      maxBuffer,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Offline Git read failed in ${repo.root}: ${detail}`, { cause: error });
  }
}

function text(bytes: Buffer, label: string): string {
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new Error(`Unsupported UTF-8 encoding in Git ${label}`); }
}

function bytewise(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function validPath(path: string): boolean {
  return Boolean(path) && !path.startsWith("/") && !path.includes("\\") && !/[\x00-\x1f\x7f]/.test(path) &&
    !/^[a-zA-Z]:/.test(path) && path.split("/").every(part => part && part !== "." && part !== "..");
}

function normalizePrefix(prefix: string | undefined): string | undefined {
  if (prefix === undefined) return undefined;
  const normalized = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  if (!validPath(normalized)) throw new Error(`Unsafe Git tree prefix: ${prefix}`);
  return normalized;
}

function matching(path: string, prefixes: string[]): boolean {
  return prefixes.some(prefix => path === prefix || path.startsWith(`${prefix}/`));
}

function revisionCommit(repo: Checkout, revision: string): string {
  const fullObjectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision);
  const fullRef = /^refs\/(?:heads|tags|remotes)\/[A-Za-z0-9._/-]+$/.test(revision) &&
    !revision.includes("..") && !revision.includes("@{") && !revision.endsWith("/") &&
    !revision.split("/").some(part => part.startsWith(".") || part.endsWith(".lock"));
  if (!fullObjectId && !fullRef) throw new Error("Git revisions must be a full object ID or a fully qualified local ref");
  if (fullRef) git(repo, ["check-ref-format", revision], undefined, 1024 * 1024);
  const resolved = text(git(repo, ["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`], undefined, 1024 * 1024), "revision").trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(resolved)) throw new Error("Git revision did not resolve to a full commit ID");
  return resolved;
}

function treeEntries(repo: Checkout, revision: string, prefixes?: string[]): TreeEntry[] {
  const selectedPrefixes = prefixes?.map(prefix => normalizePrefix(prefix)!);
  const prefixBytes = selectedPrefixes?.map(prefix => Buffer.from(prefix, "utf8"));
  const commit = revisionCommit(repo, revision);
  const output = git(repo, ["ls-tree", "-r", "-z", "--full-tree", commit]);
  const entries: TreeEntry[] = [];
  let offset = 0;
  while (offset < output.length) {
    const terminator = output.indexOf(0, offset);
    if (terminator < 0) throw new Error("Malformed NUL-delimited Git tree output");
    const record = output.subarray(offset, terminator);
    const tab = record.indexOf(9);
    if (tab < 0) throw new Error("Malformed Git tree entry");
    const header = record.subarray(0, tab).toString("ascii");
    const match = /^(100644|100755|120000|160000) (blob|commit) ([a-f0-9]{40}|[a-f0-9]{64})$/.exec(header);
    if (!match) throw new Error("Unsupported or malformed Git tree entry");
    const pathBytes = record.subarray(tab + 1);
    const selected = !prefixBytes || prefixBytes.some(prefix => pathBytes.equals(prefix) ||
      (pathBytes.length > prefix.length && pathBytes.subarray(0, prefix.length).equals(prefix) && pathBytes[prefix.length] === 47));
    if (!selected) {
      offset = terminator + 1;
      continue;
    }
    const path = text(pathBytes, "tree path");
    if (!validPath(path)) throw new Error(`Unsafe Git tree path: ${path}`);
    if (match[2] !== "blob") throw new Error(`Unsupported Git submodule entry at ${path}`);
    entries.push({ path, mode: match[1], object: match[3] });
    if (entries.length > maxTreeEntries) throw new Error(`Git tree exceeds the ${maxTreeEntries} entry read limit`);
    offset = terminator + 1;
  }
  entries.sort((a, b) => bytewise(a.path, b.path));
  return entries;
}

function readBlobBatch(repo: Checkout, entries: TreeEntry[]): TreeEntry[] {
  if (!entries.length) return entries;
  const objects = entries.map(entry => entry.object);
  const request = Buffer.from(`${objects.join("\n")}\n`, "ascii");
  const output = git(repo, ["cat-file", "--batch"], request);
  let offset = 0, total = 0;
  const byObject = new Map<string, Buffer>();
  for (const object of objects) {
    const newline = output.indexOf(10, offset);
    if (newline < 0) throw new Error("Malformed Git blob batch header");
    const header = output.subarray(offset, newline).toString("ascii");
    const match = /^([a-f0-9]{40}|[a-f0-9]{64}) blob (\d+)$/.exec(header);
    if (!match || match[1] !== object) {
      if (header === `${object} missing`) throw new Error(`Git object is missing or promised but unavailable: ${object}`);
      throw new Error(`Invalid or unavailable Git blob in batch response: ${object}`);
    }
    const size = Number(match[2]);
    const start = newline + 1;
    if (!Number.isSafeInteger(size) || size < 0 || size > maxBlobBytes || start + size >= output.length || output[start + size] !== 10)
      throw new Error(`Invalid Git blob batch payload length for ${object}`);
    total += size;
    if (total > maxBatchBytes) throw new Error(`Git blob batch exceeds the ${maxBatchBytes} byte read limit`);
    byObject.set(object, Buffer.from(output.subarray(start, start + size)));
    offset = start + size + 1;
  }
  if (offset !== output.length) throw new Error("Unexpected trailing Git blob batch output");
  return entries.map(entry => ({ ...entry, bytes: byObject.get(entry.object)! }));
}

/** Measure a pinned tree with object metadata only, before allocating blob buffers. */
export function measureTree(repo: Checkout, revision: string, prefix?: string): TreeMeasure {
  const prefixes = prefix === undefined ? undefined : [prefix];
  const entries = treeEntries(repo, revision, prefixes);
  if (!entries.length) return { entries: 0, bytes: 0, maxBlobBytes: 0 };
  const objects = entries.map(entry => entry.object);
  const output = git(repo, ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
    Buffer.from(`${objects.join("\n")}\n`, "ascii"), 16 * 1024 * 1024);
  const lines = output.toString("ascii").split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length !== entries.length) throw new Error("Malformed Git batch object-size response");
  let bytes = 0, maxBlobBytes = 0;
  for (let index = 0; index < entries.length; index++) {
    const object = entries[index].object;
    const line = lines[index];
    const match = /^([a-f0-9]{40}|[a-f0-9]{64}) blob (\d+)$/.exec(line);
    if (!match || match[1] !== object) {
      if (line === `${object} missing`) throw new Error(`Git object is missing or promised but unavailable: ${object}`);
      throw new Error(`Invalid or unavailable Git blob size in batch response: ${object}`);
    }
    const size = Number(match[2]);
    if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(bytes + size))
      throw new Error(`Invalid Git blob size in batch response: ${object}`);
    bytes += size;
    maxBlobBytes = Math.max(maxBlobBytes, size);
  }
  return { entries: entries.length, bytes, maxBlobBytes };
}

function toBlob(entry: TreeEntry): Blob {
  if (!entry.bytes) throw new Error("Internal Git blob batch is incomplete");
  return {
    path: entry.path,
    mode: entry.mode,
    bytes: Buffer.from(entry.bytes),
    digest: createHash("sha256").update(entry.bytes).digest("hex"),
  };
}

/** Read a pinned tree and its raw blob bytes without checking out or converting content. */
export function readTree(repo: Checkout, revision: string, prefix?: string): Blob[] {
  const prefixes = prefix === undefined ? undefined : [prefix];
  return readBlobBatch(repo, treeEntries(repo, revision, prefixes)).map(toBlob);
}

function blocker(code: string, path: string | undefined, remediation: string): Finding {
  return { code, severity: "blocker", phase: "inventory", scope: "checkout", ...(path ? { path } : {}), remediation };
}

function parseIndex(repo: Checkout): Array<{ path: string; mode: string; object: string; stage: number; tag: string }> {
  const output = git(repo, ["ls-files", "--stage", "-v", "-z"]);
  const entries: Array<{ path: string; mode: string; object: string; stage: number; tag: string }> = [];
  let offset = 0;
  while (offset < output.length) {
    const terminator = output.indexOf(0, offset);
    if (terminator < 0) throw new Error("Malformed NUL-delimited Git index output");
    const record = output.subarray(offset, terminator);
    const tab = record.indexOf(9);
    if (tab < 0) throw new Error("Malformed Git index entry");
    const header = record.subarray(0, tab).toString("ascii");
    const match = /^([A-Za-z]) ([0-7]+) ([a-f0-9]{40}|[a-f0-9]{64}) ([0-3])$/.exec(header);
    if (!match) throw new Error("Unsupported or malformed Git index entry");
    const path = text(record.subarray(tab + 1), "index path");
    if (!validPath(path)) throw new Error(`Unsafe Git index path: ${path}`);
    entries.push({ path, mode: match[2], object: match[3], stage: Number(match[4]), tag: match[1] });
    if (entries.length > maxTreeEntries) throw new Error(`Git index exceeds the ${maxTreeEntries} entry read limit`);
    offset = terminator + 1;
  }
  return entries;
}

function selectedPaths(paths: string[]): string[] {
  if (!Array.isArray(paths)) throw new Error("Checkout observation paths must be an array");
  const unique = new Set<string>();
  for (const path of paths) {
    if (typeof path !== "string") throw new Error("Checkout observation paths must be strings");
    const normalized = path.endsWith("/") ? path.slice(0, -1) : path;
    if (!validPath(normalized)) throw new Error(`Unsafe checkout observation path: ${path}`);
    unique.add(normalized);
  }
  return [...unique].sort(bytewise);
}

function attrs(repo: Checkout, entries: TreeEntry[]): Map<string, Map<string, string>> {
  const result = new Map<string, Map<string, string>>();
  const paths = entries.map(entry => entry.path);
  for (let start = 0; start < paths.length; start += 100) {
    const group = paths.slice(start, start + 100);
    const output = git(repo, ["--literal-pathspecs", "check-attr", "-z", "--cached", ...attributeNames, "--", ...group]);
    const fields: string[] = [];
    let offset = 0;
    while (offset < output.length) {
      const terminator = output.indexOf(0, offset);
      if (terminator < 0) throw new Error("Malformed NUL-delimited Git attributes output");
      fields.push(text(output.subarray(offset, terminator), "attribute output"));
      offset = terminator + 1;
    }
    if (fields.length % 3) throw new Error("Malformed Git attributes triples");
    for (let i = 0; i < fields.length; i += 3) {
      const [path, name, value] = fields.slice(i, i + 3);
      if (!result.has(path)) result.set(path, new Map());
      result.get(path)!.set(name, value);
    }
  }
  return result;
}

function configValue(repo: Checkout, key: string): string | undefined {
  try {
    return text(git(repo, ["config", "--get", key], undefined, 1024 * 1024), "config").trim();
  } catch { return undefined; }
}

function attrValue(attributes: Map<string, string> | undefined, name: string): string {
  return attributes?.get(name) ?? "unspecified";
}

function crlfBytes(bytes: Buffer): Buffer {
  let extra = 0;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === 10 && (i === 0 || bytes[i - 1] !== 13)) extra++;
  const output = Buffer.allocUnsafe(bytes.length + extra);
  let offset = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 10 && (i === 0 || bytes[i - 1] !== 13)) output[offset++] = 13;
    output[offset++] = bytes[i];
  }
  return output;
}

function acceptedWorkingBytes(blob: Buffer, working: Buffer, attributes: Map<string, string> | undefined, autocrlf: string | undefined, coreEol: string | undefined): boolean {
  if (blob.equals(working)) return true;
  const filter = attrValue(attributes, "filter");
  const encoding = attrValue(attributes, "working-tree-encoding");
  const ident = attrValue(attributes, "ident");
  if ((filter !== "unspecified" && filter !== "unset") || (encoding !== "unspecified" && encoding !== "unset") || ident === "set") return false;
  const textAttribute = attrValue(attributes, "text");
  const explicitEol = attrValue(attributes, "eol");
  let eol: string | undefined;
  if (explicitEol === "crlf" || explicitEol === "lf") eol = explicitEol;
  else if (explicitEol !== "unspecified" && explicitEol !== "unset") return false;
  else if (textAttribute === "unset") return false;
  else if (textAttribute === "set") eol = coreEol === "crlf" ? "crlf" : coreEol === "lf" ? "lf" : process.platform === "win32" ? "crlf" : "lf";
  else if (textAttribute === "auto" || textAttribute === "unspecified") {
    if (blob.includes(0)) return false;
    if (autocrlf === "true") eol = "crlf";
    else if (autocrlf === "false" || autocrlf === undefined || autocrlf === "input") eol = "lf";
    else return false;
  } else return false;
  if (eol === "lf") return false;
  return crlfBytes(blob).equals(working);
}

function diskEntries(repo: Checkout, roots: string[], findings: Finding[]): Map<string, { kind: "file" | "link" | "special"; bytes?: Buffer }> {
  const found = new Map<string, { kind: "file" | "link" | "special"; bytes?: Buffer }>();
  let totalBytes = 0;
  const addFile = (relativePath: string, absolute: string, stat: Stats) => {
    if (stat.isSymbolicLink()) {
      let target: Buffer;
      try { target = readlinkSync(absolute, { encoding: "buffer" }); }
      catch { findings.push(blocker("unsupported_path_encoding", relativePath, "Use a valid UTF-8 symlink target before migration.")); return; }
      found.set(relativePath, { kind: "link", bytes: target });
    } else if (stat.isFile()) {
      if (stat.size > maxBlobBytes) {
        findings.push(blocker("working_file_too_large", relativePath, `Keep affected files at or below ${maxBlobBytes} bytes or select a smaller project.`));
        return;
      }
      totalBytes += stat.size;
      if (totalBytes > maxBatchBytes) {
        findings.push(blocker("working_set_too_large", relativePath, `Keep selected working data at or below ${maxBatchBytes} bytes or select fewer paths.`));
        return;
      }
      found.set(relativePath, { kind: "file", bytes: readFileSync(absolute) });
    } else {
      findings.push(blocker("unsupported_working_object", relativePath, "Replace special filesystem objects with ordinary files before migration."));
      found.set(relativePath, { kind: "special" });
    }
  };
  const walk = (absolute: string, relativePath: string) => {
    let stat: Stats;
    try { stat = lstatSync(absolute); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") findings.push(blocker("working_path_unavailable", relativePath, "Make the selected path locally readable before migration."));
      return;
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) { addFile(relativePath, absolute, stat); return; }
    let names: Buffer[];
    try { names = readdirSync(absolute, { encoding: "buffer" }); }
    catch { findings.push(blocker("working_path_unavailable", relativePath, "Make the selected directory locally readable before migration.")); return; }
    names.sort(Buffer.compare);
    for (const nameBytes of names) {
      let name: string;
      try { name = text(nameBytes, "working path"); }
      catch { findings.push(blocker("unsupported_path_encoding", relativePath, "Rename paths with invalid UTF-8 before migration.")); continue; }
      if (!name || name.includes("/") || name.includes("\\") || /[\x00-\x1f\x7f]/.test(name) || name === "." || name === "..") {
        findings.push(blocker("unsafe_working_path", relativePath, "Rename unsafe paths before migration."));
        continue;
      }
      const childPath = `${relativePath}/${name}`;
      const childAbsolute = join(absolute, name);
      if (name === ".git") {
        findings.push(blocker("nested_checkout", childPath, "Review and remove or relocate nested Git metadata before migration."));
        continue;
      }
      let child;
      try { child = lstatSync(childAbsolute); }
      catch { findings.push(blocker("working_path_unavailable", childPath, "Make the selected path locally readable before migration.")); continue; }
      if (child.isDirectory() && !child.isSymbolicLink()) walk(childAbsolute, childPath);
      else addFile(childPath, childAbsolute, child);
    }
  };
  for (const path of roots) {
    const parts = path.split("/");
    let current = resolve(repo.root);
    let redirected = false;
    for (let i = 0; i < parts.length; i++) {
      current = join(current, parts[i]);
      let stat: Stats;
      try { stat = lstatSync(current); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") findings.push(blocker("working_path_unavailable", parts.slice(0, i + 1).join("/"), "Make the selected path locally readable before migration."));
        redirected = true;
        break;
      }
      if (i < parts.length - 1 && (stat.isSymbolicLink() || !stat.isDirectory())) {
        findings.push(blocker("unsafe_working_redirect", parts.slice(0, i + 1).join("/"), "Replace symlinked or non-directory ancestors with ordinary directories before migration."));
        redirected = true;
        break;
      }
    }
    if (!redirected) walk(current, path);
  }
  return found;
}

/** Compare selected paths against a pinned commit, index and working tree without refreshing the index. */
export function observeCheckout(repo: Checkout, paths: string[]): Finding[] {
  const selected = selectedPaths(paths);
  if (!selected.length) return [];
  const findings: Finding[] = [];
  let tree: TreeEntry[];
  try { tree = treeEntries(repo, repo.head, selected); }
  catch (error) {
    return [blocker("tree_unavailable", undefined, `Restore the selected commit and its local objects before migration: ${error instanceof Error ? error.message : String(error)}`)];
  }
  try {
    const index = parseIndex(repo).filter(entry => matching(entry.path, selected));
    const expected = new Map(tree.map(entry => [entry.path, entry]));
    const observed = new Map<string, Array<{ mode: string; object: string; stage: number; tag: string }>>();
    for (const entry of index) {
      const values = observed.get(entry.path) ?? [];
      values.push(entry);
      observed.set(entry.path, values);
      if (entry.stage !== 0) findings.push(blocker("index_conflict", entry.path, "Resolve staged conflicts before migration."));
      if (entry.tag === "S") findings.push(blocker("index_skip_worktree", entry.path, "Materialize sparse paths before migration."));
      else if (entry.tag !== entry.tag.toUpperCase()) findings.push(blocker("index_assume_unchanged", entry.path, "Clear assume-unchanged index flags before migration."));
      const pinned = expected.get(entry.path);
      if (!pinned || entry.stage !== 0 || entry.mode !== pinned.mode || entry.object !== pinned.object)
        findings.push(blocker("index_changed", entry.path, "Commit or discard staged changes, then review a fresh migration plan."));
    }
    for (const entry of tree) if (!observed.has(entry.path))
      findings.push(blocker("index_missing", entry.path, "Restore the selected commit to the index before migration."));

    const materialized = readBlobBatch(repo, tree);
    const attributeMap = attrs(repo, materialized);
    const autocrlf = configValue(repo, "core.autocrlf");
    const coreEol = configValue(repo, "core.eol");
    const disk = diskEntries(repo, selected, findings);
    const expectedDisk = new Map(materialized.map(entry => [entry.path, entry]));
    for (const entry of materialized) {
      const observedFile = disk.get(entry.path);
      if (!observedFile) {
        findings.push(blocker("working_missing", entry.path, "Restore the selected committed file before migration."));
        continue;
      }
      if (entry.mode === "120000") {
        if (observedFile.kind !== "link" || !entry.bytes!.equals(observedFile.bytes ?? Buffer.alloc(0)))
          findings.push(blocker("working_changed", entry.path, "Restore the selected symlink target before migration."));
      } else if (observedFile.kind !== "file") {
        findings.push(blocker("working_changed", entry.path, "Restore the selected regular file before migration."));
      } else {
        const attributes = attributeMap.get(entry.path);
        if (attrValue(attributes, "filter") !== "unspecified" && attrValue(attributes, "filter") !== "unset")
          findings.push(blocker("unsupported_filter", entry.path, "Remove the active Git filter attribute or resolve the file from a clean committed source."));
        if (attrValue(attributes, "working-tree-encoding") !== "unspecified" && attrValue(attributes, "working-tree-encoding") !== "unset")
          findings.push(blocker("unsupported_encoding", entry.path, "Convert the file to an explicitly supported UTF-8 or raw-byte representation before migration."));
        if (attrValue(attributes, "ident") === "set")
          findings.push(blocker("unsupported_ident_expansion", entry.path, "Remove Git ident expansion or review an explicit source conversion."));
        if (!acceptedWorkingBytes(entry.bytes!, observedFile.bytes ?? Buffer.alloc(0), attributes, autocrlf, coreEol))
          findings.push(blocker("working_changed", entry.path, "Restore the selected committed bytes, allowing only a provable Git EOL conversion."));
      }
    }
    for (const path of disk.keys()) if (!expectedDisk.has(path))
      findings.push(blocker("untracked_path", path, "Review or remove local material under the selected path before migration."));
  } catch (error) {
    findings.push(blocker("checkout_observation_failed", undefined, `Restore a readable index and working tree before migration: ${error instanceof Error ? error.message : String(error)}`));
  }
  const unique = new Map<string, Finding>();
  for (const finding of findings) unique.set(JSON.stringify([finding.code, finding.path]), finding);
  return [...unique.values()].sort((a, b) => bytewise(a.component ?? "", b.component ?? "") ||
    bytewise(a.path ?? "", b.path ?? "") || bytewise(a.code, b.code));
}

/** Construct only raw Git objects; never open an index or run commit machinery. */
export function buildMigrationCommit(candidate: Candidate, metadata: CommitMetadata): { tree: string; commit: string } {
  const repo = candidate.target;
  revisionCommit(repo, candidate.parent);
  const edits = new Map(candidate.edits.map(edit => [edit.path, edit]));
  if (edits.size !== candidate.edits.length || [...edits.keys()].some(path => !validPath(path)))
    throw new Error("Unsafe or duplicate candidate edit path");
  const rebuild = (tree: string | null, prefix: string): string => {
    const entries = new Map<string, { mode: string; type: string; object: string; name?: Buffer }>();
    if (tree) {
      const raw = git(repo, ["ls-tree", "-z", tree]);
      let offset = 0;
      while (offset < raw.length) {
        const end = raw.indexOf(0, offset), tab = raw.indexOf(9, offset);
        if (end < 0 || tab < offset || tab > end) throw new Error("Malformed parent tree");
        const match = /^([0-7]+) (blob|tree|commit) ([a-f0-9]+)$/.exec(raw.subarray(offset, tab).toString("ascii"));
        if (!match) throw new Error("Malformed parent tree");
        const name = Buffer.from(raw.subarray(tab + 1, end));
        const key = name.toString("utf8");
        if (entries.has(key)) throw new Error("Ambiguous parent tree encoding");
        entries.set(key, { mode: match[1], type: match[2], object: match[3], name });
        offset = end + 1;
      }
    }
    const names = new Set([...edits.keys()].filter(path => path.startsWith(prefix)).map(path => path.slice(prefix.length).split("/")[0]));
    for (const name of names) {
      const path = prefix + name, edit = edits.get(path), existing = entries.get(name);
      if (edit) {
        if ([...edits.keys()].some(other => other.startsWith(path + "/"))) throw new Error("Overlapping candidate edits");
        if (edit.before) {
          if (!existing || existing.mode !== edit.before.mode || !git(repo, ["cat-file", "blob", existing.object]).equals(edit.before.bytes))
            throw new Error("Candidate before image differs from pinned parent");
        } else if (existing) throw new Error("Candidate unexpectedly replaces an existing path");
        if (!edit.after) entries.delete(name);
        else {
          if (!["100644", "100755", "120000"].includes(edit.after.mode)) throw new Error("Unsupported candidate blob mode");
          const object = git(repo, ["hash-object", "-w", "--stdin", "--no-filters"], edit.after.bytes).toString("ascii").trim();
          entries.set(name, { mode: edit.after.mode, type: "blob", object });
        }
      } else {
        if (existing && existing.type !== "tree") throw new Error("Candidate path traverses a non-tree");
        const child = rebuild(existing?.object ?? null, path + "/");
        if (git(repo, ["ls-tree", "-z", child]).length) entries.set(name, { mode: "040000", type: "tree", object: child });
        else entries.delete(name);
      }
    }
    const bytes = Buffer.concat([...entries].map(([name, entry]) => Buffer.concat([
      Buffer.from(`${entry.mode} ${entry.type} ${entry.object}\t`), entry.name ?? Buffer.from(name), Buffer.from([0]),
    ])));
    return git(repo, ["mktree", "-z"], bytes).toString("ascii").trim();
  };
  const tree = rebuild(git(repo, ["rev-parse", `${candidate.parent}^{tree}`]).toString("ascii").trim(), "");
  const ident = (value: CommitMetadata["author"]) => {
    if (/[<>\r\n\0]/.test(value.name + value.email)) throw new Error("Unsafe commit identity");
    return `${value.name} <${value.email}> ${value.timestamp}`;
  };
  const bytes = Buffer.from(`tree ${tree}\nparent ${candidate.parent}\nauthor ${ident(metadata.author)}\ncommitter ${ident(metadata.committer)}\n\n${metadata.message}\n`);
  const commit = git(repo, ["hash-object", "-t", "commit", "-w", "--stdin"], bytes).toString("ascii").trim();
  return { tree, commit };
}

export function migrationRef(repo: Checkout, ref: string): string | null {
  git(repo, ["check-ref-format", ref]);
  try { return git(repo, ["show-ref", "--verify", "--hash", ref]).toString("ascii").trim(); }
  catch { return null; }
}

/** Git's expected-absent transaction is the sole publication effect. */
export function publishMigrationRef(repo: Checkout, ref: string, commit: string): void {
  git(repo, ["check-ref-format", ref]);
  revisionCommit(repo, commit);
  git(repo, ["update-ref", "--stdin"], Buffer.from(`start\ncreate ${ref} ${commit}\nprepare\ncommit\n`));
}
