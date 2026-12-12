import { Worker } from "node:worker_threads";
import { resolveCommand } from "./platform-command.js";

let worker: Worker | undefined;
/** Reuse the interpreter, never a request's security observations. */
export function windowsHelper<T>(request: object, timeoutMs = 60000): T {
  if (!worker) {
    const invocation = resolveCommand({ executable: "pwsh.exe", args: [], cwd: process.cwd() });
    worker = new Worker(new URL("../bin/windows-helper-worker.mjs", import.meta.url), { execArgv: [], workerData: { executable: invocation.executable, env: invocation.env } });
    worker.on("error", () => { worker = undefined; });
    worker.unref();
  }
  const current = worker;
  const buffer = new SharedArrayBuffer(16 * 1024 * 1024 + 8);
  const header = new Int32Array(buffer, 0, 2);
  current.postMessage({ request, buffer });
  if (Atomics.wait(header, 0, 0, timeoutMs) === "timed-out") {
    void current.terminate(); worker = undefined;
    throw new Error("Windows helper request timed out");
  }
  const result = JSON.parse(Buffer.from(buffer, 8, header[1]).toString("utf8"));
  if (!result.ok) throw new Error(result.error);
  return result.value as T;
}
