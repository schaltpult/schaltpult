// The chat timeline's one expand/collapse write path: the stderr run, the raw
// input/output disclosures and the tool row all toggle the same four facts.

import type { DisclosureGlyph } from "./disclosureGlyph.js";

export function applyDisclosureOpen(
  open: boolean,
  container: HTMLElement,
  toggle: HTMLElement,
  glyph: DisclosureGlyph,
  body: HTMLElement,
): void {
  container.classList.remove("open");
  container.dataset.open = String(open);
  if (open) container.classList.add("open");
  toggle.setAttribute("aria-expanded", String(open));
  glyph.setOpen(open);
  if (open) body.removeAttribute("hidden");
  else body.setAttribute("hidden", "");
}
