// Package the built standalone web app (dist/server + dist/webapp) into a
// deployable tarball in artifacts/. Run `npm run package:webapp` (builds first).
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execTool } from "./lib/exec.mjs";
import { readBuildVersion, webappTarballPath } from "./package-version.mjs";

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  for (const file of ["dist/server/main.js", "dist/webapp/main.js"]) {
    if (!existsSync(resolve(root, file))) throw new Error(`missing ${file}; run npm run build:webapp first`);
  }
  const artifacts = resolve(root, "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const out = webappTarballPath(root, readBuildVersion(root));
  execTool("tar", ["-czf", out, "-C", resolve(root, "dist"), "server", "webapp"], { stdio: "inherit" });
  console.log(out);
}
