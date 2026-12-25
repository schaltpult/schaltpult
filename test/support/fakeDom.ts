// Shared fake DOM (04-01 Task 1): extracted from test/streamAggregation.e2e.test.ts
// so renderer-level tests share one harness. Runs the COMPILED webview bundle
// (dist-test/src/vscode/main.js) inside node:vm — that is what makes renderer
// tests real.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { runInNewContext } from "node:vm";

type Listener = (event: { stopPropagation(): void; preventDefault(): void; key?: string; shiftKey?: boolean; clientY?: number }) => void;

export class Element {
  children: Element[] = [];
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  id = "";
  innerHTML = "";
  title = "";
  placeholder = "";
  /** Checkbox state (auto-approve toggle, elicitation forms — 05-03). */
  checked = false;
  /** <option> selected state (select/option semantics — 06.1). */
  selected = false;
  disabled = false;
  /** 51-06: the textarea's readOnly IDL property (the acceptance round trip
   * freezes the captured text without disabling the element). */
  readOnly = false;
  /** 47-07: the real DOM's `hidden` property (shell surfaces, search rows). */
  hidden = false;
  /** Inline styles (renderer sets style.height for the composer resize, UI-09).
   * 47-06: CSS custom properties go through setProperty in the real shell, so
   * the harness exposes the same two methods over the plain record. */
  style: Record<string, string> & {
    setProperty?(name: string, value: string): void;
    getPropertyValue?(name: string): string;
  } = {};
  /** 09-05: <input type=file> file list — the composer reads .files on change. */
  files?: { name: string; size: number; type?: string; arrayBuffer(): Promise<ArrayBuffer> }[];
  parent?: Element;
  /** Layout height used by scroll-metric math; tests grow rows by raising it. */
  offsetHeight = 20;
  scrollTop = 0;
  clientHeight = 1000;
  clientWidth = 1000;
  scrollLeft = 0;
  private scrollHeightOverride: number | null = null;
  /** Settable by tests; renderer focus() calls land here (activeElement tracking). */
  ownerDocument?: { activeElement: Element | null };
  private classes = new Set<string>();
  private listeners = new Map<string, Listener[]>();
  constructor(readonly tag: string) {
    const style = this.style;
    // Non-enumerable: tests treat style keys as the renderer's own inline
    // declarations, not the harness helpers.
    Object.defineProperty(style, "setProperty", {
      value: (name: string, value: string) => { style[name] = value; },
    });
    Object.defineProperty(style, "getPropertyValue", {
      value: (name: string) => style[name] ?? "",
    });
  }

  /** Content height: children's offsetHeight sum, or a manual test override. */
  get scrollHeight(): number {
    return this.scrollHeightOverride ?? this.children.reduce((n, c) => n + c.offsetHeight, 0);
  }
  set scrollHeight(v: number) { this.scrollHeightOverride = v; }

  /** Viewport rect approximation: content offset above this node minus every
   * ancestor's scrollTop. `top` is the only field the renderer reads; the
   * rest keep the shape a superset so future callers never hit a TypeError. */
  getBoundingClientRect(): { top: number; bottom: number; left: number; right: number } {
    let top = 0;
    let node: Element | undefined = this;
    while (node !== undefined) {
      const parent: Element | undefined = node.parent;
      if (parent !== undefined) {
        const index = parent.children.indexOf(node);
        for (let i = 0; i < index; i++) top += parent.children[i]!.offsetHeight;
        top -= parent.scrollTop;
      }
      node = parent;
    }
    return { top, bottom: top + this.offsetHeight, left: 0, right: this.clientWidth };
  }

