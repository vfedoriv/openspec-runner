import test from "node:test";
import assert from "node:assert/strict";
test("machine connection forms use typed consent fields and fresh confirmation flow", async () => {
  const forms = await import("../dist/dashboard-connections.js");
  assert.deepEqual(forms.connectionFormOperation("setup", { id: "team", path: "/new", remote: "", consent: false }), { kind: "setup", id: "team", path: "/new", initGit: false });
  assert.deepEqual(forms.connectionFormOperation("default-store", { id: "", path: "", remote: "", consent: false }), { kind: "default-store", id: null });
  assert.deepEqual(forms.connectionFormOperation("register", { id: "team", path: "/existing", remote: "", consent: true }), { kind: "register", id: "team", path: "/existing", createMetadata: true });
});
test("machine panel sends typed preview and exact token only after Enter confirmation", async t => {
  const React = await import("react"), { render } = await import("ink"), { PassThrough, Writable } = await import("node:stream");
  const { DashboardConnectionsPanel } = await import("../dist/dashboard-connections.js");
  const stdin = new PassThrough(); stdin.isTTY = true; stdin.setRawMode = () => stdin;
  let output = ""; const stdout = new Writable({ write(chunk, _, done) { output += chunk; done(); } }); stdout.columns = 40; stdout.rows = 10; stdout.isTTY = true;
  const calls = []; const state = { stores: [], config: {}, doctor: {}, status: [] };
  const runConnections = async (root, signal, operation, confirmation) => { calls.push({ operation, confirmation }); return operation ? { operation, token: "fresh-token", command: ["openspec", "store", "register"], effects: ["Metadata creation consent false"], applied: !!confirmation, after: state } : state; };
  const app = render(React.createElement(DashboardConnectionsPanel, { framed: true, root: "/outside-git", signal: new AbortController().signal, onClose() {}, onSaved() {}, runConnections }), { stdin, stdout, stderr: stdout, exitOnCtrlC: false }); t.after(() => app.unmount());
  const pause = () => new Promise(resolve => setTimeout(resolve, 40)); await pause();
  stdin.write("p"); await pause(); assert.equal(calls.length, 2); assert.equal(calls[1].operation.kind, "register"); assert.equal(calls[1].operation.createMetadata, false); assert.equal(calls[1].confirmation, undefined);
  stdin.write("\r"); await pause(); assert.equal(calls[2].confirmation, "fresh-token"); assert.deepEqual(calls[2].operation, calls[1].operation); assert.match(output, /THIS MACHINE/); assert.match(output, /\[Store\]/);
  const clean = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ""); const frame = clean.slice(clean.lastIndexOf("┌")).split("\n").filter(line => /^[│┌└├]/u.test(line));
  assert.equal(frame.length, 9); for (const line of frame) assert.equal([...line].length, 40);
});
test("machine panel discards old connection preview on root switch", async t => {
  const React = await import("react"), { render } = await import("ink"), { PassThrough, Writable } = await import("node:stream");
  const { DashboardConnectionsPanel } = await import("../dist/dashboard-connections.js");
  const stdin = new PassThrough(); stdin.isTTY = true; stdin.setRawMode = () => stdin;
  const stdout = new Writable({ write(_, __, done) { done(); } }); stdout.columns = 90; stdout.rows = 20; stdout.isTTY = true;
  const calls = [], state = { stores: [], config: {}, doctor: {} };
  const runConnections = async (root, signal, operation, confirmation) => { calls.push({root,operation,confirmation}); return operation ? { token: "old-token", command: [], effects: [] } : state; };
  const props = { root: "/old", signal: new AbortController().signal, onClose() {}, onSaved() {}, runConnections };
  const app = render(React.createElement(DashboardConnectionsPanel, props), { stdin, stdout, stderr: stdout, exitOnCtrlC: false }); t.after(() => app.unmount());
  const pause = () => new Promise(resolve => setTimeout(resolve, 45)); await pause(); stdin.write("p"); await pause();
  app.rerender(React.createElement(DashboardConnectionsPanel, { ...props, root: "/new" })); await pause();
  stdin.write("\r"); await pause();
  assert.equal(calls.filter(call => call.confirmation).length, 0);
});
const settings = await import("../dist/dashboard-settings.js").catch(() => ({}));
test("runner form descriptors preserve v1 model and reject invalid integers", () => {
  assert.equal(typeof settings.runnerSettingsFields, "function");
  const fields = settings.runnerSettingsFields({ version: 1, defaultModel: "session" });
  assert.deepEqual(fields.find(f => f.label === "Default model").path, ["defaultModel"]);
  assert.throws(() => settings.parseSettingsField(fields.find(f => f.path[0] === "maxParallel"), "1.5"), /integer/);
  assert.throws(() => settings.parseSettingsField(fields.find(f => f.path[0] === "maxParallel"), "0"), /at least/);
});
test("runner typed drafts retain literal argv and restore default without mutating source", () => {
  assert.equal(typeof settings.settingsDraftPatch, "function");
  const draft = { setup: { path: ["setup"], value: [["node", "a b", "$(touch owned); &"]] }, maxParallel: { path: ["maxParallel"], remove: true } };
  assert.deepEqual(settings.settingsDraftPatch(draft).changes, Object.values(draft));
  assert.equal(settings.settingsPreviewConfirmable({ changes: [], impacts: [] }), false);
  assert.equal(settings.settingsPreviewConfirmable({ changes: [{}], impacts: [{ blockers: [] }], nextSteps: ["warning"] }), true);
  assert.equal(settings.settingsPreviewConfirmable({ changes: [{}], impacts: [{ blockers: ["active"] }] }), false);
});
test("runner forms expose supported policy fields and disable ineffective Codex policy", () => {
  assert.equal(typeof settings.runnerSettingsFields, "function");
  const fields = settings.runnerSettingsFields({ version: 2, agents: { codex: { defaultModel: "session" }, claude: { defaultModel: "sonnet" }, copilot: { defaultModel: "gpt" }, "copilot-vscode": { defaultModel: "gpt" } } });
  assert.match(fields.find(f => f.path.join(".") === "agents.codex.allowedTools").reason, /ineffective/);
  assert.equal(fields.find(f => f.path.join(".") === "agents.claude.allowedTools").type, "list");
  assert.equal(fields.find(f => f.path.join(".") === "agents.copilot.options.startupTimeoutMs").type, "integer");
});
test("settings catalog cache keys include explicit Store and component scope", async () => {
  const { settingsCatalogKey } = await import("../dist/dashboard-catalog.js");
  assert.equal(typeof settingsCatalogKey, "function");
  assert.notEqual(settingsCatalogKey("/code", "codex", { storeRoot: "/store", componentId: "a" }), settingsCatalogKey("/code", "codex", { storeRoot: "/store", componentId: "b" }));
});

