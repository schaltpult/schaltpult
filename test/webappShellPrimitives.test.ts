// Shared webapp shell primitives: modal frame, splitter binding, the Escape
// stack's close callbacks and the connection gate's prior-state restore.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom.js";

describe("modal frame", () => {
  it("wraps role, aria and backdrop click, and restores focus on close", () => {
    const env = minimalContext();
    const module = loadWebviewModule(
      env.context,
      join(__dirname, "..", "src", "webapp", "modal.js"),
    ) as {
      createModal(options: Record<string, unknown>): {
        element: Element;
        dialog: Element;
        open(): void;
        close(restoreFocus?: boolean): void;
        isOpen(): boolean;
      };
    };
    const make = (tag: string): Element => {
      const el = new Element(tag);
      el.ownerDocument = env.document;
      return el;
    };
    const opener = make("button");
    env.root.append(opener);
    opener.focus();
    let closed = 0;
    let first: Element;
    let second: Element;
    const modal = module.createModal({
      role: "dialog",
      backdropClassName: "palette-backdrop",
      backdropRole: "palette",
      dialogClassName: "palette",
      ariaLabel: "Test",
      preloaded: true,
      onRequestClose: () => { closed += 1; },
      tabStops: () => [first, second],
    });
    first = make("button");
    second = make("button");
    modal.dialog.append(first, second);
    assert.equal(modal.element.hidden, true, "preloaded modal starts hidden");
    assert.equal(modal.dialog.getAttribute("role"), "dialog");
    assert.equal(modal.dialog.getAttribute("aria-modal"), "true");
    assert.equal(modal.dialog.getAttribute("aria-label"), "Test");
    modal.open();
    assert.equal(modal.element.hidden, false);
    assert.equal(modal.isOpen(), true);
    first.focus();
    modal.dialog.dispatch("keydown", { key: "Tab" });
    assert.equal(env.document.activeElement, second, "Tab wraps forward");
    modal.dialog.dispatch("keydown", { key: "Tab" });
    assert.equal(env.document.activeElement, first, "Tab wraps from the last stop");
    modal.element.click();
    assert.equal(closed, 1, "a backdrop click asks to close");
    modal.close(true);
    assert.equal(modal.isOpen(), false);
    assert.equal(env.document.activeElement, opener, "closing restores the invoking focus");
  });
});

describe("splitter binding", () => {
  it("owns key stepping, drag clamping, persistence and aria attributes", () => {
    const env = minimalContext();
    const module = loadWebviewModule(
      env.context,
      join(__dirname, "..", "src", "webapp", "splitterBinding.js"),
    ) as {
      bindSplitter(options: Record<string, unknown>): { sync(): void };
    };
    const separator = new Element("div");
    separator.ownerDocument = env.document;
    env.root.append(separator);
    let value = 50;
    const persisted: number[] = [];
    module.bindSplitter({
      separator,
      axis: "x",
      dragSign: -1,
      keys: ["ArrowLeft", "ArrowRight", "Home"],
      min: 10,
      get: () => value,
      max: () => 100,
      step: (current: number, key: string) => key === "Home" ? 20 : key === "ArrowLeft" ? current + 8 : current - 8,
      clamp: (next: number) => Math.max(10, Math.min(100, next)),
      set: (next: number) => { value = next; },
      persist: () => { persisted.push(value); },
    });
    assert.equal(separator.getAttribute("aria-valuemin"), "10");
    assert.equal(separator.getAttribute("aria-valuemax"), "100");
    assert.equal(separator.getAttribute("aria-valuenow"), "50");
    assert.equal(separator.getAttribute("aria-valuetext"), "50 pixels");
    assert.equal(separator.dispatch("keydown", { key: "ArrowLeft" }), true);
    assert.equal(value, 58);
    assert.deepEqual(persisted, [58]);
    assert.equal(separator.dispatch("keydown", { key: "Tab" }), false, "other keys are ignored");
    separator.dispatch("pointerdown", { clientX: 100, pointerId: 2 });
    separator.dispatch("pointermove", { clientX: 60, pointerId: 2 });
    assert.equal(value, 98, "a left drag grows when dragSign is -1");
    separator.dispatch("pointerup", { pointerId: 2 });
    assert.equal(persisted.at(-1), 98);
    assert.equal(separator.pointerCaptures.length, 0, "pointer capture is released");
  });
});

describe("escape stack callbacks", () => {
  it("keeps the callback of the topmost surface and ignores order of opening", () => {
    const env = minimalContext();
    const module = loadWebviewModule(
      env.context,
      join(__dirname, "..", "src", "webapp", "escapeStack.js"),
    ) as {
      createEscapeStack(): {
        open(surface: string, onEscape?: () => void): void;
        close(surface: string): void;
        topmost(): string | undefined;
        topmostClose(): (() => void) | undefined;
        isOpen(surface: string): boolean;
      };
    };
    const stack = module.createEscapeStack();
    const closed: string[] = [];
    stack.open("launcher", () => { closed.push("launcher"); });
    stack.open("drawer", () => { closed.push("drawer"); });
    assert.equal(stack.topmost(), "drawer");
    stack.topmostClose()?.();
    assert.deepEqual(closed, ["drawer"]);
    stack.open("palette", () => { closed.push("palette"); });
    assert.equal(stack.topmost(), "palette");
    stack.close("palette");
    assert.equal(stack.topmost(), "drawer");
    stack.close("drawer");
    stack.close("launcher");
    assert.equal(stack.topmostClose(), undefined, "returned callbacks are gone with their surface");
  });
});

describe("connection gate prior state", () => {
  it("restores a control's own aria-disabled and removes only what the gate added", () => {
    const env = minimalContext();
    const module = loadWebviewModule(
      { ...env.context, Element },
      join(__dirname, "..", "src", "webapp", "connectionGating.js"),
    ) as {
      createConnectionGating(options: Record<string, unknown>): { apply(state: string): void; dispose(): void };
    };
    const pending = new Element("button");
    pending.ownerDocument = env.document;
    pending.setAttribute("aria-disabled", "true");
    const normal = new Element("button");
    normal.ownerDocument = env.document;
    env.root.append(pending, normal);
    const gating = module.createConnectionGating({
      root: env.root,
      controls: () => [pending, normal],
      composerInput: () => null,
    });
    gating.apply("reconnecting");
    assert.equal(pending.getAttribute("data-connection-inert"), "true");
    assert.equal(pending.getAttribute("aria-disabled"), "true");
    assert.equal(normal.getAttribute("data-connection-inert"), "true");
    assert.equal(normal.getAttribute("aria-disabled"), "true");
    gating.apply("live");
    assert.equal(pending.hasAttribute("data-connection-inert"), false);
    assert.equal(pending.getAttribute("aria-disabled"), "true", "the renderer's own pending state survives");
    assert.equal(normal.hasAttribute("data-connection-inert"), false);
    assert.equal(normal.hasAttribute("aria-disabled"), false, "only the gate's attribute is removed");
    gating.dispose();
  });
});
