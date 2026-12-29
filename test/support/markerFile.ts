// Best-effort marker files for real-child fixture agents. The tests own the
// file and read it as evidence; a failed append never changes the agent's
// behaviour. A `%n` in the path takes the first ordinal no earlier process
// has claimed.
import { appendFileSync, writeFileSync } from "node:fs";

/** Resolve a marker path from `envName`; `%n` is allocated exclusively. */
export function markerPath(envName: string): string | undefined {
  const path = process.env[envName];
  if (path?.includes("%n") !== true) return path;
  for (let ordinal = 1; ; ordinal += 1) {
    const own = path.replace("%n", String(ordinal));
    try {
      writeFileSync(own, "", { flag: "wx" });
      return own;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return undefined;
    }
  }
}

/** Append `line` (with a configured prefix) to `path`; no path = no-op. */
export function markerWriter(path: string | undefined, prefix: string | (() => string) = ""): (line: string) => void {
  return (line: string): void => {
    if (path === undefined || path === "") return;
    try {
      appendFileSync(path, `${typeof prefix === "function" ? prefix() : prefix}${line}\n`);
    } catch {
      /* markers are best-effort evidence */
    }
  };
}

/** Bind a writer to the marker path named by `envName`. */
export function envMarkerWriter(envName: string, prefix: string | (() => string) = ""): (line: string) => void {
  return markerWriter(markerPath(envName), prefix);
}