test("settings panel keyboard previews exact drafts, keeps refresh drafts, and confirms server token", async t => {
  const React = await import("react");
  const { render } = await import("ink");
  const { PassThrough, Writable } = await import("node:stream");
  assert.equal(typeof settings.DashboardSettingsPanel, "function");
  const stdin = new PassThrough(); stdin.isTTY = true; stdin.setRawMode = () => stdin;
  let output = ""; const stdout = new Writable({ write(chunk, _, done) { output += chunk; done(); } }); stdout.columns = 60; stdout.rows = 12; stdout.isTTY = true;
  const target = { id: "runner:shared", kind: "runner", path: "/store/openspec/runner.yaml", selection: { storeRoot: "/store" }, editable: true };
  const snapshot = { version: 1, repository: { root: process.cwd() }, settings: { targets: [target], errors: [], stale: false }, storeContext: { store: "/store" }, features: [], tasks: [], sessions: [], assignments: [], sources: {}, attention: [], errors: [] };
  const calls = []; let saved = 0;
  const runAction = async request => {
    calls.push(request);
    if (request.input.settings.operation === "read") return { text: "", settingsDocument: { target, explicit: { version: 1, defaultModel: "session", maxParallel: 4 }, effective: { maxParallel: 4, defaultModel: "session" }, errors: [] } };
    return { text: "", settingsPreview: { target, token: "server-token", diff: "- maxParallel: 4\n+ maxParallel: 7", changes: request.input.settings.patch.changes, impacts: [{ featureId: "feature-a", change: "change", blockers: [], requiresCommit: true, requiresReapproval: true }], nextSteps: ["checks/setup mismatch warning"], applied: request.input.settings.operation === "apply" } };
  };
  const lifetime = new AbortController();
  const props = { snapshot, runAction, signal: lifetime.signal, onClose() {}, onSaved() { saved++; } };
  const instance = render(React.createElement(settings.DashboardSettingsPanel, props), { stdin, stdout, stderr: stdout, interactive: true, exitOnCtrlC: false, patchConsole: false });
  t.after(() => { lifetime.abort(); instance.unmount(); instance.cleanup(); stdin.destroy(); });
  const flush = async () => { await new Promise(resolve => setTimeout(resolve, 45)); await instance.waitUntilRenderFlush(); };
  const key = async value => { stdin.write(value); await flush(); };
  await flush(); await key("\r"); await key("\u001b[B"); await key("\r"); await key("\u007f"); await key("7"); await key("\r");
  instance.rerender(React.createElement(settings.DashboardSettingsPanel, { ...props, snapshot: structuredClone(snapshot) })); await flush();
  await key("p"); assert.deepEqual(calls.at(-1).input.settings.patch, { changes: [{ path: ["maxParallel"], value: 7 }] });
  assert.match(output, /feature-a/); assert.match(output, /maxParallel: 7/);
  await key("\r"); assert.equal(calls.find(call => call.input.settings.operation === "apply").confirmation, "server-token"); assert.equal(saved, 1);
});

test("runner forms disable unsupported Copilot policy and editor tools", () => {
  const fields = settings.runnerSettingsFields({ version: 2, agents: { copilot: { defaultModel: "gpt" }, "copilot-vscode": { defaultModel: "gpt" } } });
  assert.match(fields.find(f => f.path.join(".") === "agents.copilot.permissionMode").reason, /unsupported/);
  assert.match(fields.find(f => f.path.join(".") === "agents.copilot-vscode.options.allowedTools").reason, /editor/);
  assert.equal(fields.find(f => f.path.join(".") === "agents.copilot.options.startupTimeoutMs").min, 1000);
});

async function panelHarness(t, options = {}) {
  const React = await import("react"), { render } = await import("ink"), { PassThrough, Writable } = await import("node:stream");
  const stdin = new PassThrough(); stdin.isTTY = true; stdin.setRawMode = () => stdin;
  let output = ""; const stdout = new Writable({ write(chunk, _, done) { output += chunk; done(); } }); stdout.columns = options.columns ?? 65; stdout.rows = options.rows ?? 14; stdout.isTTY = true;
  const targets = options.targets ?? ["shared", "api"].map(id => ({ id, kind: "runner", path: `/store/${id}/runner.yaml`, selection: { storeRoot: "/store", ...(id === "api" ? { componentId: id } : {}) }, editable: true }));
  let snapshot = { repository: { root: process.cwd() }, settings: { targets, errors: [], stale: false }, storeContext: options.noStoreContext ? undefined : { store: "/store" }, features: [], tasks: [], sessions: [], assignments: [], sources: {}, attention: [], errors: [] };
  const calls = [], catalogs = [];
  const runAction = async request => {
    calls.push(request); const { operation, patch, targetId } = request.input.settings, target = targets.find(item => item.id === targetId);
    if (options.runAction) { const result = await options.runAction(request); if (result) return result; }
    if (operation === "read") return { text: "", settingsDocument: { target, explicit: { version: 1, defaultModel: "saved-model", maxParallel: 4, worktrees: "auto", setup: [] }, effective: { defaultModel: "saved-model", maxParallel: 4, worktrees: "auto", setup: [] }, errors: [] } };
    return { text: "", settingsPreview: { target, token: `token-${targetId}`, diff: "- before\n+ after", changes: patch.changes, impacts: [], nextSteps: [] } };
  };
  const readCatalog = async (root, harness, signal, selection) => { catalogs.push(selection); if (options.readCatalog) return options.readCatalog(root, harness, signal, selection); return { harness, status: "partial", entries: [{ selector: `model-${selection.componentId ?? "shared"}`, source: "saved" }] }; };
  const lifetime = new AbortController(); const props = { framed: options.framed, snapshot, runAction, readCatalog, signal: lifetime.signal, onClose() {}, onSaved() {} };
  const instance = render(React.createElement(settings.DashboardSettingsPanel, props), { stdin, stdout, stderr: stdout, interactive: true, exitOnCtrlC: false, patchConsole: false });
  t.after(() => { lifetime.abort(); instance.unmount(); instance.cleanup(); stdin.destroy(); });
  const flush = async () => { await new Promise(resolve => setTimeout(resolve, 30)); await instance.waitUntilRenderFlush(); };
  const key = async value => { output = ""; stdin.write(value); await flush(); };
  await flush();
  return { calls, catalogs, key, flush, get output() { return output; }, async field(index) { for (let i = 0; i < index; i++) await key("\u001b[B"); }, async refresh(update = {}) { snapshot = { ...structuredClone(snapshot), ...update }; instance.rerender(React.createElement(settings.DashboardSettingsPanel, { ...props, snapshot })); await flush(); } };
}

