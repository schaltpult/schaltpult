// Queries over the message bar (2C) as it appears in the shared fake DOM, so
// renderer tests assert "the bar says X" in one way. Never a private stub.

import assert from "node:assert/strict";
import { findAll, textOf } from "./fakeDom.js";
import type { Element } from "./fakeDom.js";

/** The bar's root, or undefined when the mount has none. */
export function messageBar(root: Element): Element | undefined {
  return root.find((e) => e.dataset.role === "message-bar");
}

/** The one message on the collapsed line; undefined when the line says "No current messages". */
export function barLine(root: Element): { scope: string; text: string } | undefined {
  const bar = messageBar(root);
  const line = bar === undefined ? undefined : findAll(bar, "mbar-line")[0];
  if (line === undefined) return undefined;
  const text = findAll(line, "mbar-text")[0];
  if (text === undefined || text.classList.contains("mbar-quiet")) return undefined;
  const scope = findAll(line, "mbar-scope")[0]?.textContent ?? "";
  return { scope, text: text.textContent };
}

/** The text of every entry in the open or closed list's Current/Recent tab (the rendered one). */
export function barEntries(root: Element): string[] {
  const bar = messageBar(root);
  if (bar === undefined) return [];
  return findAll(bar, "mbar-entry")
    .filter((li) => !findAll(li, "mbar-quiet").length)
    .map((li) => {
      const scope = findAll(li, "mbar-scope")[0]?.textContent ?? "";
      const text = findAll(li, "mbar-text")[0];
      return `${scope}${text === undefined ? textOf(li) : text.textContent}`;
    });
}

/** Field markers currently attached anywhere under the mount. */
export function barMarkers(root: Element): Element[] {
  return findAll(root, "mbar-marker");
}

/** A button of the line or the list by its label ("Jump to", "Go to", ...). */
export function barButton(root: Element, label: string): Element | undefined {
  const bar = messageBar(root);
  return bar?.find((e) => e.tag === "button" && e.textContent === label);
}

/** Send the show-chat view frame every renderer suite opens a chat with. */
export function showChat(
  receiver: { receive(data: unknown): void },
  options: { chatId?: string; cwd?: string; bannerTitle?: string; [key: string]: unknown } = {},
): void {
  const { chatId = "c", cwd = "/ws", bannerTitle = "demo-agent", ...rest } = options;
  receiver.receive({ t: "view", view: "show-chat", chatId, cwd, bannerTitle, ...rest });
}

/** The model picker for `configId` under `scope`. */
export function pickerOf(scope: Element, configId: string): Element {
  const control = scope.find((e) => e.classList.contains("model-picker") && e.dataset.configId === configId);
  assert.ok(control, `missing picker for ${configId}`);
  return control;
}

/** Click the option in `configId`'s picker whose label is `label`. */
export function chooseOption(scope: Element, configId: string, label: string): void {
  const row = pickerOf(scope, configId).querySelectorAll(".model-picker-option")
    .find((option) => option.querySelector(".model-picker-option-label")?.textContent === label);
  assert.ok(row, `missing option ${label} for ${configId}`);
  row.click();
}