  /** Real-DOM parity: parentElement mirrors parent (renderOptionsSurface /
   * renderLoadOverlay anchor lookups — 06.1 seam tests). */
  get parentElement(): Element | undefined { return this.parent; }
  /** Real-DOM parity: contains() — descendant-or-self test walking parents
 * (interactionForms focus-fallback checks, 06.2-25). */
  contains(other: Element | null | undefined): boolean {
    let cur: Element | undefined = other ?? undefined;
    while (cur !== undefined) {
      if (cur === this) return true;
      cur = cur.parent;
    }
    return false;
  }
  /** Real-DOM parity: parentNode alias (shared with parentElement). */
  get parentNode(): Element | undefined { return this.parent; }
  /** Real-DOM parity: previousElementSibling (agentsView WR-01 parent walk). */
  get previousElementSibling(): Element | null {
    if (!this.parent) return null;
    const i = this.parent.children.indexOf(this);
    return i > 0 ? this.parent.children[i - 1] : null;
  }
  /** Real-DOM parity: nextElementSibling (refreshed stderr-run merges, 3d.5). */
  get nextElementSibling(): Element | null {
    if (!this.parent) return null;
    const i = this.parent.children.indexOf(this);
    return i >= 0 && i < this.parent.children.length - 1 ? this.parent.children[i + 1] : null;
  }
  /** Real-DOM parity: firstChild (22-03 group-row chevron insertion). */
  get firstChild(): Element | null { return this.children[0] ?? null; }
  /** Harness document root marker — see isConnected (agentsView WR-03). */
  isRoot = false;
  /** Real-DOM parity: connectedness — true while attached to the harness
   * root, false once remove()d (even if descendants keep references). */
  get isConnected(): boolean {
    let cur: Element | undefined = this;
    while (cur !== undefined) {
      if (cur.isRoot) return true;
      cur = cur.parent;
    }
    return false;
  }

  private _value = "";
  private _valueAssigned = false;
  /** <select> semantics (06.1): value reflects the selected <option>; other
   * elements keep a plain settable field. Default selection is the first
   * option (browser behavior); an assigned value that matches no option
   * leaves the select empty — real-DOM parity (WR-03). */
  get value(): string {
    if (this.tag !== "select") return this._value;
    const opts = this.children.filter((c) => c.tag === "option");
    if (opts.length === 0) return this._value;
    const match = opts.find((o) => o.selected) ?? opts.find((o) => o.value === this._value);
    if (match !== undefined) return match.value;
    return this._valueAssigned ? "" : opts[0].value;
  }
  set value(v: string) {
    this._value = v;
    this._valueAssigned = true;
    if (this.tag === "select") {
      for (const o of this.children.filter((c) => c.tag === "option")) o.selected = o.value === v;
    }
  }

  private text = "";
  /** Assigning textContent replaces children (as in the real DOM). Real-DOM
   * parity (16 review WR-04): removed children are fully detached — clear
   * each child's `parent` so detached nodes (e.g. harvested cache rows)
   * report isConnected === false, like a real DOM. */
  get textContent(): string { return this.text; }
  set textContent(v: string) {
    this.text = v;
    // Real-DOM parity: clearing a scroll container clamps its scroll position.
    if (this.children.length > 0) this.scrollTop = 0;
    for (const c of this.children) c.parent = undefined;
    this.children = [];
  }

  get className(): string { return [...this.classes].join(" "); }
  set className(v: string) { this.classes = new Set(v.split(/\s+/).filter(Boolean)); }

  classList = {
    add: (...names: string[]) => names.forEach(n => this.classes.add(n)),
    remove: (...names: string[]) => names.forEach(n => this.classes.delete(n)),
    // Real-DOM parity: the optional `force` argument is additive/removal,
    // never an unconditional flip (08-04: renderer keyed patching relies on it).
    toggle: (name: string, force?: boolean) => {
      const on = force ?? !this.classes.has(name);
      if (on) this.classes.add(name);
      else this.classes.delete(name);
    },
    contains: (name: string) => this.classes.has(name),
  };

  getAttribute(name: string): string | null { return this.attrs[name] ?? null; }
  setAttribute(name: string, value: string): void { this.attrs[name] = value; }
  removeAttribute(name: string): void { delete this.attrs[name]; }
  hasAttribute(name: string): boolean { return name in this.attrs; }

