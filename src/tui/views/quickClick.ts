// pi-tui takes a second click on a word within half a second as the wish to
// select it, and the view gets no click. What acts on a click claims such a
// press. A first press stays unclaimed, so text can still be selected by drag.

import type { TuiMouseEvent } from "@earendil-works/pi-tui";

/** Not below pi-tui's interval for a double click. */
const QUICK_MS = 500;
/** For all views: the first click may have closed the one it was for. */
let lastClick = -Infinity;

/** What a left-button event means for something that can be clicked. */
export function clickOf(event: TuiMouseEvent): "claim" | "click" | undefined {
  if (event.button !== "left") return undefined;
  if (event.type === "press") return performance.now() - lastClick <= QUICK_MS ? "claim" : undefined;
  if (event.type !== "click") return undefined;
  lastClick = performance.now();
  return "click";
}
