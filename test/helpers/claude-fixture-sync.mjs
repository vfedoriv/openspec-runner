import { lstatSync, watch } from "node:fs";
import { dirname } from "node:path";
import { samePath } from "../../dist/platform-paths.js";

// Only the synthetic provider uses this acknowledgment. Reserved session intent
// cannot stand in for the supervisor's durable stream observation.
export function waitForClaudeObservation({ read, lockPath, attemptId, session, role, task, cwd, workerPid, timeoutMs = 3000 }) {
  return new Promise((resolve, reject) => {
    let watcher, timer, settled = false, workerToken, last;
    const finish = error => {
      if (settled) return;
      settled = true; watcher?.close(); clearTimeout(timer);
      error ? reject(error) : resolve();
    };
    const diagnostic = reason => new Error(`Claude fixture observation ${reason}: ${JSON.stringify({ attemptId, session, role, task, workerPid, lockPath, last })}`);
    const check = () => {
      if (settled) return;
      try {
        const entry = read();
        const locked = !!lstatSync(lockPath, { throwIfNoEntry: false });
        last = entry && { id: entry.id, agent: entry.agent, role: entry.role, task: entry.task, phase: entry.phase,
          expectedSession: entry.expectedSession, observedSession: entry.observedSession, identityConfirmed: entry.identityConfirmed,
          worker: entry.worker, path: entry.path, locked };
        if (!entry || entry.id !== attemptId || entry.agent !== "claude" || entry.role !== role || entry.task !== task ||
            !samePath(entry.path, cwd) || entry.expectedSession !== session || !["manual", "launching"].includes(entry.phase) ||
            entry.worker?.pid !== workerPid || !entry.worker.token || entry.worker.exitedAt ||
            workerToken !== undefined && entry.worker.token !== workerToken ||
            entry.observedSession !== undefined && entry.observedSession !== session)
          return finish(diagnostic("binding mismatch"));
        workerToken ??= entry.worker.token;
        if (entry.observedSession === session && entry.identityConfirmed === true && !locked) finish();
      } catch (error) { finish(diagnostic(`read failed (${error.message})`)); }
    };
    try {
      // Watch before checking so a publication/release between those operations
      // cannot be missed. No polling sleep or retry of begin is involved.
      watcher = watch(dirname(lockPath), { persistent: false }, check);
      watcher.on("error", error => finish(diagnostic(`watch failed (${error.message})`)));
      timer = setTimeout(() => finish(diagnostic("deadline expired")), timeoutMs);
      check();
    } catch (error) { finish(diagnostic(`watch failed (${error.message})`)); }
  });
}
