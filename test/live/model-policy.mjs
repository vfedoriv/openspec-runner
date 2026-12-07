// Opt-in, two-turn, text-only provider probe. Importing never starts inference.
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getHarness } from "../../dist/harnesses/registry.js";
import { modelCatalog } from "../../dist/model-catalog.js";
import { createModelPolicySnapshot } from "../../dist/model-policy.js";
import { preflightSettings, assertSettingsPolicy } from "../../dist/model-policy-enforcement.js";
import { observeProcess, stopOwnedProcess, processIsGone } from "../../dist/platform-process.js";
import { resolveCommand } from "../../dist/platform-command.js";
import { sanitize } from "./model-discovery.mjs";

export function parsePolicyArgs(args) {
  const result = { timeoutMs: 45000 };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const key = args[i]; if (seen.has(key)) throw Error(`Duplicate ${key}`); seen.add(key);
    if (key === "--infer") { result.infer = true; continue; }
    const field = { "--agent": "agent", "--model": "model", "--effort": "effort", "--timeout-ms": "timeoutMs" }[key];
    if (!field || !args[i + 1] || args[i + 1].startsWith("--") || /[\x00-\x1f\x7f]/.test(args[i + 1])) throw Error(`Invalid ${key}`);
    result[field] = args[++i];
  }
  result.timeoutMs = Number(result.timeoutMs);
  if (!result.infer || !["codex", "claude"].includes(result.agent) || !result.model?.trim() || !Number.isSafeInteger(result.timeoutMs) || result.timeoutMs < 100 || result.timeoutMs > 45000)
    throw Error("Require --infer --agent codex|claude --model MODEL and timeout 100..45000ms");
  if (result.agent === "codex" && !result.effort) throw Error("Codex requires explicit advertised effort");
  return result;
}

