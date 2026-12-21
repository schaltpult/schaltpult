// The chatlog's one disclosure twistie: a chevron that points right when
// collapsed and down when open (the Agents pane's shape at a denser size).

import { icon, type IconSize } from "./icons.js";

export interface DisclosureGlyph {
  /** The `span.toggle-glyph` the toggle owns. */
  readonly el: HTMLSpanElement;
  setOpen(open: boolean): void;
}

export function createDisclosureGlyph(size: IconSize = 14): DisclosureGlyph {
  const el = document.createElement("span");
  el.className = "toggle-glyph";
  el.setAttribute("aria-hidden", "true");
  let shown: boolean | null = null;
  return {
    el,
    setOpen(open) {
      if (shown === open) return;
      shown = open;
      el.textContent = "";
      el.appendChild(icon(open ? "chevron-down" : "chevron-right", size));
    },
  };
}
