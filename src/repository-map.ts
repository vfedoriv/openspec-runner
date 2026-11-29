import { dirname, resolve } from "node:path";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { parseDocument } from "yaml";
import { assertRepositoryIdentity } from "./coordination.js";
import { repository } from "./system.js";

/** An explicitly selected machine file, never an inferred Store-relative writer. */
export function machineMapSource(path: string): { bytes: Buffer | null; identity: unknown } {
  path = resolve(path);
  let cursor = path;
  while (true) {
    const stat = lstatSync(cursor, { throwIfNoEntry: false });
    if (stat && (stat.isSymbolicLink() || cursor !== path && !stat.isDirectory())) throw new Error("Machine map path contains a symlink or special ancestor");
    if (dirname(cursor) === cursor) break;
    cursor = dirname(cursor);
  }
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) {
    const parent = lstatSync(dirname(path));
    if (!parent.isDirectory()) throw new Error("Machine map parent must exist");
    return { bytes: null, identity: [realpathSync(dirname(path)), parent.dev, parent.ino, null] };
  }
  if (!stat.isFile() || stat.nlink > 1 || stat.size > 1024 * 1024) throw new Error("Machine map requires a regular file at most 1 MiB");
  return { bytes: readFileSync(path), identity: [realpathSync(path), stat.dev, stat.ino] };
}
export function parseMachineMap(bytes: Buffer): Record<string, string> {
  if (bytes.length > 1024 * 1024) throw new Error("Machine map exceeds 1 MiB");
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  // JSON.parse enforces JSON grammar; the document pass detects duplicate (including escaped) keys.
  const input: unknown = JSON.parse(text);
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length) throw new Error(`Duplicate or invalid machine map keys: ${document.errors[0].message}`);
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) throw new Error("--map must contain a repository identity to checkout path object");
  for (const [id, root] of Object.entries(input)) {
    if (!id.trim() || ["__proto__", "prototype", "constructor"].includes(id) || /[\x00-\x1f]/.test(id) || typeof root !== "string" || !root.trim() || /[\x00-\x1f]/.test(root)) throw new Error("--map entries require safe repository identities and checkout paths");
  }
  return input as Record<string, string>;
}
export function resolveMachineMap(input: Record<string, string>, path: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [id, root] of Object.entries(input)) {
    const checkout = repository(resolve(dirname(resolve(path)), root)).root;
    assertRepositoryIdentity({ root: checkout, repository: id });
    result[id] = checkout;
  }
  return result;
}
export function readMachineMap(path: string): Record<string, string> {
  const { bytes } = machineMapSource(path);
  if (!bytes) throw new Error(`Machine map is missing: ${path}`);
  return resolveMachineMap(parseMachineMap(bytes), path);
}