export async function invokePolicyChild(invocation, timeoutMs) {
  const env = { ...process.env, ...invocation.env };
  for (const key of ["CODEX_THREAD_ID", "CODEX_WINDOWS_REGISTERED_CORE", "CODEX_APP_RUNTIME_CLI_PATH", "CODEX_APP_TOOLS_PIPE_PATH"]) delete env[key];
  const command = resolveCommand({ ...invocation, env });
  const child = spawn(command.executable, command.args, { cwd: invocation.cwd, env: command.env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "", stderr = "", bytes = 0, identity, timedOut = false, overflow = false, cleanup, error;
  child.once("spawn", () => { identity = observeProcess(child.pid)?.createdAt; });
  child.stdin.on("error", () => {}); child.stdin.end(invocation.stdin ?? "");
  const collect = (chunk, stream) => { bytes += chunk.length; if (bytes > 262144) { overflow = true; return; } if (stream === "out") stdout += chunk; else stderr += chunk; };
  child.stdout.on("data", c => collect(c, "out")); child.stderr.on("data", c => collect(c, "err"));
  child.on("error", e => { error = e.code ?? e.message; });
  const closed = new Promise(r => child.once("close", (code, signal) => r({ code, signal })));
  let timer;
  const deadline = new Promise(r => { timer = setTimeout(() => r(null), timeoutMs); });
  let exit = await Promise.race([closed, deadline]); clearTimeout(timer);
  if (!exit) {
    timedOut = true;
    cleanup = identity ? await stopOwnedProcess({ pid: child.pid, createdAt: identity, timeoutMs: 3000 }) : { stopped: false, uncertain: true };
    let cleanupTimer; exit = await Promise.race([closed, new Promise(r => { cleanupTimer = setTimeout(() => r(null), 1000); })]); clearTimeout(cleanupTimer);
    if (!exit) { child.stdout.destroy(); child.stderr.destroy(); child.unref(); }
  }
  return { stdout, stderr: sanitize(stderr), code: exit?.code ?? null, signal: exit?.signal ?? null, pid: child.pid, createdAt: identity,
    timedOut, overflow, error: error && sanitize(error), cleanup, rootGone: child.pid ? processIsGone(child.pid) : true,
    containment: "Owned identity/tree cleanup only at timeout; normal exit does not prove absence of arbitrary detached descendants" };
}
export function streamEvidence(text, agent) {
  const events = text.split(/\r?\n/).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
  const session = agent === "codex" ? events.find(e => e.type === "thread.started")?.thread_id : events.find(e => e.type === "system" && e.subtype === "init")?.session_id;
  const model = agent === "claude" ? events.find(e => e.type === "system" && e.subtype === "init")?.model : undefined;
  const messages = agent === "codex" ? events.filter(e => e.type === "item.completed" && e.item?.type === "agent_message").map(e => e.item.text) : events.filter(e => e.type === "assistant").flatMap(e => (e.message?.content ?? []).filter(c => c.type === "text").map(c => c.text));
  return { session, observedModel: model ?? null, observedEffort: null, observedContextWindowTokens: null, messages };
}
export function boundedResume(adapter, settings, cwd, common, session, prompt) {
  const invocation = adapter.resumeInvocation(settings, cwd, common, session);
  if (adapter.id !== "codex") return { ...invocation, stdin: prompt };
  // Codex adapter resume is interactive. Convert its exact model/config tuple to
  // the documented noninteractive exec-resume surface; cwd is carried by spawn.
  const args = invocation.args.slice();
  if (args.shift() !== "resume" || args.shift() !== session) throw Error("Unexpected Codex resume contract");
  const selected = [];
  for (let i = 0; i < args.length; i += 2) {
    if (["-m", "-c"].includes(args[i])) selected.push(args[i], args[i + 1]);
    else if (!["-C", "--add-dir"].includes(args[i])) throw Error("Unsupported Codex resume argument");
  }
  return { ...invocation, args: ["exec", "resume", "--json", ...selected, session, "-"], stdin: prompt };
}
export async function runPolicyProbe(options, dependencies = {}) {
  options = parsePolicyArgs([...(options.infer ? ["--infer"] : []), "--agent", options.agent, "--model", options.model, ...(options.effort ? ["--effort", options.effort] : []), "--timeout-ms", String(options.timeoutMs ?? 45000)]);
  const root = mkdtempSync(join(dependencies.evidenceRoot ?? tmpdir(), "runner-policy-live-"));
  const cwd = join(root, "repo"); mkdirSync(cwd); execFileSync("git", ["init", "-b", "main"], { cwd, stdio: "ignore" });
  // --skip-git-repo-check is confined to the disposable text-only Codex probe.
  const adapter = dependencies.adapter ?? getHarness(options.agent);
  const discover = dependencies.catalog ?? modelCatalog;
  const preflight = dependencies.preflight ?? preflightSettings;
  const invoke = dependencies.invoke ?? invokePolicyChild;
  const settings = { harness: options.agent, model: options.model, ...(options.effort ? { effort: options.effort } : {}) };
  const snapshot = createModelPolicySnapshot({ version: 1, harnesses: { [options.agent]: { access: { mode: "allowlist", allow: [settings.model], deny: [] } } } });
  const subject = { settings, modelPolicy: snapshot, role: "implementation", subject: "task" };
  const result = { root, status: "BLOCKED", requested: settings, modelPolicy: snapshot, inferenceCalls: 0, observedEffort: null, observedContextWindowTokens: null };
  try {
    const denied = { ...subject, modelPolicy: createModelPolicySnapshot({ version: 1, harnesses: { [options.agent]: { access: { deny: [settings.model] } } } }) };
    try { assertSettingsPolicy(denied); throw Error("Denied selector unexpectedly accepted"); } catch (e) { if (!/model-denied/.test(e.message)) throw e; result.deniedBeforeDispatch = true; }
    if (options.agent === "claude") {
      try { await preflight({ ...subject, settings: { ...settings, contextWindowTokens: 100000 } }, cwd); throw Error("Unsupported context unexpectedly accepted"); }
      catch (e) { if (!/context/i.test(e.message) || /unexpectedly accepted/.test(e.message)) throw e; result.unsupportedContextError = sanitize(e.message); }
    }
    result.catalog = await discover(options.agent, cwd);
    const advertised = result.catalog.entries.find(e => e.selector === settings.model && e.provenance.includes("discovered"));
    if (!advertised || options.effort && !advertised.efforts?.includes(options.effort)) throw Error("Requested tuple is not advertised in disposable execution scope; no fallback");
    result.capabilities = await preflight(subject, cwd);
    const marker = `policy-${randomUUID()}`;
    let initial = adapter.initialInvocation(settings, cwd, join(cwd, ".git"), `Do not use tools or access files/network. Remember ${marker}. Reply with only ${marker}.`, randomUUID());
    if (options.agent === "codex") initial = { ...initial, args: ["exec", "--json", "--skip-git-repo-check", ...initial.args.slice(1)] };
    result.inferenceCalls++;
    const first = await invoke(initial, options.timeoutMs); result.initial = { ...first, stdout: undefined, ...streamEvidence(first.stdout, options.agent) };
    if (first.code !== 0 || first.timedOut || first.overflow || !result.initial.session || !result.initial.messages.some(m => m.trim() === marker)) throw Error(`Initial probe failed: ${first.stderr || first.error || result.initial.messages.join("; ") || "no successful token/session evidence"}`);
    await preflight(subject, cwd);
    const resume = boundedResume(adapter, settings, cwd, join(cwd, ".git"), result.initial.session, "Reply with only the token from my previous message. Do not use tools or access files/network.");
    if (options.agent === "codex") resume.args.splice(3, 0, "--skip-git-repo-check");
    result.inferenceCalls++;
    const second = await invoke(resume, options.timeoutMs); result.resume = { ...second, stdout: undefined, ...streamEvidence(second.stdout, options.agent) };
    if (second.code !== 0 || second.timedOut || second.overflow || result.resume.session !== result.initial.session || !result.resume.messages.some(m => m.trim() === marker)) throw Error(`Resume probe failed: ${second.stderr || second.error || "no exact-session token evidence"}`);
    result.status = first.rootGone && second.rootGone ? "PASS" : "BLOCKED";
  } catch (e) { result.reason = sanitize(e.message); }
  writeFileSync(join(root, "result.json"), JSON.stringify(result, null, 2) + "\n");
  return result;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await runPolicyProbe(parsePolicyArgs(process.argv.slice(2))); console.log(JSON.stringify(result, null, 2)); process.exitCode = result.status === "PASS" ? 0 : 1;
}