test("settings keyboard validates integers, restores defaults, and cancels preview without saving", async t => {
  const ui = await panelHarness(t); await ui.key("\r"); await ui.field(1); await ui.key("\r"); await ui.key("\u007f"); await ui.key("0"); await ui.key("\r");
  assert.match(ui.output, /at least 1/); assert.match(ui.output, /Value: 0/);
  await ui.key("\u001b"); await ui.key("d"); await ui.key("p");
  assert.deepEqual(ui.calls.at(-1).input.settings.patch.changes, [{ path: ["maxParallel"], remove: true }]);
  await ui.key("\u001b"); assert.match(ui.output, /restore default/); assert.equal(ui.calls.filter(call => call.input.settings.operation === "apply").length, 0);
});
test("settings keyboard enum and argv command cells preserve literal arguments", async t => {
  const ui = await panelHarness(t); await ui.key("\r"); await ui.field(2); await ui.key("\r"); await ui.key("\u001b[B"); await ui.key("\r");
  await ui.field(3); await ui.key("\r"); await ui.key("n"); await ui.key("\r"); await ui.key("node"); await ui.key("\r"); await ui.key("a"); await ui.key("\r"); await ui.key("a b; $(echo x) &"); await ui.key("\r"); await ui.key("s"); await ui.key("p");
  assert.deepEqual(ui.calls.at(-1).input.settings.patch.changes, [{ path: ["worktrees"], value: "git" }, { path: ["setup"], value: [["node", "a b; $(echo x) &"]] }]);
});
test("settings explicit scope catalogs and drafts never cross component boundaries", async t => {
  const ui = await panelHarness(t); await ui.key("\r"); await ui.key("\r"); await ui.key("\u007f"); await ui.key("-draft"); await ui.key("\r");
  await ui.key("\u001b"); await ui.key("\u001b[B"); await ui.key("\r"); await ui.key("\r"); assert.equal(ui.catalogs.at(-1).componentId, "api");
  await ui.key("\u001b"); await ui.key("p"); assert.match(ui.output, /No draft changes/);
  await ui.key("\u001b"); await ui.key("\u001b[A"); await ui.key("\r"); await ui.key("p");
  assert.equal(ui.calls.at(-1).input.settings.targetId, "shared"); assert.match(ui.calls.at(-1).input.settings.patch.changes[0].value, /-draft/);
  assert.equal(ui.catalogs[0].componentId, undefined);
});
test("settings apply failure keeps draft and requires a new preview", async t => {
  const ui = await panelHarness(t, { runAction(request) { if (request.input.settings.operation === "apply") throw new Error("stale token; preview again"); } });
  await ui.key("\r"); await ui.field(1); await ui.key("d"); await ui.key("p"); await ui.key("\r");
  assert.match(ui.output, /stale token/); assert.match(ui.output, /restore default/);
  await ui.key("\r"); assert.equal(ui.calls.filter(call => call.input.settings.operation === "apply").length, 1);
  await ui.key("\u001b"); await ui.key("p"); assert.equal(ui.calls.at(-1).input.settings.operation, "preview");
});
test("settings no-op preview cannot confirm and stale refresh disables confirmation", async t => {
  const ui = await panelHarness(t, { runAction(request) { if (request.input.settings.operation === "preview") return { text: "", settingsPreview: { target: { path: "/store/runner.yaml" }, token: "no-op", changes: [], diff: "", impacts: [], nextSteps: [] } }; } });
  await ui.key("\r"); await ui.key("d"); await ui.key("p"); assert.match(ui.output, /No changes/); await ui.key("\r"); assert.equal(ui.calls.filter(call => call.input.settings.operation === "apply").length, 0);
  await ui.refresh({ settings: { targets: [{ id: "shared", kind: "runner", path: "/store/shared/runner.yaml", selection: { storeRoot: "/store" }, editable: true }], stale: true, errors: [] } });
  await ui.key("\r"); assert.equal(ui.calls.filter(call => call.input.settings.operation === "apply").length, 0);
});

test("settings tool lists stage ordered items separately from command argv", async t => {
  const ui = await panelHarness(t, { runAction(request) {
    if (request.input.settings.operation === "read") return { text: "", settingsDocument: { explicit: { version: 2, defaultAgent: "claude", agents: { codex: { defaultModel: "session" }, claude: { defaultModel: "sonnet", allowedTools: ["Read"] } } }, effective: {}, errors: [] } };
  } });
  await ui.key("\r"); await ui.field(14); await ui.key("\r"); await ui.key("n"); await ui.key("\r"); await ui.key("Bash(git status)"); await ui.key("\r"); await ui.key("s"); await ui.key("p");
  assert.deepEqual(ui.calls.at(-1).input.settings.patch.changes, [{ path: ["agents", "claude", "allowedTools"], value: ["Read", "Bash(git status)"] }]);
});
test("settings small-terminal preview stays scrollable and shows pinned evidence as read-only", async t => {
  const ui = await panelHarness(t, { columns: 40, rows: 10 });
  await ui.refresh({ features: [{ id: "feature-pinned", state: { approval: { token: "approval-old", implementation: { model: "pinned-model" } } } }] });
  await ui.key("i"); assert.match(ui.output, /read-only/); await ui.key("\u001b[B"); assert.match(ui.output, /feature-pinned/); await ui.key("\u001b");
  await ui.key("\r"); await ui.key("d"); await ui.key("p"); assert.match(ui.output, /before/); await ui.key("\u001b[B"); await ui.key("\u001b"); assert.match(ui.output, /restore default/);
});

