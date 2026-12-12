// Keep the optional SDK and its native artifacts outside ordinary CLI startup.
import type { CopilotClient as Client } from "@microsoft/copilot-sdk";

function failureKind(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (/protocol|unsupported.*(?:flag|option)|unknown.*(?:flag|option)/i.test(message)) return "compatibility";
  if (/authenticat|not logged|unauthorized|sign.?in|\b401\b/i.test(message)) return "authentication";
  if (/ERR_MODULE_NOT_FOUND|Cannot find (?:package|module)|artifact|architecture|Exec format|ENOEXEC|ENOENT/i.test(message)) return "runtime";
  return "unavailable";
}
// SDK 2.0.1 Model fields only: never pass provider metadata/config through.
const safeString = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 200 && !/[\x00-\x1f\x7f]/.test(value);
function normalizeModel(model: Awaited<ReturnType<Client["listModels"]>>[number]) {
  // SDK runtime rows are untrusted; selectors remain opaque string bytes.
  if (!model || typeof model !== "object" || Array.isArray(model) || typeof model.id !== "string") return undefined;
  // A partial list could falsely deny a supported choice; malformed lists stay unknown.
  const efforts = Array.isArray(model.supportedReasoningEfforts) && model.supportedReasoningEfforts.every(safeString)
    ? model.supportedReasoningEfforts : undefined;
  const tiers = Array.isArray(model.supportedContextTiers) && model.supportedContextTiers.every(value => value === "default" || value === "long_context")
    ? model.supportedContextTiers : undefined;
  const reasoningEffort = model.capabilities?.supports?.reasoningEffort;
  const maximum = model.capabilities?.limits?.max_context_window_tokens;
  const supports = typeof reasoningEffort === "boolean" ? { reasoningEffort } : undefined;
  const limits = Number.isSafeInteger(maximum) && maximum! > 0 ? { max_context_window_tokens: maximum } : undefined;
  return { id: model.id,
    ...(typeof model.name === "string" ? { name: model.name } : {}),
    ...(efforts === undefined ? {} : { supportedReasoningEfforts: efforts }),
    ...(safeString(model.defaultReasoningEffort) ? { defaultReasoningEffort: model.defaultReasoningEffort } : {}),
    ...(tiers === undefined ? {} : { supportedContextTiers: tiers }),
    ...(supports || limits ? { capabilities: { ...(supports ? { supports } : {}), ...(limits ? { limits } : {}) } } : {}),
  };
}
let client: Client | undefined;
let stopping: ReturnType<Client["stop"]> | undefined;
// Published 2.0.1 explicitly returns Promise<Error[]>; errors prevent success.
const stop = () => stopping ??= client ? client.stop() : Promise.resolve([]);
let interrupted = false;
const interrupt = (code: number) => {
  if (interrupted) return;
  interrupted = true;
  void stop().then(() => process.exit(code), () => process.exit(code));
};
process.once("SIGINT", () => interrupt(130));
process.once("SIGTERM", () => interrupt(143));
try {
  const { CopilotClient, RuntimeConnection } = await import("@microsoft/copilot-sdk");
  client = new CopilotClient({
    mode: "coding-agent",
    runtime: RuntimeConnection.forSpawnedStdio({ path: process.argv[2], workingDirectory: process.cwd() }),
  });
  let models;
  try {
    await client.start();
    models = await client.listModels();
  } finally {
    const errors = await stop();
    if (errors.length) throw new AggregateError(errors, "Could not shut down Copilot model discovery");
  }
  if (!interrupted) console.log(JSON.stringify(models.map(normalizeModel).filter(model => model !== undefined)));
} catch (error) {
  // Only fixed codes cross the process boundary; SDK/provider diagnostics may contain secrets.
  if (!interrupted) {
    console.log(JSON.stringify({ failure: failureKind(error) }));
    // Nonzero status makes the child boundary terminate any residual runtime.
    process.exitCode = 1;
  }
}
