import { lstatSync, openSync, fstatSync, readSync, closeSync } from "node:fs";
import { unredirectedStorePath } from "./planning-source.js";

/** Read bounded UTF8 evidence, including identity checks, without creating a file. */
export function planningSource(path: string): Buffer | null {
  unredirectedStorePath(path);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024) throw new Error("Planning settings require an ordinary file at most 1 MiB");
  const fd = openSync(path, "r");
  try {
    const current = fstatSync(fd);
    if (!current.isFile() || current.nlink !== 1 || current.dev !== stat.dev || current.ino !== stat.ino || current.size > 1024 * 1024) throw new Error("Planning settings changed while reading");
    const buffer = Buffer.alloc(1024 * 1024 + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length > 1024 * 1024) throw new Error("Planning settings exceed 1 MiB");
    const bytes = buffer.subarray(0, length), after = lstatSync(path);
    unredirectedStorePath(path);
    if (!after.isFile() || after.nlink !== 1 || after.dev !== current.dev || after.ino !== current.ino) throw new Error("Planning settings changed while reading");
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return bytes;
  } finally { closeSync(fd); }
}
