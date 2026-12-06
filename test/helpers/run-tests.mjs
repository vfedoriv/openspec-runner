import { resolve, dirname, basename } from "node:path";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { run } from "node:test";
import progressReporter from "./progress-reporter.mjs";

const requested = process.argv.slice(2);
const files = [...new Set((requested.length ? requested : [fileURLToPath(new URL("../*.test.mjs", import.meta.url))]).flatMap(file => {
  if (basename(file) !== "*.test.mjs") return [resolve(file)];
  const root = resolve(dirname(file));
  return readdirSync(root).filter(name => name.endsWith(".test.mjs")).sort().map(name => resolve(root, name));
}))];
if (!files.length) throw new Error("No test files found");
const timeout = Number(process.env.OPENSPEC_TEST_TIMEOUT_MS ?? 300000);
if (!Number.isSafeInteger(timeout) || timeout <= 0) throw new Error("OPENSPEC_TEST_TIMEOUT_MS must be a positive integer");
// Three protected code-clone imports plus supervised work, dependent assignment,
// delivery and Store archival form one sequential integration fixture.
// Native protected Store execution/multi-repo workflows took ~188s/~548s with
// lower contention; concurrent child deadlines of 270s/590s expired. These finite
// file budgets exceed their child deadlines to preserve diagnostics and cleanup.
// The Copilot Store fixture runs implementation/review/repair for both surfaces.
// Current-contract runner/feature suites now await provider preflight at each
// approval and launch; observed focused runs reached 300s while still completing
// lifecycle assertions. Keep finite file budgets for those sequential suites.
// Component native cases took297s before added peer/payload drift coverage.
// Copilot and Store-only native children progressed to cleanup by600s/1335s;
// their named budgets retain finite scheduling and outer diagnostic margins.
// Named integration budgets use full1 case totals and the measured ~1.49x
// Windows timing ratio, plus finite scheduling and native-cleanup margins.
// Global/default file timeout and explicit timeout overrides remain unchanged.
const integrationTimeouts = new Map([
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
const fileSet = new Set(files), timers = new Map();
const controller = new AbortController();
const abort = () => { process.exitCode = 1; controller.abort(new Error("Test run interrupted")); };
process.once("SIGINT", abort); process.once("SIGTERM", abort);
// Native Windows process/Git work improved at two files in the bounded
// comparison; keep POSIX throughput and per-test concurrency scenarios intact.
const concurrency = process.platform === "win32" ? 2 : 4;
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
