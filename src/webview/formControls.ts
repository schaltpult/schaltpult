// Leaf form-control builders shared by the setup views and "Send later".

import { h } from "./dom.js";

/** A `<select>` with `(value, text)` options; no label means the row labels it. */
export function select<T extends string>(
  label: string | undefined,
  role: string,
  options: readonly (readonly [T, string])[],
  className?: string,
): HTMLSelectElement {
  const el = h("select", className) as HTMLSelectElement;
  if (label !== undefined) el.setAttribute("aria-label", label);
  el.dataset.role = role;
  for (const [value, text] of options) {
    const option = h("option") as HTMLOptionElement;
    option.value = value;
    option.textContent = text;
    el.append(option);
  }
  return el;
}

/** Inline form error line. */
export function errorLine(text: string): HTMLElement {
  const el = h("div", "cwd");
  el.textContent = text;
  return el;
}

/** A form row: caption, control and optional inline error. */
export function fieldWithError(label: string, input: HTMLElement, error?: string): HTMLElement {
  const row = h("label", "row");
  const caption = h("div");
  caption.textContent = label;
  row.append(caption, input);
  if (error !== undefined) row.appendChild(errorLine(error));
  return row;
}
