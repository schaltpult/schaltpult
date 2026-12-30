import { devNull } from "node:os";

/** The running JavaScript runtime with its version, for startup logs. */
export function runtimeLabel(
  versions: Readonly<Record<string, string | undefined>> = process.versions,
  nodeVersion: string = process.version,
): string {
  return versions.bun === undefined ? `node ${nodeVersion}` : `bun ${versions.bun}`;
}

/** Runtime flags for starting our own scripts with this runtime. Bun loads
 * `bunfig.toml` (whose `preload` runs code) and `.env` from the current
 * directory, which can be an untrusted project; Node reads neither. */
export function isolatedRuntimeArgs(versions: Readonly<Record<string, string | undefined>> = process.versions): string[] {
  return versions.bun === undefined ? [] : ["--no-env-file", `--config=${devNull}`];
}
