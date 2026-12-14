import { mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";

// Discovery-only executable: capability probes succeed; inference is forbidden.
export function installDiscoveryProviders(t, root) {
  const bin = join(root, "discovery-bin"); mkdirSync(bin);
  const previous = process.env.PATH;
  process.env.PATH = `${bin}${process.platform === "win32" ? ";" : ":"}${previous}`;
  t.after(() => { process.env.PATH = previous; });
  for (const name of ["codex", "claude"]) {
    const path = join(bin, name);
    writeFileSync(path, `#!/usr/bin/env node\nif(process.argv.includes('--help')) {console.log('--add-dir --model --cd -p --output-format stream-json --verbose --session-id --resume --permission-mode --allowedTools --effort (low, medium, high)');process.exit(0)}\nif(process.argv.includes('--version')) {console.log('fixture-discovery');process.exit(0)}\nif(process.argv[2]==='app-server') {require('readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.id)console.log(JSON.stringify({id:m.id,error:{message:'Fixture has no catalog'}}))})} else {console.error('Inference forbidden in discovery fixture');process.exit(99)}\n`);
    chmodSync(path, 0o755);
  }
}
