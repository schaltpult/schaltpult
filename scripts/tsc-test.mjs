// Incremental `tsc -p tsconfig.test.json` that self-heals partial dist-test deletions.
// tsc's incremental mode trusts .tsbuildinfo and never checks that emitted files still
// exist, so if any expected output is missing we drop the build info to force a full emit.
import { spawnSync } from "node:child_process";
import { existsSync, globSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INFO = path.join(ROOT, "dist-test/.tsbuildinfo");

if (existsSync(INFO)) {
  const sources = [...globSync("src/**/*.ts", { cwd: ROOT }), ...globSync("test/**/*.ts", { cwd: ROOT })].filter(
    (f) => !f.endsWith(".d.ts") && !f.startsWith("test/browser/"),
  );
  const missing = sources.find((f) => !existsSync(path.join(ROOT, "dist-test", f.replace(/\.ts$/, ".js"))));
  if (missing) {
    console.error(`tsc-test: dist-test/${missing.replace(/\.ts$/, ".js")} missing; discarding .tsbuildinfo`);
    rmSync(INFO);
  }
}
// tsc never deletes output: the compiled copy of a deleted test would keep running.
for (const f of globSync("dist-test/test/**/*.test.js", { cwd: ROOT })) {
  const source = f.replace(/^dist-test[\\/]/, "").replace(/\.js$/, ".ts");
  if (existsSync(path.join(ROOT, source))) continue;
  console.error(`tsc-test: ${f} has no source; deleting it`);
  rmSync(path.join(ROOT, f));
}
const res = spawnSync(process.execPath, [path.join(ROOT, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.test.json", ...process.argv.slice(2)], { cwd: ROOT, stdio: "inherit" });
process.exit(res.status ?? 1);
