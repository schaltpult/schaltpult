// The shared roving navigation arithmetic and helpers used by the settings
// scope switch, appearance groups, launcher cards and search results.

import assert from "node:assert/strict";
import { Element } from "./support/fakeDom.js";
import { rovingGroup, rovingNext, syncRoving } from "../src/webapp/roving.js";

const asHTMLElements = (items: readonly Element[]): HTMLElement[] => items as unknown as HTMLElement[];

describe("roving navigation helper", () => {
  it("moves with wrap on both axes and jumps to Home/End", () => {
    assert.equal(rovingNext("ArrowRight", 2, 3), 0);
    assert.equal(rovingNext("ArrowDown", 1, 3), 2);
    assert.equal(rovingNext("ArrowLeft", 0, 3), 2);
    assert.equal(rovingNext("ArrowUp", 2, 3), 1);
    assert.equal(rovingNext("Home", 2, 3), 0);
    assert.equal(rovingNext("End", 0, 3), 2);
    assert.equal(rovingNext("Enter", 1, 3), undefined);
    assert.equal(rovingNext("ArrowRight", 0, 0), undefined);
  });

  it("limits vertical lists to ArrowDown/ArrowUp/Home/End", () => {
    assert.equal(rovingNext("ArrowDown", 0, 2, "vertical"), 1);
    assert.equal(rovingNext("ArrowUp", 1, 2, "vertical"), 0);
    assert.equal(rovingNext("ArrowLeft", 0, 2, "vertical"), undefined);
    assert.equal(rovingNext("ArrowRight", 0, 2, "vertical"), undefined);
    assert.equal(rovingNext("Home", 1, 2, "vertical"), 0);
  });

  it("moves focus, activates and prevents default for a handled key", () => {
    const doc = { activeElement: null as Element | null };
    const items = [0, 1, 2].map(() => {
      const item = new Element("button");
      item.ownerDocument = doc;
      return item;
    });
    let prevented = false;
    let activated: number | undefined;
    const event = {
      key: "ArrowRight",
      preventDefault: () => { prevented = true; },
    } as unknown as KeyboardEvent;
    const handled = rovingGroup(event, {
      items: asHTMLElements(items),
      index: 1,
      activate: index => { activated = index; },
    });
    assert.equal(handled, true);
    assert.equal(prevented, true);
    assert.equal(doc.activeElement, items[2]);
    assert.equal(activated, 2);
  });

  it("ignores keys outside the group without preventing default", () => {
    const items = [new Element("button")];
    let prevented = false;
    const event = {
      key: "Enter",
      preventDefault: () => { prevented = true; },
    } as unknown as KeyboardEvent;
    assert.equal(rovingGroup(event, { items: asHTMLElements(items), index: 0 }), false);
    assert.equal(prevented, false);
  });

  it("mirrors the active index into aria-checked and the single tab stop", () => {
    const items = [new Element("button"), new Element("button")];
    syncRoving(asHTMLElements(items), 1, { checked: true });
    assert.deepEqual(items.map(item => item.getAttribute("aria-checked")), ["false", "true"]);
    assert.deepEqual(items.map(item => (item as unknown as { tabIndex: number }).tabIndex), [-1, 0]);
    syncRoving(asHTMLElements(items), 0);
    assert.deepEqual(items.map(item => (item as unknown as { tabIndex: number }).tabIndex), [0, -1]);
  });
});
