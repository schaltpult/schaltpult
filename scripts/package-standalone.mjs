// Package the server, its web app and the terminal client into one tarball in
// artifacts/. Run `npm run package:standalone` (builds first). The JavaScript
// bundles are platform-neutral; the launchers are POSIX sh scripts.
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { execTool } from "./lib/exec.mjs";
import { writeLauncher } from "./lib/launcher.mjs";
import { readBuildVersion, standaloneTarballPath } from "./package-version.mjs";

const README = `# Schaltpult without VS Code

- \`bin/schaltpult-web\` starts the server and prints a link to the web app.
- \`bin/schaltpult-tui\` starts the terminal client. It uses the Schaltpult
  server that already runs on this computer, or starts its own; F1 shows the
  keys.

Both need Node 24 or newer (recommended) or Bun 1.5 or newer. They use Node, or
Bun when Node is not installed; \`--node\` or \`--bun\` chooses one. Other
options, for example \`--port 8080\`, go to the program; \`--help\` lists them.
Tested on Linux; macOS is expected to work but is untested; on Windows use WSL2.

Run it sandboxed: agents run under your user account and credentials.

Guides: https://schaltpult.github.io/guides/webapp/ and
https://schaltpult.github.io/guides/tui/
`;

const root = process.cwd();
for (const file of ["dist/tui/main.js", "dist/server/main.js", "dist/webapp/main.js"]) {
  if (!existsSync(resolve(root, file))) throw new Error(`missing ${file}; run npm run package:standalone`);
}
const out = standaloneTarballPath(root, readBuildVersion(root));
const name = basename(out, ".tar.gz");
const artifacts = resolve(root, "artifacts");
mkdirSync(artifacts, { recursive: true });
const stage = mkdtempSync(join(tmpdir(), "schaltpult-standalone-"));
try {
  for (const part of ["tui", "server", "webapp"]) cpSync(resolve(root, "dist", part), join(stage, name, part), { recursive: true });
  writeFileSync(join(stage, name, "README.md"), README);
  writeLauncher(join(stage, name), "schaltpult-web", "server/main.js");
  writeLauncher(join(stage, name), "schaltpult-tui", "tui/main.js");
  execTool("tar", ["-czf", out, "-C", stage, name], { stdio: "inherit" });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
console.log(out);
