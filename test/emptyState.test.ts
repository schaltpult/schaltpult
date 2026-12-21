// Stage 6.1: the shared empty-state primitive. Every string is inert text and
// the icon is the shared SVG builder; the primitive owns no markup sink.

import assert from "node:assert/strict";
import { emptyState } from "../src/webapp/emptyState.js";
import { minimalContext, textOf, type Element } from "./support/fakeDom.js";

const GLOBAL = globalThis as { document?: unknown };
const ORIGINAL_DOCUMENT = GLOBAL.document;
afterEach(() => { GLOBAL.document = ORIGINAL_DOCUMENT; });

function* walk(node: Element): Generator<Element> {
  yield node;
  for (const child of node.children) yield* walk(child);
}

describe("emptyState (UI refresh stage 6)", () => {
  it("builds the icon, title, body, one primary action and the extra node", () => {
    const ctx = minimalContext();
    const doc = ctx.context.document as { createElement(tag: string): Element };
    GLOBAL.document = doc;
    let clicks = 0;
    let passed: unknown;
    const extra = doc.createElement("ul");
    extra.className = "probe-extra";

    const node = emptyState({
      icon: "file",
      title: "No file open",
      body: "Choose a file in the tree to read it.",
      action: { label: "Open Projects", role: "chat-empty-start", onClick: button => { clicks += 1; passed = button; } },
      extra: extra as unknown as HTMLElement,
    }) as unknown as Element;

    assert.equal(node.className, "acp-empty");
    const badge = node.querySelector(".acp-empty-icon")!;
    assert.equal(badge.getAttribute("aria-hidden"), "true");
    const svg = badge.querySelector("svg")!;
    assert.equal(svg.getAttribute("width"), "40");
    assert.equal(svg.getAttribute("height"), "40");
    const title = node.querySelector("h3")!;
    assert.equal(title.className, "acp-empty-title");
    assert.equal(title.textContent, "No file open");
    const body = node.querySelector("p")!;
    assert.equal(body.className, "acp-empty-body");
    assert.equal(body.textContent, "Choose a file in the tree to read it.");
    const action = node.querySelector("button")!;
    assert.equal(action.className, "acp-btn");
    assert.equal(action.dataset.variant, "primary");
    assert.equal(action.dataset.role, "chat-empty-start");
    assert.equal(action.textContent, "Open Projects");
    action.click();
    assert.equal(passed as unknown, action, "the caller receives the button it may mark busy");
    assert.equal(clicks, 1);
    assert.equal(node.querySelector(".acp-empty-extra")!.querySelector(".probe-extra"), extra);
  });

  it("keeps hostile copy inert and creates no element from it", () => {
    const ctx = minimalContext();
    const doc = ctx.context.document as { createElement(tag: string): Element };
    GLOBAL.document = doc;
    const node = emptyState({
      icon: "folder",
      title: "<img src=x onerror=alert(1)>",
      body: "<script>alert(2)</script><svg onload=alert(3)></svg>",
    }) as unknown as Element;

    assert.equal(textOf(node).includes("<script>alert(2)</script>"), true);
    assert.equal(textOf(node).includes("<img src=x onerror=alert(1)>"), true);
    for (const element of walk(node)) {
      assert.equal(element.tag.toLowerCase() === "script", false, "no script element is created");
      assert.equal(element.tag.toLowerCase() === "img", false, "no img element is created");
      assert.equal(element.tag.toLowerCase() === "a", false, "no link element is created");
      assert.equal(element.innerHTML, "", "no markup sink is used");
      for (const name of Object.keys(element.attrs)) {
        assert.doesNotMatch(name, /^on/i, `${name} is not an event handler`);
      }
    }
  });
});
