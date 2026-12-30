// The POSIX sh launchers in the packaged tarballs: `bin/<name>` takes Node, or
// Bun when Node is not installed; `bin/<name>-node` and `bin/<name>-bun` take
// only that runtime. All pass their arguments on unchanged.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const RUNTIMES = {
  node: { label: "Node 24 or newer", flags: "" },
  // Bun would load bunfig.toml (which can run code) and .env from the current
  // directory, which can be an untrusted project.
  bun: { label: "Bun 1.5 or newer", flags: " --no-env-file --config=/dev/null" },
};

function launcherScript(name, entry, runtimes) {
  const attempts = runtimes.map((runtime) => `if command -v ${runtime} >/dev/null 2>&1; then
  exec ${runtime}${RUNTIMES[runtime].flags} "$root/${entry}" "$@"
fi
`).join("");
  return `#!/bin/sh
# Follow links, so that a link to this file in a PATH directory works.
root="$(dirname "$(readlink -f "$0")")/.."
${attempts}echo "${name} needs ${runtimes.map((runtime) => RUNTIMES[runtime].label).join(", or ")}." >&2
exit 127
`;
}

/** Write the three launchers of `entry` (relative to the tarball root, for
 * example `tui/main.js`) to `bin/` below `directory`. */
export function writeLaunchers(directory, name, entry) {
  mkdirSync(join(directory, "bin"), { recursive: true });
  for (const [file, runtimes] of [[name, ["node", "bun"]], [`${name}-node`, ["node"]], [`${name}-bun`, ["bun"]]]) {
    writeFileSync(join(directory, "bin", file), launcherScript(file, entry, runtimes), { mode: 0o755 });
  }
}
