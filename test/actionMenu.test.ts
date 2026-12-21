// Shared action-menu unit tests: runs the COMPILED webview module
// (dist-test/src/webview/actionMenu.js) against the shared fake DOM harness.

import assert from "node:assert/strict";
import { join } from "node:path";
import type { ActionMenuItem } from "../src/webview/actionMenu.js";
import { Element, loadWebviewModule, minimalContext, type MinimalContext } from "./support/fakeDom.js";

type Options = {
  opener: Element;
  host: Element;
  items: readonly ActionMenuItem[];
  className: string;
  itemClassName: string;
  menuFor?: string;
  position?(menu: Element): void;
  outsideClickHost?: Element;
  canFocus?(): boolean;
  onClose?(): void;
};

type Menu = { close(): void; element: Element; contains(node: Element | null): boolean };

function create(ctx: MinimalContext, opts: Options): Menu {
  const module = loadWebviewModule(
    ctx.context,
    join(__dirname, "..", "src", "webview", "actionMenu.js"),
  ) as { createActionMenu(options: Options): Menu };
  return module.createActionMenu(opts);
}

function make(ctx: MinimalContext, tag: string): Element {
  const el = new Element(tag);
  el.ownerDocument = ctx.document;
  return el;
}

function setup(
  extra: Partial<Options> = {},
  items: readonly ActionMenuItem[] = [{ label: "Edit", run: () => {} }, { label: "Remove", run: () => {} }],
): { ctx: MinimalContext; host: Element; opener: Element; menu: Menu; closed: number[] } {
  const ctx = minimalContext();
  const host = make(ctx, "div");
  const opener = make(ctx, "button");
  ctx.root.append(host, opener);
  opener.setAttribute("aria-haspopup", "menu");
  const closed: number[] = [];
  const menu = create(ctx, {
    opener,
    host,
    items,
    className: "menu-popup",
    itemClassName: "menu-item",
    menuFor: "row-1",
    onClose: () => closed.push(1),
    ...extra,
  });
  return { ctx, host, opener, menu, closed };
}

function buttons(menu: Menu): Element[] {
  return menu.element.querySelectorAll("button");
}

