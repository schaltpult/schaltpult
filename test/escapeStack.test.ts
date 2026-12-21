// 47-06: Escape precedence is one closed union resolved top-down
// (menu → rename → confirm → search → drawer → launcher). A consumed Escape
// never reaches the chat renderer's cancel path.

import assert from "node:assert/strict";
import { createEscapeStack, type LocalSurface } from "../src/webapp/escapeStack.js";

describe("escape stack", () => {
  it("returns the topmost open surface in precedence order", () => {
    const stack = createEscapeStack();
    stack.open("drawer");
    stack.open("menu");
    assert.equal(stack.topmost(), "menu");
    assert.equal(stack.isOpen("menu"), true);
    stack.close("menu");
    assert.equal(stack.topmost(), "drawer");
    stack.close("drawer");
    assert.equal(stack.topmost(), undefined);
  });

  it("uses the full precedence table regardless of open order", () => {
    const order: LocalSurface[] = ["palette", "menu", "rename", "confirm", "search", "drawer", "launcher"];
    const expected: LocalSurface[] = [...order];
    const stack = createEscapeStack();
    for (const surface of [...order].reverse()) stack.open(surface);
    const topmost: LocalSurface[] = [];
    for (let surface = stack.topmost(); surface !== undefined; surface = stack.topmost()) {
      topmost.push(surface);
      stack.close(surface);
    }
    assert.deepEqual(topmost, expected);
  });

  it("is inert when empty and supports idempotent close", () => {
    const stack = createEscapeStack();
    assert.equal(stack.topmost(), undefined);
    stack.open("confirm");
    stack.open("confirm");
    stack.close("confirm");
    assert.equal(stack.topmost(), undefined);
  });

  it("tracks individual surfaces for open/closed state", () => {
    const stack = createEscapeStack();
    stack.open("rename");
    assert.equal(stack.isOpen("rename"), true);
    assert.equal(stack.isOpen("menu"), false);
    stack.close("rename");
    assert.equal(stack.isOpen("rename"), false);
  });
});
