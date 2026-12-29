// Shared DOM factories and write helpers for the webview and browser bundles.
// Browser-safe by design: no vscode, no node imports. `document` stays the
// ambient global read at call time so unit tests can install a fake harness.

/** Typed createElement shorthand; className is applied only when truthy.
 * `doc` defaults to the ambient `document` read at call time. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, doc: Document = document): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  return el;
}

/** A `<button>` with a text label; defaults to `type="button"`. */
export function button(label: string, opts: {
  className?: string;
  type?: "button" | "submit";
  role?: string;
  onClick?: () => void;
} = {}): HTMLButtonElement {
  const el = h("button", opts.className) as HTMLButtonElement;
  el.type = opts.type ?? "button";
  if (opts.role !== undefined) el.dataset.role = opts.role;
  el.textContent = label;
  if (opts.onClick !== undefined) el.addEventListener("click", opts.onClick);
  return el;
}

/** `h` plus an id. Unlike `h`, an empty-string id or class is applied as given. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, id?: string, cls?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (id !== undefined) node.id = id;
  if (cls !== undefined) node.className = cls;
  return node;
}

/** createElement plus property assignment and appended children. */
export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/** Write text only on change: an unconditional write replaces the child text
 * node, so per-snapshot work would grow with the number of rows. */
export function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/** Write title only on change. */
export function setTitle(el: HTMLElement, title: string): void {
  if (el.title !== title) el.title = title;
}

/** Collapse via the `hidden` attribute (never CSS `:empty`, never node
 * removal), so empty rows keep their identity across snapshots. */
export function toggleHidden(el: HTMLElement, empty: boolean): void {
  if (empty) {
    if (!el.hasAttribute("hidden")) el.setAttribute("hidden", "");
  } else if (el.hasAttribute("hidden")) {
    el.removeAttribute("hidden");
  }
}

/** The element children of `el` as a plain array snapshot. Typed once here so
 * callers need no `as unknown as` cast for the live `HTMLCollection`. */
export function childElements(el: Element): HTMLElement[] {
  return Array.from(el.children) as HTMLElement[];
}

/** `offsetHeight`, or 0 when the host element does not report one (layout-less
 * harnesses). */
export function offsetHeight(el: Element): number {
  return (el as HTMLElement).offsetHeight ?? 0;
}

/** `document.activeElement`, or `undefined` when the (fake) document has none. */
export function activeElement(doc: Document = document): Element | null | undefined {
  return (doc as { activeElement?: Element | null }).activeElement;
}
