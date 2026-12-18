import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../../dist/system.js";

export function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "binding-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, "project"), registered = join(root, "registered"), path = join(root, "clone");
  mkdirSync(join(registered, ".openspec-store"), { recursive: true });
  writeFileSync(join(registered, ".openspec-store/store.yaml"), "version: 1\nid: team\n");
  git(registered, "init");
  git(registered, "add", ".");
  git(registered, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "Store");
  git(root, "clone", registered, path);
  git(root, "init", project);
  mkdirSync(join(project, "openspec/.local"), { recursive: true });
  const config = join(project, "openspec/config.yaml"), binding = join(project, "openspec/.local/store-checkout.yaml");
  writeFileSync(config, "store: {id: team, checkout: dedicated}\n");
  const bind = (target = path) => writeFileSync(binding, JSON.stringify({ version: 1, project, store: "team", path: target }));
  const execute = ({ args }) => JSON.stringify(args[0] === "store" ? { stores: [{ id: "team", root: registered }], status: [] } :
    existsSync(binding) ? { root: { source: "declared", store_id: "team", path, binding }, status: [] } :
    { root: null, status: [{ severity: "error", code: "store_checkout_unbound", message: "Missing", fix: "Bind" }] });
  return { root, project, registered, path, config, binding, bind, execute };
}
