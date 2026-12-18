import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

/** Independent of Git status and OpenSpec bindings: ignored and unbound checkouts still own data. */
export function assertRemovablePlanningTree(worktree: string): void {
  const root = resolve(worktree);
  const blocked = (path: string, reason: string): never => {
    throw new Error(`Store or nested checkout requires manual preservation before removal: ${path} (${reason})`);
  };
  const scan = (path: string, local = false): void => {
    try {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) blocked(path, "redirected entry");
      if (stat.isDirectory()) {
        const names = readdirSync(path);
        if (local && names.length) {
          // OpenSpec 2.4 leaves this exact generated stub after an external unbind.
          const stub = join(path, ".gitignore");
          if (names.length !== 1 || names[0] !== ".gitignore" || !lstatSync(stub).isFile() ||
              lstatSync(stub).size > 3 || !/^\*\r?\n$/.test(readFileSync(stub, "utf8")))
            blocked(path, "local planning or binding evidence");
        }
        for (const name of names) {
          // The registered worktree's own Git file is expected; never traverse its metadata.
          if (path === root && name === ".git") {
            const metadata = lstatSync(join(path, name));
            if (metadata.isFile() && !metadata.isSymbolicLink()) continue;
          }
          if (name.toLowerCase() === ".git") blocked(join(path, name), "nested Git metadata");
          scan(join(path, name), basename(path).toLowerCase() === "openspec" && name.toLowerCase() === ".local");
        }
      } else if (!stat.isFile()) blocked(path, "special entry");
      else if (local) blocked(path, "ambiguous local planning entry");
    } catch (error: any) {
      if (error.message?.startsWith("Store or nested checkout")) throw error;
      blocked(path, `filesystem inspection failed: ${error.code ?? error.message}`);
    }
  };
  scan(root);
}
