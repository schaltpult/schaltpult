import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext, type MinimalContext } from "./support/fakeDom.js";

type Panel = {
  open(): void;
  close(): void;
  isOpen(): boolean;
  readonly refs: { value: number } | undefined;
  dispose(): void;
};
type Options = {
  container: Element;
  inert?: Element;
  build(close: () => void): { root: Element; refs: { value: number } };
  onOpen?(refs: { value: number }): void;
  onUnmount?(refs: { value: number }): void;
  restoreFocus(): void;
  ignoreImeOnEscape?: boolean;
};

function load(ctx: MinimalContext): (opts: Options) => Panel {
  const mod = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/overlayPanel.js")) as {
    createOverlayPanel(opts: Options): Panel;
  };
  return mod.createOverlayPanel;
}

function make(ctx: MinimalContext, tag: string): Element {
  const el = new Element(tag);
  el.ownerDocument = ctx.document;
  return el;
}

describe("overlayPanel", () => {
  it("marks the covered surface inert while open and restores focus only on close", () => {
    const ctx = minimalContext();
    const create = load(ctx);
    const container = ctx.mountPoint("container");
    const transcript = ctx.mountPoint("transcript");
    let restored = 0;
    let opened = 0;
    let unmounted: { value: number } | undefined;
    let root!: Element;
    const panel = create({
      container,
      inert: transcript,
      build: () => ({ root, refs: { value: 7 } }),
      onOpen: (refs) => { opened = refs.value; },
      onUnmount: (refs) => { unmounted = refs; },
      restoreFocus: () => { restored++; },
    });
    root = make(ctx, "div");
    assert.equal(panel.isOpen(), false);
    assert.equal(transcript.getAttribute("inert"), null);

    panel.open();
    assert.equal(panel.isOpen(), true);
    assert.strictEqual(root.parent, container);
    assert.equal(transcript.getAttribute("inert"), "");
    assert.equal(panel.refs?.value, 7);
    assert.equal(opened, 7);

    assert.equal(root.dispatch("keydown", { key: "Escape" }), true);
    assert.equal(panel.isOpen(), false);
    assert.equal(root.parent, undefined);
    assert.equal(transcript.getAttribute("inert"), null);
    assert.equal(panel.refs, undefined);
    assert.equal(unmounted?.value, 7);
    assert.equal(restored, 1);

    panel.open();
    panel.dispose();
    assert.equal(panel.isOpen(), false);
    assert.equal(transcript.getAttribute("inert"), null);
    assert.equal(restored, 1, "dispose leaves focus alone");
  });

  it("leaves the covered surface active when inert is not opted in", () => {
    const ctx = minimalContext();
    const create = load(ctx);
    const container = ctx.mountPoint("container");
    const transcript = ctx.mountPoint("transcript");
    const root = make(ctx, "div");
    const panel = create({
      container,
      build: () => ({ root, refs: { value: 1 } }),
      restoreFocus: () => {},
    });
    panel.open();
    assert.equal(transcript.getAttribute("inert"), null);
    panel.close();
    assert.equal(transcript.getAttribute("inert"), null);
  });

  it("ignores Escape while an IME is composing when opted in", () => {
    const ctx = minimalContext();
    const create = load(ctx);
    const container = ctx.mountPoint("container");
    const root = make(ctx, "div");
    let restored = 0;
    const panel = create({
      container,
      build: () => ({ root, refs: { value: 1 } }),
      restoreFocus: () => { restored++; },
      ignoreImeOnEscape: true,
    });
    panel.open();
    assert.equal(root.dispatch("keydown", { key: "Escape", isComposing: true }), false);
    assert.equal(panel.isOpen(), true);
    assert.equal(root.dispatch("keydown", { key: "Escape" }), true);
    assert.equal(panel.isOpen(), false);
    assert.equal(restored, 1);
  });
});
