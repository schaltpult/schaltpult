// Package the VSIX into artifacts/ under a per-build version from the gitignored
// .vsix-version counter, leaving package.json at its committed release version.
// Scheme: package.json holds major.minor.release-patch (0.2.1); each build takes
// major.minor and its own build counter (0.2.<z>) since vsce accepts only semver.
// The counter belongs to one release: it restarts when package.json's major.minor
// changes and never falls behind package.json's patch.
// --release packages exactly package.json's version instead of the next build.
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The next build version for the manifest version and the last packaged one ("" = none). */
export function nextBuildVersion(manifestVersion, last) {
  const manifest = /^(\d+)\.(\d+)\.(\d+)$/.exec(manifestVersion);
  if (!manifest) throw new Error(`package.json version ${manifestVersion} is not major.minor.patch`);
  const [, major, minor, patch] = manifest;
  const previous = /^(\d+)\.(\d+)\.(\d+)$/.exec(last);
  const sameRelease = previous !== null && previous[1] === major && previous[2] === minor;
  const build = Math.max(Number(patch), sameRelease ? Number(previous[3]) : 0) + 1;
  return `${major}.${minor}.${build}`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const counterFile = resolve(process.cwd(), ".vsix-version");
  const pkg = JSON.parse(readFileSync(resolve(process.cwd(), "package.json"), "utf8"));
  const last = existsSync(counterFile) ? readFileSync(counterFile, "utf8").trim() : "";
  const next = process.argv.includes("--release") ? pkg.version : nextBuildVersion(pkg.version, last);
  writeFileSync(counterFile, `${next}\n`);
  mkdirSync(resolve(process.cwd(), "artifacts"), { recursive: true });
  execSync(`npx vsce package ${next} --no-dependencies --no-update-package-json --readme-path MARKETPLACE.md --changelog-path docs/CHANGELOG.md --out artifacts/schaltpult-${next}.vsix`, { stdio: "inherit" });
}