describe("actionMenu (compiled module via shared fakeDom)", () => {
  it("renders role=menu, dataset.menuFor and menuitem buttons with tabindex -1", () => {
    const t = setup();
    const menu = t.menu.element;
    assert.equal(menu.getAttribute("role"), "menu");
    assert.equal(menu.dataset.menuFor, "row-1");
    assert.equal(menu.className, "menu-popup");
    assert.strictEqual(menu.parent, t.host, "appended to the supplied host");
    assert.deepEqual(buttons(t.menu).map((b) => b.textContent), ["Edit", "Remove"]);
    for (const button of buttons(t.menu)) {
      assert.equal(button.tag, "button");
      assert.equal((button as { type?: string }).type, "button");
      assert.equal(button.className, "menu-item");
      assert.equal(button.getAttribute("role"), "menuitem");
      assert.equal(button.getAttribute("tabindex"), "-1");
    }
    assert.strictEqual(t.menu.contains(buttons(t.menu)[1]), true);
    assert.strictEqual(t.menu.contains(t.host), false);
    assert.strictEqual(t.ctx.document.activeElement, buttons(t.menu)[0], "first item focused");
  });

  it("runs position after attaching, sets aria-expanded only with aria-haspopup, and focuses the first item", () => {
    let positionedIn: Element | undefined;
    const t = setup({ position: (menu) => { positionedIn = menu.parent; } });
    assert.strictEqual(positionedIn, t.host);
    assert.equal(t.opener.getAttribute("aria-expanded"), "true");

    const ctx = minimalContext();
    const host = make(ctx, "div");
    const opener = make(ctx, "button");
    ctx.root.append(host, opener);
    const menu = create(ctx, {
      opener,
      host,
      items: [{ label: "Only", run: () => {} }],
      className: "menu-popup",
      itemClassName: "menu-item",
    });
    assert.equal(opener.hasAttribute("aria-expanded"), false, "no aria-expanded without aria-haspopup");
    menu.close();
    assert.equal(opener.hasAttribute("aria-expanded"), false);
  });

  it("ArrowDown/ArrowUp wrap, Home/End jump, and the keydown is prevented", () => {
    const t = setup();
    const items = buttons(t.menu);
    const key = (name: string): boolean => t.menu.element.dispatch("keydown", { key: name });
    assert.equal(key("ArrowDown"), true);
    assert.strictEqual(t.ctx.document.activeElement, items[1]);
    assert.equal(key("ArrowDown"), true);
    assert.strictEqual(t.ctx.document.activeElement, items[0], "ArrowDown wraps to the first item");
    assert.equal(key("ArrowUp"), true);
    assert.strictEqual(t.ctx.document.activeElement, items[1], "ArrowUp wraps to the last item");
    key("End");
    assert.strictEqual(t.ctx.document.activeElement, items[1]);
    key("Home");
    assert.strictEqual(t.ctx.document.activeElement, items[0]);
  });

  it("Enter and Space click the focused item, or the first item when none is focused", () => {
    const ran: string[] = [];
    const items: ActionMenuItem[] = [
      { label: "First", run: () => ran.push("first") },
      { label: "Second", run: () => ran.push("second") },
    ];
    const t = setup({}, items);
    buttons(t.menu)[1].focus();
    assert.equal(t.menu.element.dispatch("keydown", { key: "Enter" }), true);
    assert.deepEqual(ran, ["second"]);
    assert.equal(t.menu.element.isConnected, false, "menu closes before run");
    assert.strictEqual(t.ctx.document.activeElement, t.opener);

    const space = setup({}, items);
    space.ctx.document.activeElement = null;
    assert.equal(space.menu.element.dispatch("keydown", { key: " " }), true);
    assert.deepEqual(ran, ["second", "first"]);
  });

  it("Escape prevents the default, stops propagation, closes and restores focus", () => {
    const t = setup();
    let hostKeydown = 0;
    t.host.addEventListener("keydown", () => { hostKeydown++; });
    assert.equal(t.menu.element.dispatchBubbling("keydown", { key: "Escape" }), true);
    assert.equal(hostKeydown, 0, "Escape never bubbles to the owning row/card");
    assert.equal(t.menu.element.isConnected, false);
    assert.strictEqual(t.ctx.document.activeElement, t.opener);
    assert.equal(t.opener.getAttribute("aria-expanded"), "false");
  });

  it("item clicks stop propagation and close before run()", () => {
    let ran = 0;
    let wasOpen = true;
    let hostClicks = 0;
    const t = setup({}, [{ label: "Go", run: () => { ran++; wasOpen = t.menu.element.isConnected; } }]);
    t.host.addEventListener("click", () => { hostClicks++; });
    buttons(t.menu)[0]!.dispatchBubbling("click");
    assert.equal(hostClicks, 0, "a menu choice never activates the owning row/card");
    assert.equal(ran, 1);
    assert.equal(wasOpen, false, "close() runs before the action");
  });

  it("returns focus to a connected opener, but not to a disconnected one or while canFocus blocks", () => {
    const connected = setup();
    connected.menu.close();
    assert.strictEqual(connected.ctx.document.activeElement, connected.opener);

    const detached = setup();
    detached.opener.remove();
    detached.menu.close();
    assert.notStrictEqual(detached.ctx.document.activeElement, detached.opener);

    const blocked = setup({ canFocus: () => false });
    blocked.menu.close();
    assert.notStrictEqual(blocked.ctx.document.activeElement, blocked.opener);
  });

  it("close is idempotent: one onClose call, no duplicate focus or DOM work", () => {
    const t = setup();
    t.menu.close();
    assert.equal(t.menu.element.parent, undefined);
    t.menu.close();
    t.menu.element.dispatch("keydown", { key: "Escape" });
    assert.deepEqual(t.closed, [1]);
    assert.equal(t.opener.getAttribute("aria-expanded"), "false");
  });

  it("outsideClickHost closes on outside clicks and keeps the menu on inside clicks", () => {
    const ctx = minimalContext();
    const outsideClickHost = make(ctx, "div");
    const host = make(ctx, "div");
    const opener = make(ctx, "button");
    ctx.root.append(outsideClickHost, opener);
    outsideClickHost.appendChild(host);
    const menu = create(ctx, {
      opener, host, outsideClickHost,
      items: [{ label: "Only", run: () => {} }],
      className: "menu-popup",
      itemClassName: "menu-item",
    });
    menu.element.dispatchBubbling("click");
    assert.equal(menu.element.isConnected, true, "inside clicks keep the menu open");
    outsideClickHost.dispatch("click"); // target = the list itself, outside the popup
    assert.equal(menu.element.isConnected, false, "outside clicks close the menu");
    assert.strictEqual(ctx.document.activeElement, opener);
  });
});
