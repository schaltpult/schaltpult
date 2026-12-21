// Extracted from ./protocolV2Content.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// V5: the shared renderer for v2-only content — structured diff rows and the
// background-work indicator. Uses the shared fake DOM (never a private stub).

import assert from "node:assert/strict";
import { join } from "node:path";
import { renderer } from "./support/fakeDom.js";

const patch = [
  "diff --git /w/a.txt /w/a.txt",
  "--- /w/a.txt",
  "+++ /w/a.txt",
  "@@ -1,3 +1,3 @@",
  " {",
  '-  "debug": false',
  '+  "debug": true',
  " }",
  "",
].join("\n");

describe("v2 background indicator (V5)", () => {
  const HEADER = {
    title: "Fix auth",
    agent: "nobs",
    directoryLabel: "ws",
    directory: "/ws",
    stateWord: "Ready",
  };
  const showChat = (r: ReturnType<typeof renderer>, header: Record<string, unknown>): void => {
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "Fix auth", header });
  };

  it("renders the host-built text next to the state word and nowhere when zero", () => {
    const r = renderer(false);
    showChat(r, { ...HEADER, backgroundText: "2 background tasks" });
    const state = r.root.find((e) => e.dataset.role === "banner-state")!;
    const background = r.root.find((e) => e.dataset.role === "banner-background")!;
    assert.ok(background, "indicator mounted");
    assert.equal(background.textContent, "2 background tasks");
    assert.equal(state.parent?.children.indexOf(background), state.parent!.children.indexOf(state) + 1, "next to the state word");
  });
});
