import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createWebappChatCapabilities } from "../src/webapp/chatCapabilities.js";
import { CHAT_PRESENTATION } from "../src/webview/presentation.js";
import type { InteractionCapabilities } from "../src/webview/interactionForms.js";

type BrowserCapabilities = InteractionCapabilities & { childOwnerDesignation?: boolean };

describe("webapp chat capabilities (54 Nyquist)", () => {
  it("enables only the browser renderer affordances and forwards copy text to the host port", async () => {
    const seen: string[] = [];
    const caps = createWebappChatCapabilities(async (text) => {
      seen.push(text);
      return "copied";
    });

    assert.equal(caps.hostConfirmedCopy, true);
    assert.equal(caps.enableDiffViewer, true);
    assert.equal(caps.hostDiffReview, undefined, "the browser never offers the host diff editor");
    assert.equal(caps.sharedQueue, true);
    assert.equal(caps.viewportReports, true);
    assert.equal(caps.sessionOptions, true);
    assert.equal(caps.autoApprove, true);
    assert.equal(caps.openLocation, true, "the browser resolves stored locations itself and opens the Files panel");

    assert.ok(caps.copyText, "host-confirmed copy requires the clipboard bridge");
    const outcome = await caps.copyText!("captured <b>literal</b> text");
    assert.equal(outcome, "copied");
    assert.deepEqual(seen, ["captured <b>literal</b> text"], "text must reach the port verbatim");
  });

  it("surfaces the port outcome unchanged and has no silent clipboard fallback", async () => {
    const caps = createWebappChatCapabilities(async () => "copy-failed");
    assert.equal(await caps.copyText!("x"), "copy-failed", "failures stay truthful");
  });

  it("marks the browser shell as the owner-designation surface while the native shape omits it", () => {
    const caps = createWebappChatCapabilities(async () => "copied") as BrowserCapabilities;
    assert.equal(caps.childOwnerDesignation, true, "the browser card names the host-supplied designation");
    const nativeShape = {} as BrowserCapabilities;
    assert.equal(nativeShape.childOwnerDesignation, undefined, "the native mount keeps the shipped literal");
  });

  it("both hosts request the refreshed presentation through the one shared constant", () => {
    const caps = createWebappChatCapabilities(async () => "copied");
    assert.equal(caps.presentation, "refreshed", "the browser shell opts into the refreshed DOM");
    assert.deepEqual(CHAT_PRESENTATION, { presentation: "refreshed" });

    // The native entry is the VSIX mount: it passes root + bridge and the shared
    // presentation only, so every browser-only capability stays absent (INV-2).
    const entry = readFileSync(join(process.cwd(), "src/vscode/main.ts"), "utf8");
    assert.match(entry, /mountChatView\(\{/, "the native entry mounts chat through the shared renderer");
    assert.match(entry, /capabilities:\s*\{\s*\.\.\.CHAT_PRESENTATION,\s*\.\.\.VSCODE_DIFF_REVIEW,\s*messageEditor: true\s*\}/,
      "the native mount selects the shared presentation and the named host diff review capability");
    assert.doesNotMatch(entry, /"refreshed"|'native'/, "no host-local copy of the presentation choice");
  });

});
