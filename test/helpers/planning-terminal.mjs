import React from "react";
import { render } from "ink";
import { PassThrough, Writable } from "node:stream";
import assert from "node:assert/strict";
export async function planningTerminal(t, Component, props, columns = 140) {
  const stdin = new PassThrough(); stdin.isTTY = true; stdin.setRawMode = () => stdin;
  let output = ""; const stdout = new Writable({ write(chunk, _, done) { output += chunk; done(); } }); stdout.columns = columns; stdout.rows = 24; stdout.isTTY = true;
  const app = render(React.createElement(Component, props), { stdin, stdout, stderr: stdout, exitOnCtrlC: false, patchConsole: false });
  t.after(() => { app.unmount(); app.cleanup(); stdin.destroy(); });
  const flush = async () => { await new Promise(resolve => setTimeout(resolve, 30)); await app.waitUntilRenderFlush(); };
  const key = async value => { stdin.write(value); await flush(); };
  const frame = () => { const clean = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ""); return clean.slice(clean.lastIndexOf("┌")); };
  const wait = async predicate => {
    const attempts = process.platform === "win32" ? 1000 : 300;
    for (let i = 0; i < attempts; i++) {
      if (predicate()) return;
      await flush();
    }
    assert.fail(`Timed out: ${frame()}`);
  };
  const choose = async pattern => { await key("g"); for (let i = 0; i < 180; i++) { const selected = frame().split("\n").find(line => /│> |│ > /.test(line)); if (selected && pattern.test(selected)) { await key("\r"); return; } await key("\x1b[B"); } assert.fail(`Cannot choose ${pattern}: ${frame()}`); };
  await flush(); return { app, key, frame, choose, flush, wait, output: () => output, rerender: async next => { app.rerender(React.createElement(Component, next)); await flush(); } };
}
