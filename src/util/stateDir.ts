import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export type StateDirResult =
  | { kind: "ready"; stateDir: string; diagnostics: string[] }
  | { kind: "error"; detail: string; diagnostics: string[] };

/**
 * The application state root, outside every project repository. A relative
 * override is an explicit error rather than a cwd-relative path: application
 * metadata must never land inside a user's project.
 */
export function resolveStateDir(env: NodeJS.ProcessEnv, home = homedir()): StateDirResult {
  const explicit = env.SCHALTPULT_STATE_DIR;
  if (explicit !== undefined && explicit.length > 0) {
    if (!isAbsolute(explicit)) {
      return { kind: "error", detail: "SCHALTPULT_STATE_DIR must be an absolute path", diagnostics: [] };
    }
    return { kind: "ready", stateDir: explicit, diagnostics: [] };
  }
  const xdg = env.XDG_STATE_HOME;
  if (xdg !== undefined && xdg.length > 0 && isAbsolute(xdg)) {
    return { kind: "ready", stateDir: join(xdg, "schaltpult"), diagnostics: [] };
  }
  const diagnostics = xdg !== undefined && xdg.length > 0 ? ["XDG_STATE_HOME is not absolute; using the home default"] : [];
  return { kind: "ready", stateDir: join(home, ".local", "state", "schaltpult"), diagnostics };
}
