// The context compaction row: one line, with the summary folded below when the
// agent sent one. The host builds the words.

import { applyDisclosureOpen } from "../disclosure.js";
import { createDisclosureGlyph } from "../disclosureGlyph.js";
import { h } from "../dom.js";
import { allocateDomId } from "../domId.js";
import { icon } from "../icons.js";
import { markdownBody } from "../markdownBody.js";
import { disclosureKey } from "../viewPreferences.js";
import type { CompactionRowEnv, Item, RowHandle } from "../timelineTypes.js";
import { rowId } from "../timelineTypes.js";

export function buildCompactionRow(item: Item, env: CompactionRowEnv): RowHandle {
  const id = rowId(item);
  const key = () => disclosureKey(env, id, "compaction");
  const row = h("div", "row compaction");
  row.dataset.id = id;
  // Without a summary there is nothing to open, so the line is no button.
  const plain = h("div", "compaction-line");
  const plainLabel = h("span", "compaction-label");
  plain.append(icon("layers", 14), plainLabel);
  const toggle = h("button", "compaction-line compaction-toggle");
  toggle.setAttribute("type", "button");
  const glyph = createDisclosureGlyph(14);
  const toggleLabel = h("span", "compaction-label");
  toggle.append(glyph.el, icon("layers", 14), toggleLabel);
  const error = h("div", "compaction-error");
  const body = h("div", "compaction-body md");
  body.id = allocateDomId("compaction-body");
  toggle.setAttribute("aria-controls", body.id);
  row.append(plain, toggle, error, body);

  const showHtml = markdownBody(body, env);
  let folds = false;
  const applyOpen = (): void => applyDisclosureOpen(folds && env.prefs.isOpen(key()), row, toggle, glyph, body);
  toggle.addEventListener("click", () => {
    env.prefs.setExplicit(key(), !env.prefs.isOpen(key()));
    applyOpen();
  });
  const update = (next: Item): void => {
    const label = String(next.label ?? "");
    folds = typeof next.text === "string" && next.text.trim() !== "";
    row.dataset.status = String(next.status ?? "");
    plain.hidden = folds;
    toggle.hidden = !folds;
    plainLabel.textContent = folds ? "" : label;
    toggleLabel.textContent = folds ? label : "";
    error.textContent = typeof next.error === "string" ? next.error : "";
    error.hidden = error.textContent === "";
    showHtml(folds ? String(next.html ?? "") : "");
    applyOpen();
  };
  update(item);
  return { el: row, update };
}