test("settings cancelled old-scope reads cannot overwrite a new component document", async t => {
  let release, first = true;
  const ui = await panelHarness(t, { runAction(request) {
    if (request.input.settings.operation !== "read") return;
    if (first) { first = false; return new Promise(resolve => { release = resolve; }); }
    return { text: "", settingsDocument: { explicit: { version: 1, defaultModel: "component-model" }, effective: {}, errors: [] } };
  } });
  await ui.key("\r"); await ui.key("\u001b"); await ui.key("\u001b[B"); await ui.key("\r");
  release({ text: "", settingsDocument: { explicit: { version: 1, defaultModel: "wrong-old-model" }, effective: {}, errors: [] } }); await ui.flush();
  await ui.key("\r"); assert.match(ui.output, /Value: component-model/); assert.doesNotMatch(ui.output, /wrong-old-model/);
});

test("settings stale inventory refresh blocks a nonempty preview confirmation", async t => {
  const ui = await panelHarness(t); await ui.key("\r"); await ui.key("d"); await ui.key("p");
  await ui.refresh({ settings: { targets: [{ id: "shared", kind: "runner", path: "/store/shared/runner.yaml", selection: { storeRoot: "/store" }, editable: true }], stale: true, errors: [] } });
  assert.match(ui.output, /Stale settings/); await ui.key("\r"); assert.equal(ui.calls.filter(call => call.input.settings.operation === "apply").length, 0);
});


test("settings failed reads keep runner fields disabled until a document is loaded", async t => {
  const ui = await panelHarness(t, { runAction(request) { if (request.input.settings.operation === "read") throw new Error("Read unavailable"); } });
  await ui.key("\r"); await ui.key("d"); await ui.key("p");
  assert.equal(ui.calls.filter(call => call.input.settings.operation === "preview").length, 0);
});


test("settings short-terminal model picker keeps the selected catalog result visible beyond its viewport", async t => {
  const entries = Array.from({ length: 12 }, (_, index) => ({ selector: `model-${String(index).padStart(2, "0")}`, label: `Choice ${index}`, source: "saved" }));
  const ui = await panelHarness(t, { columns: 40, rows: 10, readCatalog: async () => ({ harness: "codex", status: "partial", entries }) });
  await ui.key("\r"); await ui.key("\r");
  for (let index = 0; index < "saved-model".length; index++) await ui.key("\u007f");
  for (let index = 0; index < 9; index++) await ui.key("\u001b[B");
  assert.match(ui.output, /> model-08/); assert.match(ui.output, /Choice 8/);
  await ui.key("\r"); await ui.key("p");
  assert.deepEqual(ui.calls.at(-1).input.settings.patch.changes, [{ path: ["defaultModel"], value: "model-08" }]);
});
test("settings short-terminal unavailable catalog keeps saved selector fallback visible and stageable", async t => {
  const ui = await panelHarness(t, { columns: 40, rows: 10, readCatalog: async () => ({ harness: "codex", status: "unavailable", entries: [] }) });
  await ui.key("\r"); await ui.key("\r"); await ui.key("\u001b[B");
  assert.match(ui.output, /> saved-model/); assert.match(ui.output, /Catalog unavailable/);
  await ui.key("\r"); await ui.key("p");
  assert.deepEqual(ui.calls.at(-1).input.settings.patch.changes, [{ path: ["defaultModel"], value: "saved-model" }]);
});

test("settings removed override shows current effective value and reopens an empty explicit editor", async t => {
  const ui = await panelHarness(t, { runAction(request) {
    if (request.input.settings.operation === "read") return { text: "", settingsDocument: { explicit: { version: 1, maxParallel: 7 }, effective: { maxParallel: 7 }, errors: [] } };
  } });
  await ui.key("\r"); await ui.field(1); await ui.key("d");
  assert.match(ui.output, /current effective 7/);
  await ui.key("\r"); assert.match(ui.output, /Value:/); assert.doesNotMatch(ui.output, /Value: 7/); assert.match(ui.output, /explicit override/);
});

test("OpenSpec form has typed multiline, lists, references and inspect-only pointer", () => {
  assert.equal(typeof settings.openSpecSettingsFields, "function");
  const fields = settings.openSpecSettingsFields({ rules: { custom: [] }, store: "fallback" }, ["spec-driven"]);
  assert.equal(fields.find(f => f.path[0] === "context").type, "multiline");
  assert.equal(fields.find(f => f.path[0] === "references").type, "references");
  assert.ok(fields.find(f => f.path[0] === "store").reason);
  assert.equal(settings.parseSettingsField(fields.find(f => f.path.join(".") === "githubCopilot.cloudAgent"), "false"), false);
  assert.equal(settings.parseSettingsField(fields.find(f => f.path[0] === "context"), "a\n\u001b[31mb"), "a\n\u001b[31mb");
});

