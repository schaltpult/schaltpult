// Package the terminal client together with the server it starts into a tarball
// in artifacts/. Run `npm run package:tui` (builds first). The JavaScript bundle
// is platform-neutral; the bin launcher is a POSIX sh script (README: Linux).
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { execTool } from "./lib/exec.mjs";
import { writeLaunchers } from "./lib/launcher.mjs";
import { readBuildVersion, tuiTarballPath } from "./package-version.mjs";

const README = `# Schaltpult in the terminal

Needs Node 24 or newer (recommended) or Bun 1.5 or newer. Tested on Linux; macOS
is expected to work but is untested; on Windows use WSL2. Start it with
\`bin/schaltpult-tui\`, which uses Node, or Bun when Node is not installed;
\`bin/schaltpult-tui-node\` and \`bin/schaltpult-tui-bun\` use only that runtime.
Every launcher takes the same options, for example \`--host 0.0.0.0\`;
\`--help\` lists the options and F1 shows the keys.

It uses the Schaltpult server that already runs on this computer, or starts its
own. Run it sandboxed: agents run under your user account and credentials.

Guide: https://schaltpult.github.io/guides/tui/
`;

const root = process.cwd();
for (const file of ["dist/tui/main.js", "dist/server/main.js", "dist/webapp/main.js"]) {
  if (!existsSync(resolve(root, file))) throw new Error(`missing ${file}; run npm run package:tui`);
}
const out = tuiTarballPath(root, readBuildVersion(root));
const name = basename(out, ".tar.gz");
const artifacts = resolve(root, "artifacts");
mkdirSync(artifacts, { recursive: true });
const stage = mkdtempSync(join(tmpdir(), "schaltpult-tui-"));
try {
  for (const part of ["tui", "server", "webapp"]) cpSync(resolve(root, "dist", part), join(stage, name, part), { recursive: true });
  writeFileSync(join(stage, name, "README.md"), README);
  writeLaunchers(join(stage, name), "schaltpult-tui", "tui/main.js");
  execTool("tar", ["-czf", out, "-C", stage, name], { stdio: "inherit" });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
console.log(out);
