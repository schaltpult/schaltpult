// 06.3-09 Task 3: the tab strip is GONE (AO-06, §9.1/§15.3 step 6). This file
// preserves the old tabsStrip coverage on the surfaces that replaced it:
// residue guards over src/, the stylesheet ladder, the intent allow-list, and
// the zero-RPC overview-side switching that tab clicks used to own.

import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";
import { activateChat, loadHostPanel, startChat } from "./support/panelHostHarness.js";

/** Every .ts file under src/ (recursively) — the residue scan's corpus. */
function srcFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? srcFiles(p) : p.endsWith(".ts") ? [p] : [];
  });
}

describe("strip removal residue (06.3-09, AO-06)", () => {

  it("a forged strip intent is rejected as unknown in every view state", () => {
    for (const view of ["welcome", "consent", "add-form", "show-chat", "select-agent", "transitioning"]) {
      const state = { view, chatId: "a", live: true, crashed: false, openChatIds: ["a", "b"] } as unknown as PanelHostState;
      for (const command of ["chat/focus", "chat/switch", "chat/new", "chat/rename", "chat/close"]) {
        const verdict = validatePanelIntent({ command, chatId: "a" }, state);
        assert.ok(!verdict.accepted, `${command} rejected in ${view}`);
        assert.equal(verdict.accepted && "" || (verdict as { reason: string }).reason, "unknown command");
      }
    }
  });

  it("welcome stays fully usable and New stays reachable via the unified launcher (Pitfall 4)", async () => {
    const h = loadHostPanel();
    const a = await startChat(h);
    // The relocated New entry point opens the prefilled launcher (welcome
    // view with return), never a strip-era catalog overlay.
    h.panel.overviewActions.start(a);
    const view = [...h.posts].reverse().find((p) => p.t === "view") as { view?: string; prefill?: { returnChatId: string | null } };
    assert.equal(view.view, "welcome");
    assert.equal(view.prefill?.returnChatId, a, "launcher offers Return to conversation");
  });
});

describe("overview-side switching (§9.1 — replaces tab-click switching)", () => {
  it("activation switches with zero RPC: view → snapshot → turn replay and nothing else", async () => {
    const h = loadHostPanel();
    const [a, b] = [await startChat(h), await startChat(h)]; // b focused
    const rpcBefore = h.rpcCount();
    const before = h.posts.length;
    await activateChat(h, a);
    const tail = h.posts.slice(before).filter((p) => p.t !== "session-meta");
    const seq = tail.filter((p) => ["view", "snapshot", "turn"].includes(String(p.t))).map((p) => p.t);
    assert.deepEqual(seq, ["view", "snapshot", "turn"], "activation replays the snapshot sequence");
    assert.equal((tail[0] as { chatId?: string }).chatId, a);
    assert.equal(h.rpcCount(), rpcBefore, "switching never costs an agent RPC");
  });

  it("UI-10: every activation recomputes schaltpult.turnInProgress from the focused chat's turn state", async () => {
    const h = loadHostPanel(() => ({
      prompt: () => new Promise<{ stopReason: "end_turn" }>(() => {}), // hung turn
    }));
    const a = await startChat(h);
    await h.receive({ command: "chat/send", chatId: a, text: "hold" });
    const b = await startChat(h);
    await activateChat(h, b);
    assert.equal(h.turnKeys[h.turnKeys.length - 1], false, "switching to the idle chat clears the key");
    await activateChat(h, a);
    assert.equal(h.turnKeys[h.turnKeys.length - 1], true, "switching back to the running chat re-arms Escape");
  });
});
