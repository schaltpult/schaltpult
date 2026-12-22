// Package the built standalone web app (dist/server + dist/webapp) into a
// deployable tarball in artifacts/. Run `npm run package:webapp` (builds first).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function tarballName(version) {
  return `schaltpult-webapp-${version}.tar.gz`;
}

// Same per-build version as the VSIX: the .vsix-version counter when present,
// else the manifest release version.
export function buildVersion(root) {
  const manifest = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  const counter = resolve(root, ".vsix-version");
  if (existsSync(counter)) {
    const value = readFileSync(counter, "utf8").trim();
    if (/^\d+\.\d+\.\d+$/.test(value)) return value;
  }
  return manifest.version;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  for (const file of ["dist/server/main.js", "dist/webapp/main.js"]) {
    if (!existsSync(resolve(root, file))) throw new Error(`missing ${file}; run npm run build:webapp first`);
  }
  const artifacts = resolve(root, "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const out = resolve(artifacts, tarballName(buildVersion(root)));
  execFileSync("tar", ["-czf", out, "-C", resolve(root, "dist"), "server", "webapp"], { stdio: "inherit" });
  console.log(out);
}
