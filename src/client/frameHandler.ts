// 8F8: the frame-registry contract shared by main's table and each
// feature's `frames` map, plus the helpers that build a table slice.

import type { ServerFrame, ServerFrameName, ServerFrameOf } from "../wire/standaloneFrames.js";

export type ShellFrameHandler = {
  /** "first" runs before the host message feed and every other stage; "early"
   * and "late" are the shell handlers on either side of the presentation
   * suffix. */
  readonly stage: "first" | "early" | "late";
  readonly handle: (frame: ServerFrame) => void;
};

export type ShellFrames = ReadonlyMap<string, ShellFrameHandler>;

/** One handler per frame, each with that frame's own type. */
export type FrameHandlers<T extends ServerFrameName> = { readonly [K in T]: (frame: ServerFrameOf<K>) => void };

/** One table slice: every tag maps to `stage` and the one `handle`. */
export function framesOf<T extends ServerFrameName>(
  stage: ShellFrameHandler["stage"],
  handle: (frame: ServerFrameOf<T>) => void,
  tags: readonly T[],
): ShellFrames {
  // The router looks a handler up by the frame's own tag, so it only ever gets its frames.
  const entry: ShellFrameHandler = { stage, handle: handle as (frame: ServerFrame) => void };
  return new Map(tags.map((tag) => [tag, entry]));
}

/** One table slice with a handler of its own for every tag; `after` runs once each has run. */
export function frameTable<T extends ServerFrameName>(stage: ShellFrameHandler["stage"], handlers: FrameHandlers<T>, after?: () => void): ShellFrames {
  return new Map((Object.keys(handlers) as T[]).map(tag => [tag, {
    stage,
    handle: frame => { handlers[tag](frame as ServerFrameOf<T>); after?.(); },
  }]));
}
