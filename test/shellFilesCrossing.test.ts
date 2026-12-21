// 53-WR-11: the shell must tell the composition root *why* a Files drawer is
// closing. A widening crossing returns the region to the shell column while it
// stays open; only a user close retires it. Without the reason the root cannot
// tell the two apart and the view ends up "closed" while visibly open.

import assert from "node:assert/strict";
import { resolve } from "node:path";

import { loadWebviewModule, minimalContext, type Element } from "./support/fakeDom.js";

type ShellLike = {
  registerDrawer(key: string, label: string, element: Element): void;
  openDrawer(key: string): void;
  setFiles(open: boolean): void;
};

function mountShell(): { ctx: ReturnType<typeof minimalContext>; shell: ShellLike; reasons: Array<string | undefined>; resizing(narrow: boolean): void } {
  const ctx = minimalContext();
  let narrow = false;
  const resizeHandlers: Array<() => void> = [];
  (ctx.context as { window: unknown }).window = {
    addEventListener: (type: string, handler: () => void) => {
      if (type === "resize") resizeHandlers.push(handler);
    },
    removeEventListener: () => {},
    matchMedia: () => ({ get matches() { return narrow; }, addEventListener: () => {}, removeEventListener: () => {} }),
  };
  const reasons: Array<string | undefined> = [];
  const { createShell } = loadWebviewModule(ctx.context, resolve(__dirname, "../src/webapp/shell.js")) as {
    createShell(args: {
      root: Element;
      on: { onOpenDrawer?(key: string): void; onCloseDrawer?(reason?: string): void };
    }): ShellLike;
  };
  const shell = createShell({
    root: ctx.root,
    on: {
      onOpenDrawer: () => {},
      onCloseDrawer: (reason) => reasons.push(reason),
    },
  });
  shell.registerDrawer("files", "Files", ctx.mountPoint("files"));
  return {
    ctx,
    shell,
    reasons,
    resizing(next: boolean): void {
      narrow = next;
      for (const handler of resizeHandlers) handler();
    },
  };
}

describe("Files drawer crossing reason (53-WR-11)", () => {
  it("reports a widening crossing as widen, not a user close", () => {
    const h = mountShell();
    h.shell.setFiles(true);
    // Narrowing hosts the region in the drawer and asks the root to open it.
    h.resizing(true);
    h.shell.openDrawer("files");

    h.resizing(false);
    assert.deepEqual(h.reasons, ["widen"], "the root can keep the region open on a widen crossing");
  });
});
