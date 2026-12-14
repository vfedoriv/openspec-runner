import { parentPort, workerData } from "node:worker_threads";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
const child = spawn(workerData.executable, ["-NoProfile", "-NonInteractive", "-File", fileURLToPath(new URL("./windows-helper.ps1", import.meta.url))], { env: workerData.env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
let pending;
function finish(result) {
  if (!pending) return;
  const header = new Int32Array(pending, 0, 2);
  let bytes = Buffer.from(JSON.stringify(result));
  if (bytes.length > pending.byteLength - 8) bytes = Buffer.from(JSON.stringify({ ok: false, error: "Windows helper response too large" }));
  Buffer.from(pending, 8, bytes.length).set(bytes);
  header[1] = bytes.length;
  Atomics.store(header, 0, 1); Atomics.notify(header, 0);
  pending = undefined;
}
let failure;
child.on("error", error => { failure = error.message; finish({ ok: false, error: failure }); });
child.on("exit", () => { failure = "Windows helper exited"; finish({ ok: false, error: failure }); });
child.stderr.on("data", () => {});
child.stdin.on("error", error => { failure = error.message; finish({ ok: false, error: failure }); });
createInterface({ input: child.stdout }).on("line", line => {
  try { finish(JSON.parse(line)); } catch { finish({ ok: false, error: "Invalid Windows helper response" }); }
});
parentPort.on("message", ({ request, buffer }) => {
  pending = buffer;
  if (failure) finish({ ok: false, error: failure });
  else child.stdin.write(JSON.stringify(request) + "\n");
});
process.on("exit", () => child.kill());