test("OpenSpec multiline paste preserves newlines with cursor insertion and scroll at 40x10", async t => {
  const target = { id: "upstream", kind: "openspec", path: "/store/openspec/config.yaml", selection: { storeRoot: "/store" }, editable: true };
  const ui = await panelHarness(t, { columns: 40, rows: 10, targets: [target], runAction: async request => {
    if (request.input.settings.operation !== "read") return;
    return { text: "", settingsDocument: { target, explicit: { schema: "spec-driven", context: "first" }, effective: {}, errors: [], capabilities: { schemas: ["spec-driven"], reasons: [] } } };
  } });
  await ui.key("\r"); await ui.field(1); await ui.key("\r");
  await ui.key("\u001b[200~\nsecond\nthird\nfourth\nfifth\nlast\u001b[201~");
  assert.match(ui.output, /last/);
  await ui.key("\u001b[D"); await ui.key("X"); await ui.key("\u0013"); await ui.key("p");
  assert.deepEqual(ui.calls.at(-1).input.settings.patch.changes, [{ path: ["context"], value: "first\nsecond\nthird\nfourth\nfifth\nlasXt" }]);
});
test("OpenSpec reference rows stage IDs and optional remote maps without JSON editing", async t => {
  const target = { id: "upstream", kind: "openspec", path: "/store/openspec/config.yaml", selection: { storeRoot: "/store" }, editable: true };
  const ui = await panelHarness(t, { targets: [target], runAction: async request => request.input.settings.operation === "read" ? { text: "", settingsDocument: { target, explicit: { schema: "spec-driven", references: ["one", { id: "two", remote: "old" }] }, effective: {}, errors: [], capabilities: { schemas: ["spec-driven"], reasons: [] } } } : undefined });
  await ui.key("\r"); await ui.field(8); await ui.key("\r"); await ui.key("\u001b[B"); await ui.key("\u001b[C"); await ui.key("\r");
  await ui.key("\u007f"); await ui.key("\u007f"); await ui.key("\u007f"); await ui.key("https://new.example"); await ui.key("\r"); await ui.key("s"); await ui.key("p");
  assert.deepEqual(ui.calls.at(-1).input.settings.patch.changes, [{ path: ["references"], value: ["one", { id: "two", remote: "https://new.example" }] }]);
});
test("configured supplement panel stages text without removing required source", async t => {
  const target = { id: "supplement", kind: "planning-rules", path: "/store/rules.md", selection: { storeRoot: "/store", agent: "codex" }, editable: true };
  const ui = await panelHarness(t, { targets: [target], runAction: async request => request.input.settings.operation === "read" ? { text: "", settingsDocument: { target, explicit: "old\n", effective: "old\n", errors: [] } } : undefined });
  await ui.key("\r"); await ui.key("d"); assert.match(ui.output, /Required field/); await ui.key("\r"); await ui.key("\u001b[200~new\n\u001b[201~"); await ui.key("\u0013"); await ui.key("p");
  assert.deepEqual(ui.calls.at(-1).input.settings.patch.changes, [{ path: ["content"], value: "old\nnew\n" }]);
});
for (const framed of [false, true]) for (const kind of ["openspec", "planning-rules"]) test(`${framed ? "framed " : ""}${kind} short-terminal preview scroll reveals complete old/new long-text suffix and confirms exact draft`, async t => {
  const target = { id: kind, kind, path: `/store/${kind}.yaml`, selection: { storeRoot: "/store", ...(kind === "planning-rules" ? { agent: "codex" } : {}) }, editable: true };
  const old = "界🙂".repeat(35) + "a".repeat(100) + "\nIMPORTANT OLDEND", next = old.slice(0, -6) + "NEWEND";
  const path = [kind === "openspec" ? "context" : "content"];
  const diff = kind === "openspec" ? (await import("../dist/openspec-settings.js")).openSpecSettingsPatch(Buffer.from(JSON.stringify({ schema: "spec-driven", context: old })), { changes: [{ path, value: next }] }, { schemas: ["spec-driven"], reasons: [] }).diff : `- content: ${JSON.stringify(old)}\n+ content: ${JSON.stringify(next)}`;
  const ui = await panelHarness(t, { framed, columns: 40, rows: 10, targets: [target], runAction: async request => {
    const operation = request.input.settings.operation;
    if (operation === "read") return { text: "", settingsDocument: { target, explicit: kind === "openspec" ? { schema: "spec-driven", context: old } : old, effective: {}, errors: [], capabilities: { schemas: ["spec-driven"], reasons: [] } } };
    return { text: "", settingsPreview: { target, token: "complete-preview-token", diff, changes: request.input.settings.patch.changes, impacts: [], nextSteps: [] } };
  } });
  await ui.key("\r"); if (kind === "openspec") await ui.field(1); await ui.key("\r");
  for (let i = 0; i < 6; i++) await ui.key("\u007f"); await ui.key("NEWEND"); await ui.key("\u0013"); await ui.key("p");
  let seen = ui.output;
  for (let i = 0; i < 28; i++) { await ui.key("\u001b[B"); seen += ui.output; }
  assert.match(seen, /OLDEND/); assert.match(seen, /NEWEND/);
  await ui.key("\r");
  const apply = ui.calls.find(call => call.input.settings.operation === "apply");
  assert.equal(apply.confirmation, "complete-preview-token"); assert.deepEqual(apply.input.settings.patch, { changes: [{ path, value: next }] });
});
test("runner enum and command previews use complete display-width wrapping", async t => {
  const { runnerSettingsPatch } = await import("../dist/settings-document.js");
  const { wrapDashboardText } = await import("../dist/dashboard-layout.js");
  const { default: stringWidth } = await import("string-width");
  const explicit = { version: 1, cleanup: "manual", setup: [["node", "界🙂".repeat(30) + "OLDEND"]] };
  const edits = [{ path: ["cleanup"], value: "automatic" }, { path: ["setup"], value: [["node", "界🙂".repeat(30) + "NEWEND"]] }];
  const preview = runnerSettingsPatch(Buffer.from(JSON.stringify(explicit)), { changes: edits });
  for (const line of preview.diff.split("\n")) {
    const wrapped = wrapDashboardText(line, 39);
    assert.equal(wrapped.join(""), line); assert.ok(wrapped.every(row => stringWidth(row) <= 39));
  }
  assert.match(preview.diff, /- cleanup: "manual"\n\+ cleanup: "automatic"/);
  assert.match(preview.diff, /OLDEND/); assert.match(preview.diff, /NEWEND/);
});


