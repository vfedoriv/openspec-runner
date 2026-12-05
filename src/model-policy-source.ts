import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { modelPolicyDigest, parseModelPolicy } from "./model-policy.js";
import type { ModelPolicySource } from "./model-policy-types.js";
export type { ModelPolicySource } from "./model-policy-types.js";
export function readModelPolicy(projectRoot: string): ModelPolicySource {
  const path = resolve(projectRoot, "openspec", "model-policy.yaml");
  for (let cursor = path;; cursor = dirname(cursor)) {
    const stat = lstatSync(cursor, { throwIfNoEntry: false });
    if (stat && (stat.isSymbolicLink() || cursor !== path && !stat.isDirectory())) throw new Error("Model policy path must be unredirected ordinary directories");
    if (dirname(cursor) === cursor) break;
  }
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return { status: "absent", path };
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024 || realpathSync(path) !== path) throw new Error("Model policy requires an unredirected ordinary file at most 1 MiB");
  const fd = openSync(path, "r");
  try {
    const current = fstatSync(fd);
    if (current.dev !== stat.dev || current.ino !== stat.ino || !current.isFile() || current.nlink !== 1 || current.size > 1024 * 1024) throw new Error("Model policy changed while reading");
    const buffer = Buffer.alloc(1024 * 1024 + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (count === 0) break;
      length += count;
    }
    if (length > 1024 * 1024) throw new Error("Model policy exceeds 1 MiB");
    const bytes = buffer.subarray(0, length);
    const policy = parseModelPolicy(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const after = lstatSync(path);
    if (after.isSymbolicLink() || after.dev !== current.dev || after.ino !== current.ino || realpathSync(path) !== path) throw new Error("Model policy changed while reading");
    return { status: "present", path, policy, digest: modelPolicyDigest(policy) };
  } finally { closeSync(fd); }
}