  focus(): void { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  /** Real-DOM parity: blur clears focus only for the focused element. */
  blur(): void {
    if (this.ownerDocument?.activeElement === this) this.ownerDocument.activeElement = null;
  }
  /** 38 reveal seam: records scrollIntoView options; layout truth is proven
   * only in Chromium. */
  scrollCalls: Array<{ block?: string }> = [];
  /** 53 gap 2: whether the node was attached when scrollIntoView ran — a
   * detached marker performs no scroll in a real browser. */
  scrollConnected: boolean[] = [];
  scrollIntoView(options?: { block?: string }): void {
    this.scrollCalls.push({ ...options });
    this.scrollConnected.push(this.isConnected);
  }
  /** 39: focus-selects-text record (editable combobox). */
  selection: [number, number] | null = null;
  /** Real-DOM parity: text selection endpoints read/written through the IDL. */
  selectionStart?: number;
  selectionEnd?: number;
  select(): void { this.selection = [0, this.value.length]; this.selectionStart = 0; this.selectionEnd = this.value.length; }
  setSelectionRange(start: number, end: number): void { this.selection = [start, end]; this.selectionStart = start; this.selectionEnd = end; }
  /** 39: real-DOM parity — bubble through `parent`, stopping exactly when a
   * listener calls stopPropagation(). Returns whether any listener called
   * preventDefault() anywhere along the path, like the event's defaultPrevented. */
  dispatchBubbling(
    type: string,
    event: { key?: string; shiftKey?: boolean; clientY?: number; pointerId?: number } & Record<string, unknown> = {},
  ): boolean {
    let node: Element | undefined = this;
    let prevented = false;
    while (node !== undefined) {
      // IN-05: real DOM bubbling keeps the ORIGIN as event.target; pass it
      // explicitly so an ancestor listener never observes itself as the target.
      prevented = node.dispatch(type, event, this) || prevented;
      if (node.stoppedPropagation) return prevented;
      node = node.parent;
    }
    return prevented;
  }
  /** WR-07: pointer-capture recording (composer resize handle). */
  pointerCaptures: number[] = [];
  setPointerCapture(id: number): void { this.pointerCaptures.push(id); }
  releasePointerCapture(id: number): void { this.pointerCaptures = this.pointerCaptures.filter((x) => x !== id); }
  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  /** Real-DOM parity: removed listeners no longer fire on dispatch. */
  removeEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter(l => l !== listener));
  }
  /** Fires click/keydown listeners with a minimal stub event; returns true
   * when a listener called preventDefault. */
  /** 05-04 (CROSS-03): true when the last dispatch had stopPropagation called. */
  stoppedPropagation = false;
  dispatch(
    type: string,
    // 09.1-01: extra event fields (e.g. clipboardData on paste) ride through verbatim.
    event: { key?: string; shiftKey?: boolean; clientY?: number; pointerId?: number } & Record<string, unknown> = {},
    /** IN-05: bubbling keeps the origin node as target instead of the current one. */
    target?: Element,
  ): boolean {
    let stopped = false;
    let prevented = false;
    this.stoppedPropagation = false;
    // Real-DOM parity: activation behavior (click) is suppressed on disabled
    // form controls — listeners never fire.
    if (this.disabled && type === "click") return false;
    const e = {
      ...event,
      target: target ?? this,
      pointerId: event.pointerId ?? 1,
      // Real PointerEvent parity: these fields always exist on a real event.
      button: event.button ?? 0,
      isPrimary: event.isPrimary ?? true,
      pointerType: event.pointerType ?? "mouse",
      stopPropagation: () => { stopped = true; },
      preventDefault: () => { prevented = true; },
    };
    for (const listener of this.listeners.get(type) ?? []) listener(e as never);
    this.stoppedPropagation = stopped;
    return prevented;
  }
  click(): void { this.dispatch("click"); }

  appendChild(child: Element) {
    // Real-DOM parity: appending an existing child MOVES it (no duplicate).
    if (child.parent === this) this.children = this.children.filter(c => c !== child);
    child.parent = this;
    this.children.push(child);
    return child;
  }
  /** Real-DOM parity: a string argument becomes a text node. */
  append(...children: Element[]): void;
  append(...children: (Element | string)[]): void;
  append(...children: (Element | string)[]): void {
    children.forEach(child => {
      if (typeof child !== "string") { this.appendChild(child); return; }
      const text = new Element("#text");
      text.textContent = child;
      text.ownerDocument = this.ownerDocument;
      this.appendChild(text);
    });
  }
  /** Real-DOM parity: prepended nodes keep their argument order, and an
   * existing child is moved, never duplicated. */
  prepend(...children: Element[]): void {
    for (const child of children) if (child.parent !== undefined) child.remove();
    for (const child of children) child.parent = this;
    this.children = [...children, ...this.children];
  }
  insertBefore(child: Element, ref: Element | null) {
    // Real-DOM NotFoundError parity: the reference must be a child of the
    // receiver. Without this, wrapper bugs (e.g. \[data-role='bottom'\], 06.1 Pitfall 1)
    // silently append in tests and only misplace in production.
    if (ref !== null && ref.parent !== this) {
      throw new Error(`NotFoundError: insertBefore reference is not a child of this node (ref <${ref.tag}>)`);
    }
    if (child === ref) return child;
    if (child.parent) child.remove();
    child.parent = this;
    const at = ref === null ? this.children.length : this.children.indexOf(ref);
    this.children.splice(at < 0 ? this.children.length : at, 0, child);
    return child;
  }
  remove(): void {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter(c => c !== this);
    this.parent = undefined;
  }
  after(child: Element): void {
    if (!this.parent) return;
    if (child.parent) child.remove(); // real DOM `after` MOVES the node (detached from its prior position)
    child.parent = this.parent;
    this.parent.children.splice(this.parent.children.indexOf(this) + 1, 0, child);
  }
  replaceWith(next: Element) {
    assert.ok(this.parent);
    if (next.parent) next.remove(); // real DOM detaches `next` from its prior parent
    next.parent = this.parent;
    this.parent.children[this.parent.children.indexOf(this)] = next;
    this.parent = undefined; // real DOM orphans the replaced node
  }
  /** Real-DOM parity: replaceChildren() drops every child (detaching them) and
   * attaches the supplied nodes. The notice view's dispose() uses it. */
  replaceChildren(...nodes: Element[]): void {
    for (const child of this.children) child.parent = undefined;
    this.children = [];
    this.append(...nodes);
  }

  private matches(selector: string): boolean {
    // Real-DOM parity: a selector list matches any branch (56-13 form focus).
    if (selector.includes(",") && !selector.includes("(")) {
      return selector.split(",").some(part => this.matches(part.trim()));
    }
    const scope = selector.match(/^:scope > (.+)$/)?.[1];
    if (scope !== undefined) return this.matches(scope);
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    if (selector.startsWith(".")) return this.classes.has(selector.slice(1));
    // bare [attr="value"] selector (05-04 panel close-button query)
    const bareAttr = selector.match(/^\[([a-zA-Z-]+)=(?:["']([^"']*)["']|([^\]\s]+))\]$/);
    if (bareAttr) {
      const name = bareAttr[1];
      const value = bareAttr[2] ?? bareAttr[3];
      // data-* lives in the dataset record, not attrs (see the branch below).
      // Real-DOM parity: attribute data-toolcall-id ↔ dataset.toolCallId —
      // compare by dasherizing each dataset key (the reverse map is lossy).
      const dasherize = (s: string) => s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
      return name.startsWith("data-")
        ? Object.keys(this.dataset).some(
            (k) => dasherize(k) === name.slice(5) && this.dataset[k] === value,
          )
        : this.attrs[name] === value;
    }
    // tag[attr="value"] — e.g. input[type="checkbox"] (05-03 card queries)
    const attrSel = selector.match(/^([a-zA-Z][a-zA-Z0-9]*)\[([a-zA-Z-]+)="([^"]*)"\]$/);
    if (attrSel) return this.tag === attrSel[1] && this.attrs[attrSel[2]] === attrSel[3];
    // Existence form: `input[data-field-name]` / `[data-role]` (56-13 form
    // focus). Real DOM matches the attribute, not dataset.id only.
    const dataExists = selector.match(/^(?:([a-zA-Z][a-zA-Z0-9]*))?\[data-([a-zA-Z-]+)\]$/);
    if (dataExists) {
      if (dataExists[1] !== undefined && this.tag !== dataExists[1]) return false;
      const name = dataExists[2];
      const dasherize = (s: string) => s.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
      return Object.keys(this.dataset).some(k => dasherize(k) === name);
    }
    if (/^[a-zA-Z][a-zA-Z0-9]*$/.test(selector)) return this.tag === selector; // bare tag name
    const dataId = selector.match(/(?:^|\[)data-id="?([^"\]]+)"?\]?$/)?.[1] ??
      selector.match(/^data-id="(.*)"$/)?.[1];
    if (dataId !== undefined) return this.dataset.id === dataId;
    return false;
  }
  querySelector(selector: string): Element | undefined {
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return undefined;
  }
  querySelectorAll(selector: string): Element[] {
    const out: Element[] = [];
    for (const child of this.children) {
      if (child.matches(selector)) out.push(child);
      out.push(...child.querySelectorAll(selector));
    }
    return out;
  }

  /** Depth-first self-inclusive predicate search (test-side queries). */
  find(predicate: (el: Element) => boolean): Element | undefined {
    if (predicate(this)) return this;
    for (const child of this.children) { const found = child.find(predicate); if (found) return found; }
    return undefined;
  }

  /** Real-DOM parity (13-03): ancestor-or-self selector walk — renderer-side
   * popup/outside-click tests use it on the shared harness, never a stub. */
  closest(selector: string): Element | null {
    let cur: Element | undefined = this;
    while (cur !== undefined) {
      if (cur.matches(selector)) return cur;
      cur = cur.parent;
    }
    return null;
  }
}

