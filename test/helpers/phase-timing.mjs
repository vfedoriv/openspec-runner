import { appendFileSync } from "node:fs";

export function phaseTiming(label) {
  const file = process.env.OPENSPEC_TEST_PHASE_LOG;
  let started = performance.now();
  return phase => {
    if (!file) return;
    const ended = performance.now();
    appendFileSync(file, JSON.stringify({ label, phase, milliseconds: ended - started, pid: process.pid }) + "\n");
    started = ended;
  };
}
