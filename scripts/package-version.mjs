// Version and artifact naming shared by the packaging scripts, verify-vsix,
// install-vsix's node helpers and the test archive helper. No side effects.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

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

/** The last packaged version: the .vsix-version counter, else package.json's version. */
export function readBuildVersion(root = process.cwd()) {
  const manifest = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  const counter = resolve(root, ".vsix-version");
  if (existsSync(counter)) {
    const value = readFileSync(counter, "utf8").trim();
    if (/^\d+\.\d+\.\d+$/.test(value)) return value;
  }
  return manifest.version;
}

export function vsixArtifactPath(root, version) {
  return join(root, "artifacts", `schaltpult-${version}.vsix`);
}

export function webappTarballName(version) {
  return `schaltpult-webapp-${version}.tar.gz`;
}

export function webappTarballPath(root, version) {
  return join(root, "artifacts", webappTarballName(version));
}

export function tuiTarballName(version) {
  return `schaltpult-tui-${version}.tar.gz`;
}

export function tuiTarballPath(root, version) {
  return join(root, "artifacts", tuiTarballName(version));
}

/** `vsce package` arguments for an artifact under `out` (version optional). */
export function vscePackageArgs({ version, out }) {
  return [
    "vsce",
    "package",
    ...(version !== undefined ? [version] : []),
    "--no-dependencies",
    "--no-update-package-json",
    "--readme-path",
    "MARKETPLACE.md",
    "--changelog-path",
    "docs/CHANGELOG.md",
    "--out",
    out,
  ];
}

/** The files and directories whose changes make a checkout's VSIX stale. */
export const PACKAGING_INPUTS = [
  "src",
  "media",
  "MARKETPLACE.md",
  "package.json",
  "package-lock.json",
  "webpack.config.js",
  "tsconfig.json",
  ".vscodeignore",
  "scripts/package-vsix.mjs",
  "scripts/package-version.mjs",
  "scripts/lib/exec.mjs",
  "scripts/lib/fonts.mjs",
];
