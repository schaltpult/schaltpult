// Package the built standalone web app (dist/server + dist/webapp) into a
// deployable tarball. Run `npm run package:webapp` (builds first).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function tarballName(version) {
  return `schaltpult-webapp-${version}.tar.gz`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  for (const file of ["dist/server/main.js", "dist/webapp/main.js"]) {
    if (!existsSync(resolve(root, file))) throw new Error(`missing ${file}; run npm run build:webapp first`);
  }
  const out = resolve(root, tarballName(pkg.version));
  execFileSync("tar", ["-czf", out, "-C", resolve(root, "dist"), "server", "webapp"], { stdio: "inherit" });
  console.log(out);
}
