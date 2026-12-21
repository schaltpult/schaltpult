// Extracted from ./tabsStrip.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.3-09 Task 3: the tab strip is GONE (AO-06, §9.1/§15.3 step 6). This file
// preserves the old tabsStrip coverage on the surfaces that replaced it:
// residue guards over src/, the stylesheet ladder, the intent allow-list, and
// the zero-RPC overview-side switching that tab clicks used to own.

import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { ALLOWED_COMMANDS } from "../src/wire/intentValidator.js";
import { PANEL_STYLES } from "../src/webview/styles.js";
import { renderer } from "./support/fakeDom.js";
import { loadHostPanel, startChat, requestClose } from "./support/panelHostHarness.js";

/** Every .ts file under src/ (recursively) — the residue scan's corpus. */
function srcFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? srcFiles(p) : p.endsWith(".ts") ? [p] : [];
  });
}

describe("strip removal residue (06.3-09, AO-06)", () => {
  it("no strip symbol, tab semantics or #strip style survives anywhere under src/", () => {
    const residue: string[] = [];
    for (const file of srcFiles(join(__dirname, "..", "..", "src"))) {
      const text = readFileSync(file, "utf8");
      if (/buildStrip|StripTab|role="tablist"|role="tabpanel"|#strip/.test(text)) residue.push(file);
    }
    assert.deepEqual(residue, [], "strip renderer/wire/style residue");
  });

  it("the strip-only intents left the allow-list; every other intent stays", () => {
    for (const gone of ["chat/focus", "chat/switch", "chat/new", "chat/rename", "chat/close"]) {
      assert.ok(!ALLOWED_COMMANDS.has(gone), `${gone} must be gone`);
    }
    for (const kept of [
      "welcome/click", "consent/accept", "chat/send", "chat/cancel-turn", "chat/stop",
      "chat/close-stop", "chat/close-keep", "chat/replacement-dismiss", "chat/reconnect",
      "chat/draft", "chat/anchor", "webview/ready", "welcome/launcher-cancel",
    ]) {
      assert.ok(ALLOWED_COMMANDS.has(kept), `${kept} must survive the shrink (research A4)`);
    }
  });

  it("PANEL_STYLES carries no #strip ladder and keeps the [data-role='bottom'] container ladder", () => {
    assert.ok(!PANEL_STYLES.includes("#strip"), "no #strip rules");
    assert.ok(/@container \(max-width: 360px\)/.test(PANEL_STYLES), "\[data-role='bottom'\] 360px rung stays");
    assert.ok(/@container \(max-width: 280px\)/.test(PANEL_STYLES), "\[data-role='bottom'\] 280px rung stays");
  });

  it("renderer: no strip mounts in ANY view (welcome, consent, add-form, show-chat)", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "T" });
    assert.equal(r.root.querySelector("#strip"), undefined);
    r.receive({ t: "view", view: "welcome", catalog: [{ name: "a", displayName: "A" }] });
    assert.equal(r.root.querySelector("#strip"), undefined, "welcome (≥1 chat may be open host-side)");
    r.receive({ t: "view", view: "consent", chatId: "p", agentName: "a", displayName: "A", command: "npx", localCodeWarning: "w", npxNote: null });
    assert.equal(r.root.querySelector("#strip"), undefined);
    r.receive({ t: "view", view: "add-form" });
    assert.equal(r.root.querySelector("#strip"), undefined);
  });
});

describe("overview-side switching (§9.1 — replaces tab-click switching)", () => {

  it("closing a chat removes its overview card; the last close clears the list", async () => {
    const h = loadHostPanel();
    const [a, b] = [await startChat(h), await startChat(h)];
    await requestClose(h, a);
    assert.deepEqual(h.panel.overview.snapshot().cards.map((c) => c.chatId), [b]);
    await requestClose(h, b);
    assert.deepEqual(h.panel.overview.snapshot().cards, []);
    assert.ok([...h.posts].reverse().some((p) => p.t === "view" && p.view === "welcome"),
      "last close returns to welcome");
  });
});
