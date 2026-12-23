// 8F8: the frame-registry contract shared by main's table and each
// feature's `frames` map, plus the `framesOf` table-slice helper.

export type ShellFrameHandler = {
  /** "first" runs before the host message feed and every other stage; "early"
   * and "late" are the shell handlers on either side of the presentation
   * suffix. */
  readonly stage: "first" | "early" | "late";
  readonly handle: (frame: Record<string, unknown>) => void;
};

/** One table slice: every tag maps to `stage` and `handle`. The typed overload
 * keeps the tags and the frame type in step for a family `HostMessage`
 * already declares; the untyped overload keeps the open record. */
export function framesOf<F extends { t: string }>(
  stage: ShellFrameHandler["stage"],
  handle: (frame: F) => void,
  tags: readonly F["t"][],
): ReadonlyMap<string, ShellFrameHandler>;
export function framesOf(
  stage: ShellFrameHandler["stage"],
  handle: (frame: Record<string, unknown>) => void,
  tags: readonly string[],
): ReadonlyMap<string, ShellFrameHandler>;
export function framesOf<F extends object>(
  stage: ShellFrameHandler["stage"],
  handle: (frame: F) => void,
  tags: readonly string[],
): ReadonlyMap<string, ShellFrameHandler> {
  const entry: ShellFrameHandler = { stage, handle: handle as (frame: Record<string, unknown>) => void };
  return new Map(tags.map((tag) => [tag, entry]));
}
