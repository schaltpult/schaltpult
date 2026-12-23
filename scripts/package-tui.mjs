// Package the terminal client together with the server it starts into a tarball
// in artifacts/. Run `npm run package:tui` (builds first). The bundle is
// plain JavaScript, so one tarball serves every platform.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildVersion } from "./package-webapp.mjs";

const LAUNCHER = `#!/bin/sh
# Follow links, so that a link to this file in a PATH directory works.
exec node "$(dirname "$(readlink -f "$0")")/../tui/main.js" "$@"
`;

const README = `# Schaltpult in the terminal

Needs Node 24 or newer. Tested on Linux; macOS is expected to work but is
untested; on Windows use WSL2. Start it with \`bin/schaltpult-tui\`;
\`--help\` lists the options and F1 shows the keys.

It uses the Schaltpult server that already runs on this computer, or starts its
own. Run it sandboxed: agents run under your user account and credentials.

Guide: https://schaltpult.github.io/guides/tui/
`;

const root = process.cwd();
for (const file of ["dist/tui/main.js", "dist/server/main.js", "dist/webapp/main.js"]) {
  if (!existsSync(resolve(root, file))) throw new Error(`missing ${file}; run npm run package:tui`);
}
const name = `schaltpult-tui-${buildVersion(root)}`;
const artifacts = resolve(root, "artifacts");
mkdirSync(artifacts, { recursive: true });
const out = join(artifacts, `${name}.tar.gz`);
const stage = mkdtempSync(join(tmpdir(), "schaltpult-tui-"));
try {
  for (const part of ["tui", "server", "webapp"]) cpSync(resolve(root, "dist", part), join(stage, name, part), { recursive: true });
  writeFileSync(join(stage, name, "README.md"), README);
  mkdirSync(join(stage, name, "bin"));
  writeFileSync(join(stage, name, "bin/schaltpult-tui"), LAUNCHER, { mode: 0o755 });
  execFileSync("tar", ["-czf", out, "-C", stage, name], { stdio: "inherit" });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
console.log(out);
