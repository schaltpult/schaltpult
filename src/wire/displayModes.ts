// The two stored display modes (reasoning, tool calls) of the banner toggles:
// per-field validation of untrusted layers, the one-slot write of a cycle, and
// the host-side resolution to the starting modes of a fresh scope.

import { isPlainObject } from "../util/guards.js";
import { isVisibilityMode, type DisplayModeKind, type VisibilityMode } from "../wire/visibilityMode.js";
import { noopLog, type Log } from "../util/log.js";

/** The stored field a kind names. */
export const DISPLAY_MODE_FIELD: Record<DisplayModeKind, "reasoningMode" | "toolMode"> = {
  reasoning: "reasoningMode",
  tool: "toolMode",
};

/** One layer of choices: an absent field was never chosen, or was malformed. */
export type DisplayModeChoice = { reasoningMode?: VisibilityMode; toolMode?: VisibilityMode };

/** The resolved starting modes of a transcript scope that holds no state of its own. */
export type DisplayDefaults = { reasoningMode: VisibilityMode; toolMode: VisibilityMode };

/** Every field is validated on its own; a malformed or missing field is absent. Never throws. */
export function parseDisplayModes(raw: unknown): DisplayModeChoice {
  if (!isPlainObject(raw)) return {};
  const choice: DisplayModeChoice = {};
  if (isVisibilityMode(raw.reasoningMode)) choice.reasoningMode = raw.reasoningMode;
  if (isVisibilityMode(raw.toolMode)) choice.toolMode = raw.toolMode;
  return choice;
}

/** A JSON document; corrupt text yields an empty choice. Never throws. */
export function parseStoredDisplayModes(text: string | null | undefined): DisplayModeChoice {
  if (typeof text !== "string" || text === "") return {};
  try {
    return parseDisplayModes(JSON.parse(text));
  } catch {
    return {};
  }
}

/** The JSON document of a text-backed store; absent fields are omitted. */
export function serializeDisplayModes(choice: DisplayModeChoice): string {
  return JSON.stringify(parseDisplayModes(choice));
}

/** One slot moves to `mode`; the other keeps its choice. `auto` is written like any other mode. */
export function withDisplayMode(choice: DisplayModeChoice, kind: DisplayModeKind, mode: VisibilityMode): DisplayModeChoice {
  const parsed = parseDisplayModes(choice);
  return { ...parsed, [DISPLAY_MODE_FIELD[kind]]: mode };
}

/** One slot returns to never-chosen, so the setting (else `auto`) applies again; the other keeps its choice. */
export function withoutDisplayMode(choice: DisplayModeChoice, kind: DisplayModeKind): DisplayModeChoice {
  const { [DISPLAY_MODE_FIELD[kind]]: _dropped, ...rest } = parseDisplayModes(choice);
  return rest;
}

/** Highest first per field: the persisted last cycle, the setting, then `auto`. Both layers are untrusted and validated here. */
export function resolveDisplayDefaults(persisted: unknown, settings?: unknown): DisplayDefaults {
  const stored = parseDisplayModes(persisted);
  const configured = parseDisplayModes(settings);
  return {
    reasoningMode: stored.reasoningMode ?? configured.reasoningMode ?? "auto",
    toolMode: stored.toolMode ?? configured.toolMode ?? "auto",
  };
}

/** The storage a display-mode store reads and writes: one slot holding the last choice. */
export type DisplayModeBackend = {
  /** The stored value, untrusted: the store validates it on every read. */
  read(): unknown;
  /** Replace the stored choice. A throw or a rejected promise is the store's to log. */
  write(choice: DisplayModeChoice): void | PromiseLike<void>;
};

/** The user's last display-mode cycle over one backend: read-modify-write of
 * the single slot, resolved against the display settings.
 *
 * Host difference, named: VS Code passes `settings` (the
 * `schaltpult.response*Display` values, resolved `persisted -> setting -> auto`)
 * and uses `reset` when a setting is edited. The browser passes no `settings`:
 * it has no settings layer, resolves `persisted -> auto`, and never resets. */
export function createDisplayModeStore(
  backend: DisplayModeBackend,
  options?: { settings?: () => unknown; log?: Log },
): {
  /** The persisted last cycle over the settings layer, if any — `resolveDisplayDefaults`. */
  defaults(): DisplayDefaults;
  /** Read-modify-write of the stored choice: `withDisplayMode`. */
  cycle(kind: DisplayModeKind, mode: VisibilityMode): void;
  /** The setting for `kind` was edited: the edit supersedes the last cycle of that slot. */
  reset(kind: DisplayModeKind): void;
} {
  const log = options?.log ?? noopLog;
  function write(next: DisplayModeChoice): void {
    try {
      const written = backend.write(next);
      if (written) {
        void Promise.resolve(written).catch((error: unknown) => {
          log.error(`display-mode state write failed: ${String(error)}`);
        });
      }
    } catch (error) {
      log.error(`display-mode state write failed: ${String(error)}`);
    }
  }
  const stored = () => parseDisplayModes(backend.read());
  return {
    defaults: () => resolveDisplayDefaults(stored(), options?.settings?.()),
    cycle: (kind, mode) => write(withDisplayMode(stored(), kind, mode)),
    reset: (kind) => write(withoutDisplayMode(stored(), kind)),
  };
}
