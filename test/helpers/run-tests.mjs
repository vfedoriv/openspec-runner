import { resolve, dirname, basename, isAbsolute, join } from "node:path";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { run } from "node:test";
import progressReporter from "./progress-reporter.mjs";

const fast = process.argv.includes("--fast");
const requested = process.argv.slice(2).filter(arg => arg !== "--fast");
let files = [...new Set((requested.length ? requested : [fileURLToPath(new URL("../*.test.mjs", import.meta.url))]).flatMap(file => {
  if (basename(file) !== "*.test.mjs") return [resolve(file)];
  const root = resolve(dirname(file));
  return readdirSync(root).filter(name => name.endsWith(".test.mjs")).sort().map(name => resolve(root, name));
}))];
if (!files.length) throw new Error("No test files found");
const windows = process.platform === "win32";
const timeout = Number(process.env.OPENSPEC_TEST_TIMEOUT_MS ?? (windows ? 900000 : 300000));
if (!Number.isSafeInteger(timeout) || timeout <= 0) throw new Error("OPENSPEC_TEST_TIMEOUT_MS must be a positive integer");
// Sequential integrations need enough time for their own child deadlines,
// diagnostics and native cleanup. Reuse these budgets as scheduling estimates.
const integrationTimeouts = new Map([
  [fileURLToPath(new URL("../migration-acceptance.test.mjs", import.meta.url)), 600000],
  [fileURLToPath(new URL("../migration-cli.test.mjs", import.meta.url)), 900000],
  [fileURLToPath(new URL("../coordination-delivery.test.mjs", import.meta.url)), 600000],
  [fileURLToPath(new URL("../coordination-runtime.test.mjs", import.meta.url)), 480000],
  [fileURLToPath(new URL("../coordination-settings.test.mjs", import.meta.url)), 360000],
  [fileURLToPath(new URL("../store-integration-artifacts.test.mjs", import.meta.url)), 480000],
  [fileURLToPath(new URL("../component.test.mjs", import.meta.url)), 540000],
  [fileURLToPath(new URL("../store-settings-acceptance.test.mjs", import.meta.url)), 720000],
  [fileURLToPath(new URL("../runner.test.mjs", import.meta.url)), 600000],
  [fileURLToPath(new URL("../feature.test.mjs", import.meta.url)), 600000],
  [fileURLToPath(new URL("../store-execution.test.mjs", import.meta.url)), 600000],
  [fileURLToPath(new URL("../store-only-multi-repo.test.mjs", import.meta.url)), 1620000],
  [fileURLToPath(new URL("../copilot-store-lifecycle.test.mjs", import.meta.url)), 780000],
]);
if (fast) {
  const omitted = files.filter(file => integrationTimeouts.has(file));
  files = files.filter(file => !integrationTimeouts.has(file));
  process.stdout.write(`[tests] fast mode omits ${omitted.length} native integration files; pnpm test runs complete coverage\n`);
  if (!files.length) throw new Error("No fast test files selected");
}
const fileSet = new Set(files), timers = new Map();
const controller = new AbortController();
const abort = () => { process.exitCode = 1; controller.abort(new Error("Test run interrupted")); };
process.once("SIGINT", abort); process.once("SIGTERM", abort);
// Concurrent Git and Node launches on Windows can exhaust child deadlines.
const defaultConcurrency = windows ? 3 : 7;
const concurrency = Number(process.env.OPENSPEC_TEST_CONCURRENCY ?? defaultConcurrency);
if (!Number.isSafeInteger(concurrency) || concurrency <= 0) throw new Error("OPENSPEC_TEST_CONCURRENCY must be a positive integer");
if (windows) {
  // Migration cases replay several repositories per component. Keep these
  // budgets separate from the fast-mode exclusions above.
  for (const file of files) {
    if (/^migration-(acceptance|cli|delivery)\.test\.mjs$/.test(basename(file))) integrationTimeouts.set(file, 2700000);
    else if (basename(file).startsWith("migration-")) integrationTimeouts.set(file, 900000);
  }
  // Start the longest workflows early so shorter files can fill the other
  // slots. Preserve caller order for explicit file lists.
  if (!requested.length) files.sort((a, b) => (integrationTimeouts.get(b) ?? 0) - (integrationTimeouts.get(a) ?? 0));
  // Git for Windows' cmd/git.exe launches a second git.exe per command.
  // Use the same installation's native binary only for the test process tree.
  const path = process.env.PATH ?? "";
  const first = path.split(";").map(dir => dir.replace(/^"|"$/g, ""))
    .find(dir => ["git.exe", "git.com", "git.cmd", "git"].some(name => existsSync(join(dir, name))));
  if (first && isAbsolute(first) && basename(first).toLowerCase() === "cmd" && !process.env.GIT_EXEC_PATH) {
    const bin = resolve(first, "../mingw64/bin");
    if (existsSync(join(first, "git.exe")) && existsSync(join(bin, "git.exe"))) process.env.PATH = `${bin};${path}`;
  }
}
const stream = run({ files, concurrency, signal: controller.signal });
// Consume queued events too: Node 22 can emit its first file-start before run()
// returns, so attaching an EventEmitter listener would miss that watchdog.
async function* monitored(source) {
  try {
    for await (const event of source) {
      const name = event.data?.name;
      if (event.type === "test:dequeue" && fileSet.has(name)) {
        const deadline = process.env.OPENSPEC_TEST_TIMEOUT_MS ? timeout : integrationTimeouts.get(name) ?? timeout;
        timers.set(name, setTimeout(() => {
          process.exitCode = 1;
          controller.abort(new Error(`Test file exceeded ${deadline}ms: ${name}`));
        }, deadline));
      }
      if (event.type === "test:complete") { clearTimeout(timers.get(name)); timers.delete(name); }
      if (event.type === "test:fail") process.exitCode = 1;
      yield event;
    }
  } finally {
    for (const timer of timers.values()) clearTimeout(timer);
    process.removeListener("SIGINT", abort); process.removeListener("SIGTERM", abort);
  }
}
stream.compose(monitored).compose(progressReporter).pipe(process.stdout);
