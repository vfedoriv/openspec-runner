import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Run only the selected Store case with the same restricted token as the
// native delegation fixtures. Keep its failure diagnostics in the parent.
export function standardSessionTest(url, name, body) {
  if (process.platform !== "win32" || process.env.OPENSPEC_TEST_STANDARD_CHILD) return test(name, body);
  test(name, () => {
    const helper = fileURLToPath(new URL("./standard-windows-child.ps1", import.meta.url));
    const pattern = "^" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$";
    const args = ["--test", "--test-reporter=tap", "--test-name-pattern", pattern, fileURLToPath(url)];
    let output;
    try {
      output = execFileSync("pwsh.exe", ["-NoProfile", "-NonInteractive", "-File", helper], {
        input: JSON.stringify({ node: process.execPath, args }), encoding: "utf8", windowsHide: true,
      });
    } catch (error) {
      throw new Error(error.stdout || error.message, { cause: error });
    }
    if (!/^# pass 1\r?$/m.test(output)) throw new Error(output);
  });
}

function scoped(reason, unsupported) {
  return (name, options, body) => test(name, {
    ...(typeof options === "object" ? options : {}),
    ...(process.platform === "win32" && unsupported(name) ? { skip: reason } : {}),
  }, body ?? options);
}
export const delegatedContextTest = scoped("POSIX delegated fixture; native Windows uses the NTFS acceptance fixtures", () => true);
export const optionalBackendTest = test;
export const localRunnerTest = test;
