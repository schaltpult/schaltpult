// 8F1: the saved/stale/refused status chip, shared by the configuration
// and settings drawers.

import { icon } from "../webview/icons.js";

const STATUS_OK = new Set(["saved", "removed", "current"]);
const STATUS_WARN = new Set(["stale", "refused", "partial"]);

/** 6.6: saved/stale/refused status lines wear the chip component and a glyph,
 * so the state never depends on colour alone. */
export function renderStatusChip(node: HTMLElement, text: string, result: string): void {
  node.dataset.result = result;
  node.replaceChildren();
  if (text === "") {
    node.classList.remove("acp-chip");
    delete node.dataset.tone;
    return;
  }
  node.classList.add("acp-chip");
  const glyph = STATUS_OK.has(result) ? "check" : STATUS_WARN.has(result) ? "triangle-alert" : undefined;
  if (glyph === undefined) delete node.dataset.tone;
  else {
    node.dataset.tone = glyph === "check" ? "ok" : "warn";
    node.append(icon(glyph, 14));
  }
  const label = document.createElement("span");
  label.textContent = text;
  node.append(label);
}
