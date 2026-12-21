// Extracted from ./protocolBoundary.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// R01 (06.2-17 Task 1 tracer): CSS and wire DTOs do not share authorization
// ownership. The production stylesheet is extracted byte-for-byte into
// styles.ts and the wire DTOs into a browser-safe protocol.ts — this file
// pins both invariants against the real compiled panel.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { PANEL_STYLES } from "../src/webview/styles.js";
import { loadHostPanel, startChatted, flushTwice } from "./support/panelHostHarness.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

describe("R01 protocol boundary extraction", () => {
  it("the compatibility facade is gone and the wire DTO module owns no CSS body", () => {
    // N-5: the panelContract facade was deleted; importers use the owning modules.
    assert.equal(
      existsSync(path.resolve(__dirname, "../../src/webview/panelContract.ts")),
      false,
      "the panelContract facade must not return",
    );
    const wire = readFileSync(
      path.resolve(__dirname, "../../src/wire/protocol.ts"),
      "utf8",
    );
    assert.ok(!wire.includes(".btn-primary {"), "the wire DTO module must not embed the actual CSS body");
    assert.ok(wire.includes("export type HostMessage ="), "the wire DTO module owns the DTO unions");
  });

  it("tracer: built panel renders the extracted stylesheet bytes and roundtrips chat + recovery intents", async () => {
    const h = loadHostPanel();
    // Shell parity: the nonce'd style tag carries the EXACT extracted bytes.
    const html = h.html();
    assert.ok(html.includes('<style nonce="'), "CSP nonce'd style tag present");
    assert.ok(html.includes("Content-Security-Policy"), "CSP meta present");
    const open = html.indexOf('<style nonce="');
    const start = html.indexOf(">", open) + 1;
    const end = html.indexOf("</style>", start);
    assert.equal(
      sha(html.slice(start, end)),
      sha(PANEL_STYLES),
      "the built shell injects the extracted stylesheet bytes unchanged",
    );

    // Chat roundtrip: a validated chat/send reaches the mock agent and the
    // snapshot streams back (no prompt-error posted).
    const chatId = await startChatted(h);
    const promptErrors = h.posts.filter((p) => p.t === "prompt-error");
    assert.deepEqual(promptErrors, [], "normal validated chat/send roundtrips without rejection");

    // Recovery roundtrip: crashing the owning chat surfaces the recovery
    // surface and a validated reconnect intent acts on exactly that chat.
    h.toolsFor(chatId).crash({ code: 1, signal: null, stderr: "tracer crash" });
    await flushTwice();
    const crashed = h.posts.some(
      (p) => (p.t === "turn" && p.ready === false) || p.t === "crash",
    );
    assert.ok(crashed, "crash state reaches the renderer");
    await h.receive({ command: "chat/reconnect", chatId });
    await flushTwice();
    const views = h.posts.filter((p) => p.t === "view" && p.view === "show-chat");
    assert.ok(views.length >= 1, "validated reconnect re-establishes a chat view");
  });
});
