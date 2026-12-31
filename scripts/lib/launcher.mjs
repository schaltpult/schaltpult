// The POSIX sh launchers in the standalone package. `bin/<name>` takes Node, or
// Bun when Node is not installed; `--node` and `--bun`, at any place among the
// arguments, choose one. The launcher keeps these two and passes the rest on
// unchanged.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function launcherScript(name, entry) {
  return `#!/bin/sh
# Follow links, so that a link to this file in a PATH directory works.
root="$(dirname "$(readlink -f "$0")")/.."
runtime=
for arg do
  shift
  case "$arg" in
    --node|--bun)
      if [ -n "$runtime" ] && [ "$runtime" != "\${arg#--}" ]; then
        echo "${name}: choose --node or --bun, not both." >&2
        exit 2
      fi
      runtime="\${arg#--}" ;;
    *) set -- "$@" "$arg" ;;
  esac
done
if [ "$runtime" != bun ] && command -v node >/dev/null 2>&1; then
  exec node "$root/${entry}" "$@"
fi
# Bun would load bunfig.toml (which can run code) and .env from the current
# directory, which can be an untrusted project.
if [ "$runtime" != node ] && command -v bun >/dev/null 2>&1; then
  exec bun --no-env-file --config=/dev/null "$root/${entry}" "$@"
fi
case "$runtime" in
  node) echo "${name} --node needs Node 24 or newer." >&2 ;;
  bun) echo "${name} --bun needs Bun 1.5 or newer." >&2 ;;
  *) echo "${name} needs Node 24 or newer, or Bun 1.5 or newer." >&2 ;;
esac
exit 127
`;
}

/** Write the launcher of `entry` (relative to the package's folder, for
 * example `tui/main.js`) to `bin/<name>` below `directory`. */
export function writeLauncher(directory, name, entry) {
  mkdirSync(join(directory, "bin"), { recursive: true });
  writeFileSync(join(directory, "bin", name), launcherScript(name, entry), { mode: 0o755 });
}
