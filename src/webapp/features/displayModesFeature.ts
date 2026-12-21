// The browser shell as display-mode host: every frame that mounts a transcript
// scope leaves here carrying the starting modes (the stored last cycle, else
// `auto`), and the renderer's cycle reports are persisted and pushed back.

import { createDisplayModeStore, type DisplayDefaults } from "../../wire/displayModes.js";
import { carriesDisplayDefaults, displayModeCycleOf } from "../../wire/visibilityMode.js";
import type { AppearanceStorage } from "../appearance.js";
import { DISPLAY_MODES_STORAGE_KEY, localStorageBackend } from "../displayModes.js";

export type DisplayModesFeature = {
  /** The starting modes for this tab right now: persisted last cycle, else `auto`. */
  defaults(): DisplayDefaults;
  /** A host→view frame on its way into the mounted chat view. `view show-chat`,
   * `view show-child` and `session-meta` come back as a COPY carrying
   * `displayDefaults`; every other frame is returned as is (same object). */
  stamp(message: unknown): unknown;
  /** The renderer's `ui/display-mode` payload. An invalid payload changes nothing
   * and returns false; a valid one is persisted, pushed to this mount, and returns true. */
  cycled(raw: unknown): boolean;
  dispose(): void;
};

export function createDisplayModesFeature(ctx: {
  storage(): AppearanceStorage | undefined;
  /** Deliver a host-shaped frame to the mounted chat view without a server round trip. */
  deliverLocal(frame: unknown): void;
  /** Another tab changed the stored choice. Returns the unsubscriber. */
  subscribeStorage?(listener: (event: { key: string | null }) => void): () => void;
}): DisplayModesFeature {
  // No `settings` option: the browser has no display-settings layer, so it
  // resolves `persisted -> auto` (VS Code resolves `persisted -> setting -> auto`).
  const store = createDisplayModeStore(localStorageBackend(ctx.storage));

  function defaults(): DisplayDefaults {
    return store.defaults();
  }

  /** A dedicated frame carrying only the defaults: it can never replay stale
   * per-chat state, and it reaches the mount whether or not a meta arrived. */
  function push(): void {
    ctx.deliverLocal({ t: "display-defaults", displayDefaults: defaults() });
  }

  function stamp(message: unknown): unknown {
    if (!carriesDisplayDefaults(message)) return message;
    return { ...message, displayDefaults: defaults() };
  }

  function cycled(raw: unknown): boolean {
    const cycle = displayModeCycleOf(raw);
    if (cycle === undefined) return false;
    store.cycle(cycle.kind, cycle.mode);
    push();
    return true;
  }

  const unsubscribe = ctx.subscribeStorage?.(event => {
    // `null` is `localStorage.clear()`; the key is gone, so the defaults moved.
    if (event.key === DISPLAY_MODES_STORAGE_KEY || event.key === null) push();
  });

  return {
    defaults,
    stamp,
    cycled,
    dispose: () => { unsubscribe?.(); },
  };
}