test("execution forms stage dependency IDs, explicit parallel false, harness and restore default through keyboard", async t => {
  const target = { id: "execution", kind: "execution", path: "/store/openspec/changes/demo/execution.yaml", selection: { storeRoot: "/store", change: "demo" }, editable: true };
  const explicit = { version: 2, tasks: { "1.1": {}, "1.2": {} } };
  const ui = await panelHarness(t, { targets: [target], runAction: async request => request.input.settings.operation === "read" ? { text: "", settingsDocument: { target, explicit, effective: { ...explicit, agent: "codex" }, errors: [] } } : undefined });
  await ui.key("\r"); await ui.key("\r"); await ui.key("\u001b[B"); await ui.key("\r");
  await ui.key("d");
  await ui.field(7); await ui.key("\r"); await ui.key("n"); await ui.key("\r"); await ui.key("1.1"); await ui.key("\r"); await ui.key("s");
  await ui.key("\u001b[B"); await ui.key("\r"); await ui.key("\u001b[B"); await ui.key("\r"); await ui.key("p");
  assert.deepEqual(ui.calls.at(-1).input.settings.patch.changes, [
    { path: ["agent"], remove: true }, { path: ["tasks", "1.2", "dependsOn"], value: ["1.1"] }, { path: ["tasks", "1.2", "parallel"], value: false },
  ]);
});

test("coordination typed form exposes roles, limits and structured rows without JSON", async () => {
  const { coordinationSettingsFields, coordinationRows, coordinationRowValue } = await import("../dist/dashboard-settings.js");
  const explicit = { components: { api: { settings: { implementation: { harness: "codex" }, tasks: { "1.1": { harness: "codex" } } }, dependencies: [] } }, taskMapping: { "1.1": [] } };
  const fields = coordinationSettingsFields(explicit);
  assert.ok(fields.some(f => f.path.join(".") === "components.api.settings.implementation.model" && f.type === "model"));
  assert.ok(fields.some(f => f.path.join(".") === "components.api.settings.maxFixRounds" && f.type === "integer"));
  for (const type of ["dependencies", "mapping", "verification"]) assert.ok(fields.some(f => f.type === type));
  assert.deepEqual(coordinationRowValue("dependencies", [["web", "accepted"]]), [{ componentId: "web", milestone: "accepted" }]);
  assert.deepEqual(coordinationRowValue("mapping", [["final-verification", ""]]), [{ type: "final-verification" }]);
  assert.deepEqual(coordinationRows("verification", [{ componentId: "api", command: ["echo", "a b"] }]), [["api", "echo", "a b"]]);
});

test("coordination keyboard stages dependency rows and uses each component catalog and staged harness", async t => {
  const role = { harness: "codex", model: "saved", effort: "high" };
  const explicit = { version: 2, components: Object.fromEntries(["api", "web"].map(id => [id, { settings: { implementation: role, review: role, repair: role, tasks: {}, maxFixRounds: 2 }, dependencies: [] }])), taskMapping: { "1.1": [] }, verification: [] };
  const target = { id: "coord", kind: "coordination", path: "/store/runner/features/product/manifest.yaml", selection: { storeRoot: "/store", featureId: "product" }, editable: true };
  const ui = await panelHarness(t, { targets: [target], runAction: async request => request.input.settings.operation === "read" ? { text: "", settingsDocument: { target, explicit, effective: explicit, errors: [] } } : undefined });
  await ui.key("\r"); await ui.field(1); await ui.key("\r"); await ui.key("n"); await ui.key("\r"); await ui.key("web"); await ui.key("\r"); await ui.key("\u001b[C"); await ui.key("\r"); await ui.key("accepted"); await ui.key("\r"); await ui.key("s"); await ui.key("p");
  assert.deepEqual(ui.calls.at(-1).input.settings.patch.changes[0], { path: ["components", "api", "dependencies"], value: [{ componentId: "web", milestone: "accepted" }] });
  await ui.key("\u001b"); await ui.field(5); await ui.key("\r"); assert.equal(ui.catalogs.at(-1).componentId, "api"); await ui.key("\u001b");
  await ui.key("\u001b[A"); await ui.key("\r"); await ui.key("\u001b[B"); await ui.key("\r"); await ui.key("\u001b[B"); await ui.key("\r");
  assert.equal(ui.catalogs.at(-1).componentId, "api");
  assert.equal(settings.coordinationSettingsFields(settings.coordinationDraftValue(explicit, { harness: { path: ["components", "api", "settings", "implementation", "harness"], value: "claude" } })).find(f => f.path.join(".") === "components.api.settings.implementation.model").harness, "claude");
  await ui.key("\u001b");
  const fields = settings.coordinationSettingsFields(explicit), index = fields.findIndex(f => f.path.join(".") === "components.web.settings.implementation.model");
  await ui.field(index - 6); await ui.key("\r"); assert.equal(ui.catalogs.at(-1).componentId, "web");
});

test("coordination keyboard approval check requires separate disclosed execution and rejects dirty drafts", async t => {
  const target = { id: "coord", kind: "coordination", path: "/store/runner/features/product/manifest.yaml", selection: { storeRoot: "/store", featureId: "product", mapPath: "/machine/map.json" }, editable: true };
  const explicit = { version: 2, components: {}, taskMapping: {}, verification: [] };
  const ui = await panelHarness(t, { targets: [target], runAction: async request => {
    if (request.input.settings.operation === "read") return { text: "", settingsDocument: { target, explicit, effective: explicit, errors: [] } };
    if (request.input.settings.operation === "approval-check") return { text: "Checked separately", settingsCheck: { head: "a".repeat(40), preview: { token: "approval-only" } } };
  } });
  await ui.key("\r"); await ui.key("a");
  assert.equal(ui.calls.some(c => c.input.settings.operation === "approval-check"), false);
  assert.match(ui.output, /Separate approval check/); assert.match(ui.output, /may write/);
  await ui.key("\r"); assert.equal(ui.calls.at(-1).input.settings.operation, "approval-check");
  assert.equal(ui.calls.at(-1).confirmation, undefined); assert.equal(ui.calls.at(-1).input.settings.patch, undefined);
  await ui.key("\u001b"); await ui.key("\r"); await ui.key("n"); await ui.key("\r"); await ui.key("api"); await ui.key("\r"); await ui.key("\u001b[C"); await ui.key("\r"); await ui.key("echo"); await ui.key("\r"); await ui.key("s"); await ui.key("a");
  assert.match(ui.output, /Save and commit/);
});


