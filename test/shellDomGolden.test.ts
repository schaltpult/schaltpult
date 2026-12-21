// R-3: the DOM `createShell` builds, serialised right after the call and compared with a golden
// recorded on the code before `createShell` was split into region builders. Each node carries its
// creation index, so a change in construction order fails as well as a change in the tree.
// Re-record with UPDATE_SHELL_DOM_GOLDEN=1.

import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolve } from "node:path";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom.js";

const GOLDEN = path.resolve(process.cwd(), "test", "fixtures", "shellDomGolden.json");

type Fields = Element & { tabIndex?: number; type?: string };

function serialise(node: Element, order: Map<Element, number>): unknown {
  const n = node as Fields;
  return {
    i: order.get(node) ?? null,
    tag: node.tag,
    id: node.id,
    cls: node.className,
    text: node.textContent,
    title: node.title,
    placeholder: node.placeholder,
    hidden: node.hidden,
    tabIndex: n.tabIndex ?? null,
    type: n.type ?? null,
    dataset: node.dataset,
    attrs: node.attrs,
    children: node.children.map(child => serialise(child, order)),
  };
}

function buildShell(): unknown {
  const ctx = minimalContext();
  const order = new Map<Element, number>();
  const doc = ctx.context.document as { createElement(tag: string): Element; createElementNS(ns: string, tag: string): Element };
  const create = doc.createElement.bind(doc);
  const createNs = doc.createElementNS.bind(doc);
  doc.createElement = (tag: string) => { const node = create(tag); order.set(node, order.size); return node; };
  doc.createElementNS = (ns: string, tag: string) => { const node = createNs(ns, tag); order.set(node, order.size); return node; };
  const { createShell } = loadWebviewModule(ctx.context, resolve(__dirname, "../src/webapp/shell.js")) as {
    createShell(args: { root: Element; on: Record<string, never> }): unknown;
  };
  createShell({ root: ctx.root, on: {} });
  return { created: order.size, root: serialise(ctx.root, order) };
}

describe("shell DOM golden (R-3)", () => {
  it("createShell builds the recorded DOM in the recorded order", () => {
    const actual = JSON.stringify(buildShell(), null, 1) + "\n";
    if (process.env.UPDATE_SHELL_DOM_GOLDEN === "1" || !existsSync(GOLDEN)) {
      writeFileSync(GOLDEN, actual);
      return;
    }
    assert.equal(actual, readFileSync(GOLDEN, "utf8"));
  });
});