/** Concatenated text content of a subtree (the fake DOM's textContent is
 * element-local, matching the real setter's replace-children semantics). */
export function textOf(el: Element): string {
  return el.textContent + el.children.map(textOf).join("");
}

/** Every descendant-or-self whose class list contains `cls` (walk order). */
export function findAll(el: Element, cls: string): Element[] {
  const out: Element[] = [];
  const walk = (node: Element): void => {
    if (node.className.split(/\s+/).includes(cls)) out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(el);
  return out;
}

/** IN-03: the one minimal renderer context for direct component mounts.
 * Private `document`/`window` objects in test files are the drift surface
 * AGENTS.md warns about — extend this helper instead. */
export interface MinimalContext {
  context: Record<string, unknown>;
  document: {
    activeElement: Element | null;
    getElementById(id: string): Element | undefined;
    /** 8F5: document-level listeners (the palette's Ctrl-K) with a dispatcher. */
    addEventListener(type: string, listener: (event: Record<string, unknown>) => void): void;
    removeEventListener(type: string, listener: (event: Record<string, unknown>) => void): void;
    readonly body: Element;
  };
  root: Element;
  /** 47-01: attach a fresh mount point under the harness root (multi-root
   * component mounts share one document and one activeElement tracker). */
  mountPoint(role: string): Element;
  /** Fire every live ResizeObserver callback, as a layout change would. */
  resize(): void;
  /** 8F5: fire a document-level listener; returns true when preventDefault ran. */
  dispatchDocument(type: string, event?: Record<string, unknown>): boolean;
}

export function minimalContext(): MinimalContext {
  const app = new Element("div");
  app.id = "app";
  app.isRoot = true;
  const body = new Element("body");
  const documentListeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
  const addDocumentListener = (type: string, listener: (event: Record<string, unknown>) => void): void => {
    documentListeners.set(type, [...(documentListeners.get(type) ?? []), listener]);
  };
  const removeDocumentListener = (type: string, listener: (event: Record<string, unknown>) => void): void => {
    documentListeners.set(type, (documentListeners.get(type) ?? []).filter(l => l !== listener));
  };
  const doc = {
    activeElement: null as Element | null,
    getElementById: (id: string) => find(app, id),
    addEventListener: addDocumentListener,
    removeEventListener: removeDocumentListener,
    body,
  };
  body.ownerDocument = doc;
  app.ownerDocument = doc; // real-DOM parity: the mount root can receive focus
  const find = (el: Element, id: string): Element | undefined =>
    (el.id === id || el.dataset.role === id) ? el : el.children.map((child) => find(child, id)).find(Boolean);
  const observers: { callback: () => void; disconnected: boolean }[] = [];
  class FakeResizeObserver {
    private readonly record: { callback: () => void; disconnected: boolean };
    constructor(callback: () => void) {
      this.record = { callback, disconnected: false };
      observers.push(this.record);
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void { this.record.disconnected = true; }
  }
  return {
    context: {
      HTMLElement: Element,
      // Real-browser parity: web modules mint opaque ids with getRandomValues.
      crypto: globalThis.crypto,
      AbortController: globalThis.AbortController,
      AbortSignal: globalThis.AbortSignal,
      // 8F7: the projects surface reads an <input> with `instanceof` (server
      // directory field); the harness element is the node type.
      HTMLInputElement: Element,
      document: {
        get activeElement(): Element | null { return doc.activeElement; },
        hasFocus: () => false,
        body,
        addEventListener: addDocumentListener,
        removeEventListener: removeDocumentListener,
        createElement: (tag: string) => {
          const el = new Element(tag);
          el.ownerDocument = doc;
          return el;
        },
        createElementNS: (_ns: string, tag: string) => {
          const el = new Element(tag);
          el.ownerDocument = doc;
          return el;
        },
        // Real-DOM parity: renderers insert untrusted text as text nodes
        // (53-03 filesView); a private stub for this is the drift AGENTS.md bans.
        createTextNode: (text: string) => {
          const el = new Element("#text");
          el.textContent = text;
          el.ownerDocument = doc;
          return el;
        },
        getElementById: (id: string) => find(app, id),
        querySelectorAll: (selector: string) => app.querySelectorAll(selector),
      },
      window: {
        matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      },
      ResizeObserver: FakeResizeObserver,
    },
    document: doc,
    root: app,
    mountPoint(role: string): Element {
      const el = new Element("div");
      el.dataset.role = role;
      app.appendChild(el);
      return el;
    },
    resize(): void {
      for (const observer of observers) if (!observer.disconnected) observer.callback();
    },
    dispatchDocument(type: string, event: Record<string, unknown> = {}): boolean {
      let prevented = false;
      const e = {
        ...event,
        type,
        preventDefault: () => { prevented = true; },
        stopPropagation: () => {},
      };
      for (const listener of documentListeners.get(type) ?? []) listener(e);
      return prevented;
    },
  };
}

/** Deep structural serialization for renderer-convergence comparisons (R5):
 * tag, id, class, text, html, dataset, and children, recursively. */
export function serializeTree(el: Element): string {
  return JSON.stringify([el.tag, el.id, el.className, el.textContent ?? null, el.innerHTML ?? null,
    el.dataset, el.attrs, el.children.map(serializeTree)]);
}

/** Wraps a host→renderer (VM) dispatch so a renderer exception fails the
 * running test immediately with its real stack. Unwrapped, the exception
 * propagates into the panel's async flow, kills it silently, and every
 * awaited gate times out (10s per test). */
export function failFastRendererDispatch(
  dispatch: (event: { data: unknown }) => void,
): (data: unknown) => void {
  return (data: unknown) => {
    try {
      dispatch({ data });
    } catch (err) {
      process.nextTick(() => { throw err; });
    }
  };
}

/** Test seam: boots the VS Code entry with the native (legacy) chat presentation instead of the
 * refreshed one it ships with. Exists only while the legacy renderer branches do. */
export const NATIVE_PRESENTATION: Readonly<Record<string, Record<string, unknown>>> = { "/webview/presentation.js": { CHAT_PRESENTATION: {} } };

/** Minimal CommonJS vm loader for the compiled webview bundle: main.js
 * requires ./statusBar — relative imports are loaded into the SAME context so
 * the ambient `document` is identical for every module (a plain require would
 * run them outside the sandbox). */
/** Real-browser parity; a waiting timer never holds the test process. */
const TIMERS = {
  setTimeout: (run: () => void, ms?: number) => { const timer = setTimeout(run, ms); timer.unref(); return timer; },
  clearTimeout: (timer?: NodeJS.Timeout) => clearTimeout(timer),
};

export function loadWebviewModule(
  suppliedContext: Record<string, unknown>,
  file = join(__dirname, "..", "..", "src", "vscode", "main.js"),
  /** Replacement exports for modules by resolved path suffix (test seam). */
  overrides: Readonly<Record<string, Record<string, unknown>>> = {},
): Record<string, unknown> {
  // Per-VM cache keyed by resolved file, holding the module wrapper (not its
  // initial exports) so a module that reassigns module.exports is still cached
  // and re-requires return the final object. Resolution is relative to the
  // IMPORTING file, matching CommonJS semantics for nested requires.
  const context = { ...TIMERS, ...suppliedContext };
  const loaded = new Map<string, { exports: Record<string, unknown> }>();
  const ctxRequire = (id: string, importer: string): unknown => {
    if (!id.startsWith(".")) return require(id);
    const f = resolve(dirname(importer), id.replace(/\.js$/, "") + ".js");
    const replaced = Object.entries(overrides).find(([suffix]) => f.endsWith(suffix));
    if (replaced !== undefined) return replaced[1];
    if (!loaded.has(f)) {
      const m = { exports: {} as Record<string, unknown> };
      loaded.set(f, m);
      runInNewContext(readFileSync(f, "utf8"), { ...context, require: (dep: string) => ctxRequire(dep, f), module: m, exports: m.exports });
    }
    return loaded.get(f)!.exports;
  };
  const m = { exports: {} as Record<string, unknown> };
  runInNewContext(readFileSync(file, "utf8"), { ...context, require: (dep: string) => ctxRequire(dep, file), module: m, exports: m.exports });
  // 37-01: expose the module's exports so a direct-mount test can drive the
  // real compiled component; every existing caller ignores the return value.
  return m.exports;
}

/** Loads the compiled webview bundle against the fake DOM and primes the chat view. */
export function renderer(
  prime = true,
  initialState: Record<string, unknown> = {},
  /** 15-01: per-test matchMedia stub result (prefers-reduced-motion control). */
  mediaMatches = false,
  /** 15-03: per-test body class control (vscode-reduce-motion signal). */
  reduceMotionBodyClass = false,
  /** The VS Code entry mounts the refreshed chat. The harness defaults to the native (legacy)
   * presentation so the tests of the legacy renderer branches keep running until those
   * branches are deleted; pass "refreshed" to boot the entry exactly as shipped. */
  presentation: "native" | "refreshed" = "native",
  /** Further globals of the page, such as frames the test draws itself. */
  globals: Record<string, unknown> = {},
): {
  receive: (data: unknown) => void;
  rows: () => Element[];
  sent: Record<string, unknown>[];
  /** Webview persisted state (vscode.setState sink — composer height, UI-09). */
  state: Record<string, unknown>;
  document: { activeElement: Element | null; getElementById(id: string): Element | undefined };
  root: Element;
  /** 16-04: mid-lifetime reduced-motion transition control — the renderer
  * reads the knobs at render time, so a later setMotion() flip reaches the
  * next render exactly like a live OS setting change would. */
  setMotion: (patch: Partial<{ media: boolean; bodyClass: boolean }>) => void;
} {
  const app = new Element("div"); app.id = "app"; app.isRoot = true;
  const doc = { activeElement: null as Element | null, getElementById: (id: string) => find(app, id) };
  const find = (el: Element, id: string): Element | undefined =>
    (el.id === id || el.dataset.role === id) ? el : el.children.map(child => find(child, id)).find(Boolean);
  const sent: Record<string, unknown>[] = [];
  const state: Record<string, unknown> = { ...initialState };
  const motion = { media: mediaMatches, bodyClass: reduceMotionBodyClass };
  let receive!: (event: { data: unknown }) => void;
  const moduleContext: Record<string, unknown> = {
    ...globals,
    // Real-DOM parity: `x instanceof HTMLElement` must not throw in the VM
    // (56-13 form focus). Harness elements are the node type.
    HTMLElement: Element,
    acquireVsCodeApi: () => ({
      postMessage: (m: Record<string, unknown>) => { sent.push(m); },
      getState: () => ({ ...state }),
      setState: (s: Record<string, unknown>) => { Object.assign(state, s); },
    }),
    document: {
      // Real-DOM parity: the renderer reads document.activeElement for
      // focus capture/restore (06.2-24) — delegate to the harness tracker.
      get activeElement(): Element | null { return doc.activeElement; },
      hasFocus: () => false,
      body: {
        classList: { contains: (c: string) => c === "vscode-reduce-motion" && motion.bodyClass },
      },
      createElement: (tag: string) => {
        const el = new Element(tag);
        el.ownerDocument = doc;
        return el;
      },
      createElementNS: (_ns: string, tag: string) => {
        const el = new Element(tag);
        el.ownerDocument = doc;
        return el;
      },
      createTextNode: (text: string) => {
        const el = new Element("#text");
        el.textContent = text;
        el.ownerDocument = doc;
        return el;
      },
      getElementById: (id: string) => find(app, id),
      querySelectorAll: (selector: string) => app.querySelectorAll(selector),
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    window: {
      innerWidth: 1000,
      innerHeight: 800,
      addEventListener: (type: string, handler: typeof receive) => { if (type === "message") receive = handler; },
      matchMedia: (query: string) => ({
        matches: query.includes("prefers-reduced-motion") && motion.media,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    },
  };
  loadWebviewModule(moduleContext, undefined, presentation === "native" ? NATIVE_PRESENTATION : {});
  if (prime) receive({ data: { t: "view", view: "show-chat", chatId: "c", cwd: "/ws" } });
  return {
    receive: (data: unknown) => receive({ data }),
    rows: () => find(app, "timeline")!.children,
    sent, state, document: doc, root: app,
    setMotion: (patch) => { Object.assign(motion, patch); },
  };
}

/** 06.3-04/47-02: boots the compiled OVERVIEW entry bundle
 * (dist-test/src/vscode/overviewEntry.js) — same harness, parameterized bundle
 * path (no private stubs, no copy-pasted context). The overview document has
 * its own #app mount (§11.2 independent view lifetime); entry side effects send
 * overview/ready and render the loading state on load. */
export function overviewRenderer(bundle = join(__dirname, "..", "..", "src", "vscode", "overviewEntry.js")): {
  /** Host → overview message ({ t: "overview", snapshot }). */
  receive: (data: unknown) => void;
  /** Intents posted through acquireVsCodeApi. */
  sent: Record<string, unknown>[];
  document: { activeElement: Element | null; getElementById(id: string): Element | undefined };
  root: Element;
} {
  const app = new Element("div"); app.id = "app"; app.isRoot = true;
  const doc = { activeElement: null as Element | null, getElementById: (id: string) => find(app, id) };
  const find = (el: Element, id: string): Element | undefined =>
    (el.id === id || el.dataset.role === id) ? el : el.children.map(child => find(child, id)).find(Boolean);
  const sent: Record<string, unknown>[] = [];
  let receive!: (event: { data: unknown }) => void;
  loadWebviewModule({
    acquireVsCodeApi: () => ({
      // vm-realm objects fail strict deepEqual against main-realm literals;
      // intents are plain JSON, so clone them across the boundary.
      postMessage: (m: Record<string, unknown>) => { sent.push(JSON.parse(JSON.stringify(m)) as Record<string, unknown>); },
      getState: () => ({}),
      setState: () => {},
    }),
    document: {
      get activeElement(): Element | null { return doc.activeElement; },
      hasFocus: () => false,
      createElement: (tag: string) => {
        const el = new Element(tag);
        el.ownerDocument = doc;
        return el;
      },
      createElementNS: (_ns: string, tag: string) => {
        const el = new Element(tag);
        el.ownerDocument = doc;
        return el;
      },
      getElementById: (id: string) => find(app, id),
    },
    window: { addEventListener: (type: string, handler: (event: { data: unknown }) => void) => { if (type === "message") receive = handler; } },
  }, bundle);
  return { receive: (data: unknown) => receive({ data }), sent, document: doc, root: app };
}

/** 13-01/47-01: boots the compiled AGENTS entry bundle (dist-test/src/webview/
 * agentsEntry.js) — same harness shape as overviewRenderer, parameterized
 * bundle path. Entry side effects post agents/ready and mount on #app. */
export function agentsRenderer(bundle = join(__dirname, "..", "..", "src", "vscode", "agentsEntry.js")): {
  /** Host → agents message ({ t: "agents", snapshot }). */
  receive: (data: unknown) => void;
  /** Intents posted through acquireVsCodeApi. */
  sent: Record<string, unknown>[];
  document: { activeElement: Element | null; getElementById(id: string): Element | undefined };
  root: Element;
} {
  const app = new Element("div"); app.id = "app"; app.isRoot = true;
  const doc = { activeElement: null as Element | null, getElementById: (id: string) => find(app, id) };
  const find = (el: Element, id: string): Element | undefined =>
    (el.id === id || el.dataset.role === id) ? el : el.children.map(child => find(child, id)).find(Boolean);
  const sent: Record<string, unknown>[] = [];
  let receive!: (event: { data: unknown }) => void;
  loadWebviewModule({
    acquireVsCodeApi: () => ({
      postMessage: (m: Record<string, unknown>) => { sent.push(JSON.parse(JSON.stringify(m)) as Record<string, unknown>); },
      getState: () => ({}),
      setState: () => {},
    }),
    document: {
      get activeElement(): Element | null { return doc.activeElement; },
      hasFocus: () => false,
      createElement: (tag: string) => {
        const el = new Element(tag);
        el.ownerDocument = doc;
        return el;
      },
      createElementNS: (_ns: string, tag: string) => {
        const el = new Element(tag);
        el.ownerDocument = doc;
        return el;
      },
      getElementById: (id: string) => find(app, id),
    },
    window: { addEventListener: (type: string, handler: (event: { data: unknown }) => void) => { if (type === "message") receive = handler; } },
  }, bundle);
  return { receive: (data: unknown) => receive({ data }), sent, document: doc, root: app };
}