test("connection settings forms expose remote and identity/path rows without patch JSON", () => {
  assert.equal(typeof settings.connectionSettingsFields, "function");
  assert.deepEqual(settings.connectionSettingsFields("metadata", { version: 1, id: "team" }).map(field => field.path), [["remote"], ["version"], ["id"]]);
  assert.deepEqual(settings.machineMapRowsPatch({ api: "../old" }, [["api", "../new"], ["web", "/web"]]), { changes: [{ path: ["api"], value: "../new" }, { path: ["web"], value: "/web" }] });
  assert.throws(() => settings.machineMapRowsPatch({}, [["api", "/a"], ["api", "/b"]]), /duplicate/i);
});

test("typed map keyboard saves refresh only and failed Use connection retains current connection", async t => {
  const React = await import("react"), { render } = await import("ink"), { PassThrough, Writable } = await import("node:stream");
  const stdin = new PassThrough(); stdin.isTTY = true; stdin.setRawMode = () => stdin;
  let output = ""; const stdout = new Writable({ write(chunk, _, done) { output += chunk; done(); } }); stdout.columns = 110; stdout.rows = 24; stdout.isTTY = true;
  const target = { id: "machine-map:selected", kind: "machine-map", path: "/machine map.json", selection: { storeRoot: "/store", mapPath: "/machine map.json" }, editable: true };
  const snapshot = { version: 1, repository: { root: "/code" }, settings: { targets: [target], errors: [], stale: false }, features: [], tasks: [], sessions: [], assignments: [], sources: {}, attention: [], errors: [] };
  const calls = [], switches = []; let saved = 0, explicit = { api: "../api" };
  const runAction = async request => {
    const edit = request.input.settings; calls.push(edit);
    if (edit.operation === "connection-check") throw new Error("Machine map has no association for the current checkout");
    if (edit.operation === "read") return { settingsDocument: { target, explicit, effective: Object.fromEntries(Object.keys(explicit).map(id => [id, "/api"])), errors: [] } };
    const result = { target, token: "map-token", changes: edit.patch.changes, diff: "Candidate associations", impacts: [], nextSteps: [] };
    if (edit.operation === "apply") { assert.equal(request.confirmation, "map-token"); explicit = {}; }
    return { settingsPreview: result };
  };
  const app = render(React.createElement(settings.DashboardSettingsPanel, { snapshot, signal: new AbortController().signal, onClose() {}, onSaved() { saved++; }, onConnectionChange(value) { switches.push(value); }, runAction }), { stdin, stdout, stderr: stdout, exitOnCtrlC: false }); t.after(() => app.unmount());
  const pause = () => new Promise(resolve => setTimeout(resolve, 45)), key = async value => { stdin.write(value); await pause(); await app.waitUntilRenderFlush(); };
  await pause(); await key("\r"); await key("\r"); await key("x"); await key("s"); await key("p");
  assert.deepEqual(calls.at(-1).patch, { changes: [{ path: ["api"], remove: true }] });
  await key("\r"); assert.equal(saved, 1); assert.deepEqual(switches, []);
  await key("u"); assert.deepEqual(switches, []); assert.match(output, /association for the current checkout/);
});


test("settings effort forms preserve opaque fallback and disable unsupported harnesses with reset", async t => {
  for (const fields of [settings.executionSettingsFields({ version: 2, agent: "claude", tasks: { "1.1": { model: "opaque" } } }), settings.coordinationSettingsFields({ components: { api: { settings: { implementation: { harness: "claude", model: "opaque" } } } } })]) {
    const field = fields.find(field => field.path.at(-1) === "effort");
    assert.equal(settings.parseSettingsField(field, "adaptive"), "adaptive");
    assert.throws(() => settings.parseSettingsField(field, "unsafe\neffort"), /effort/i);
  }
  const target = { id: "execution", kind: "execution", path: "/store/execution.yaml", selection: { storeRoot: "/store", componentId: "api", change: "demo" }, editable: true };
  const explicit = { version: 2, agent: "copilot", tasks: { "1.1": { model: "saved", effort: "old" } } };
  const ui = await panelHarness(t, { targets: [target], runAction: async request => request.input.settings.operation === "read" ? { settingsDocument: { target, explicit, effective: explicit, errors: [] } } : undefined });
  await ui.key("\r"); await ui.field(2); await ui.key("\r"); assert.match(ui.output, /Effort unavailable/);
  await ui.key("d"); await ui.key("p");
  assert.deepEqual(ui.calls.at(-1).input.settings.patch.changes, [{ path: ["tasks", "1.1", "effort"], remove: true }]);
});

test("settings effort editor uses the selected model catalog restriction", async t => {
  const target = { id: "execution", kind: "execution", path: "/store/execution.yaml", selection: { storeRoot: "/store", componentId: "api", change: "demo" }, editable: true };
  const explicit = { version: 2, agent: "claude", tasks: { "1.1": { model: "restricted" } } };
  const ui = await panelHarness(t, { targets: [target], readCatalog: async () => ({ harness: "claude", status: "available", entries: [{ selector: "restricted", source: "discovered", efforts: ["adaptive"], effortSupport: "supported" }] }), runAction: async request => request.input.settings.operation === "read" ? { settingsDocument: { target, explicit, effective: explicit, errors: [] } } : undefined });
  await ui.key("\r"); await ui.field(2); await ui.key("\r");
  await ui.key("high"); await ui.key("\r"); assert.match(ui.output, /supported effort/i);
  for (let i = 0; i < 4; i++) await ui.key("\u007f");
  await ui.key("adaptive"); await ui.key("\r"); await ui.key("p");
  assert.deepEqual(ui.calls.at(-1).input.settings.patch.changes, [{ path: ["tasks", "1.1", "effort"], value: "adaptive" }]);
  assert.equal(ui.catalogs.at(-1).componentId, "api");
});


