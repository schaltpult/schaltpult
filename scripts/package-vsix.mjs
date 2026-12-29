// Package the VSIX into artifacts/ under a per-build version from the gitignored
// .vsix-version counter, leaving package.json at its committed release version.
// Scheme: package.json holds major.minor.release-patch (0.2.1); each build takes
// major.minor and its own build counter (0.2.<z>) since vsce accepts only semver.
// The counter belongs to one release: it restarts when package.json's major.minor
// changes and never falls behind package.json's patch.
// --release packages exactly package.json's version instead of the next build.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execTool } from "./lib/exec.mjs";
import { nextBuildVersion, vscePackageArgs, vsixArtifactPath } from "./package-version.mjs";

export { nextBuildVersion } from "./package-version.mjs";

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const counterFile = resolve(root, ".vsix-version");
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  const last = existsSync(counterFile) ? readFileSync(counterFile, "utf8").trim() : "";
  const next = process.argv.includes("--release") ? pkg.version : nextBuildVersion(pkg.version, last);
  const out = vsixArtifactPath(root, next);
  mkdirSync(resolve(root, "artifacts"), { recursive: true });
  execTool("npx", vscePackageArgs({ version: next, out }), { stdio: "inherit" });
  // Only advance the counter once vsce has actually produced the artifact.
  writeFileSync(counterFile, `${next}\n`);
  console.log(out);
}
