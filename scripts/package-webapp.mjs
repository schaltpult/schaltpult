// Package the built standalone web app (dist/server + dist/webapp) and its
// launchers into a
// deployable tarball in artifacts/. Run `npm run package:webapp` (builds first).
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execTool } from "./lib/exec.mjs";
import { writeLaunchers } from "./lib/launcher.mjs";
import { readBuildVersion, webappTarballPath } from "./package-version.mjs";

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  for (const file of ["dist/server/main.js", "dist/webapp/main.js"]) {
    if (!existsSync(resolve(root, file))) throw new Error(`missing ${file}; run npm run build:webapp first`);
  }
  const artifacts = resolve(root, "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const out = webappTarballPath(root, readBuildVersion(root));
  const stage = mkdtempSync(join(tmpdir(), "schaltpult-webapp-"));
  try {
    writeLaunchers(stage, "schaltpult-web", "server/main.js");
    execTool("tar", ["-czf", out, "-C", resolve(root, "dist"), "server", "webapp", "-C", stage, "bin"], { stdio: "inherit" });
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  console.log(out);
}