for (const transition of ["model", "harness", "default-harness"]) test(`settings reset effort model context after ${transition} transition`, async t => {
  const target = { id: "execution", kind: "execution", path: "/store/execution.yaml", selection: { storeRoot: "/store", componentId: "api", change: "demo" }, editable: true };
  const explicit = { version: 2, agent: "claude", tasks: { "1.1": { model: "old-model" } } };
  const effective = { ...explicit, defaultAgent: "codex" };
  const ui = await panelHarness(t, { targets: [target], readCatalog: async (root, harness) => ({ harness, status: "available", entries: [{ selector: "old-model", source: "discovered", efforts: ["low"], effortSupport: "supported" }] }), runAction: async request => request.input.settings.operation === "read" ? { settingsDocument: { target, explicit, effective, errors: [] } } : undefined });
  await ui.key("\r"); await ui.field(1); await ui.key("d");
  if (transition !== "model") {
    await ui.key("\u001b[A");
    if (transition === "default-harness") await ui.key("d");
    else { await ui.key("\r"); await ui.key("\u001b[A"); await ui.key("\r"); }
    await ui.field(2);
  } else await ui.field(1);
  await ui.key("\r"); await ui.key("adaptive"); await ui.key("\r"); await ui.key("p");
  const changes = ui.calls.at(-1).input.settings.patch?.changes;
  assert.ok(changes, ui.output);
  assert.deepEqual(changes.find(edit => edit.path.join(".") === "tasks.1.1.model"), { path: ["tasks", "1.1", "model"], remove: true });
  assert.deepEqual(changes.find(edit => edit.path.join(".") === "tasks.1.1.effort"), { path: ["tasks", "1.1", "effort"], value: "adaptive" });
});


test("coordination reset effort model context after model removal", async t => {
  const target = { id: "coordination", kind: "coordination", path: "/store/runner/features/product/manifest.yaml", selection: { storeRoot: "/store", featureId: "product" }, editable: true };
  const explicit = { components: { api: { settings: { implementation: { harness: "claude", model: "old-model" } } } } };
  const ui = await panelHarness(t, { targets: [target], readCatalog: async (root, harness) => ({ harness, status: "available", entries: [{ selector: "old-model", source: "discovered", efforts: ["low"], effortSupport: "supported" }] }), runAction: async request => request.input.settings.operation === "read" ? { settingsDocument: { target, explicit, effective: explicit, errors: [] } } : undefined });
  await ui.key("\r"); await ui.field(6); await ui.key("d"); await ui.field(1);
  await ui.key("\r"); await ui.key("adaptive"); await ui.key("\r"); await ui.key("p");
  const changes = ui.calls.at(-1).input.settings.patch?.changes;
  assert.ok(changes, ui.output);
  assert.deepEqual(changes.find(edit => edit.path.at(-1) === "model"), { path: ["components", "api", "settings", "implementation", "model"], remove: true });
  assert.deepEqual(changes.find(edit => edit.path.at(-1) === "effort"), { path: ["components", "api", "settings", "implementation", "effort"], value: "adaptive" });
});


test("framed Store fields editor and preview keep navigation and terminal bounds at 40x10", async t => {
  const ui = await panelHarness(t, { framed: true, columns: 40, rows: 10 });
  const check = () => {
    const clean = ui.output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
    const frame = clean.slice(clean.lastIndexOf("┌")).split("\n").filter(line => /^[│┌└├]/u.test(line));
    assert.match(clean, /\[Store\]/); assert.equal(frame.length, 9);
    for (const line of frame) assert.equal([...line].length, 40);
  };
  check(); await ui.key("\r"); check(); await ui.field(1); assert.match(ui.output, /> Parallel workers/);
  await ui.key("\r"); check(); assert.match(ui.output, /Value: 4/);
  await ui.key("\u007f"); await ui.key("7"); await ui.key("\r"); await ui.key("p"); check(); assert.match(ui.output, /preview/);
});


test("framed multiline cursor and tail stay visible while moving and inserting at 40 columns", async t => {
  const target = { id: "context", kind: "openspec", path: "/store/openspec/config.yaml", selection: { storeRoot: "/store" }, editable: true };
  const ui = await panelHarness(t, { framed: true, columns: 40, rows: 10, targets: [target], runAction: async request => request.input.settings.operation === "read" ? { settingsDocument: { target, explicit: { schema: "spec-driven", context: "a".repeat(36) + "TAIL" }, effective: {}, errors: [], capabilities: { schemas: ["spec-driven"], reasons: [] } } } : undefined });
  await ui.key("\r"); await ui.field(1); await ui.key("\r");
  assert.match(ui.output, /TAIL▏/);
  await ui.key("\u001b[D"); assert.match(ui.output, /TAI▏L/);
  await ui.key("\u001b[C"); assert.match(ui.output, /TAIL▏/);
  await ui.key("界🙂"); assert.match(ui.output, /TAIL界🙂▏/);
  await ui.key("\u001b[D"); assert.match(ui.output, /TAIL界▏🙂/);
  await ui.key("X"); assert.match(ui.output, /TAIL界X▏🙂/);
  await ui.key("\u0013"); await ui.key("p");
  assert.deepEqual(ui.calls.at(-1).input.settings.patch.changes, [{ path: ["context"], value: "a".repeat(36) + "TAIL界X🙂" }]);
});

test("framed read-only target keeps its reason and feature references visible", async t => {
  const target = { id: "missing", kind: "runner", path: "/store/runner.yaml", selection: { storeRoot: "/store" }, editable: false, reason: "Missing runner configuration", references: [{ featureId: "feature", componentId: "api" }] };
  const ui = await panelHarness(t, { framed: true, columns: 96, rows: 18, targets: [target] });
  await ui.key("\r");
  assert.match(ui.output, /Missing runner configuration/);
  assert.match(ui.output, /\/store\/runner.yaml · feature\/api/);
});


test("Store-only scope header uses explicit inventory selection without paired map context", async t => {
  const ui = await panelHarness(t, { framed: true, noStoreContext: true, columns: 96, rows: 18 });
  assert.match(ui.output, /│ \/store +│/);
  assert.doesNotMatch(ui.output, /No Store selected/);
});
