// Extracted from ./tabsA11y.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.3-09 Task 3: the strip's tablist a11y is GONE. The old tabsA11y coverage
// lives on as (a) the Chat timeline's labeled conversation region semantics
// (§9.3, AO-06), (b) the overview cards' a11y/keyboard equivalents (§14.3),
// (c) the attention-ranked switcher order (§5.4) and the D-05 keybinding
// freeze, and (d) the strip-intent rejection matrix.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";
import { rankByAttention } from "../src/agentOverview/projection.js";
import type { CardSummary, CardPrimaryState } from "../src/agentOverview/contract.js";

// --- overview card a11y + keyboard equivalents (§14.3) ------------------------

function card(chatId: string, extra: Partial<CardSummary> = {}): CardSummary {
  return {
    chatId,
    title: `Conversation ${chatId}`,
    agentDisplayName: "nobs",
    agentKey: "nobs",
    directoryLabel: "ws",
    directoryFull: "/home/buz/code/ws",
    primary: "ready",
    unread: false,
    draft: false,
    permittedActions: ["rename", "stop-and-close"],
    ...extra,
  };
}

describe("switcher ordering (D-04 → §5.4 attention ranking, 06.3-08)", () => {
  const card = (chatId: string, primary: CardPrimaryState, unread = false) => ({ chatId, primary, unread });

  it("no attention signals → creation order preserved", () => {
    const cards = [card("a", "working"), card("b", "ready"), card("c", "connecting")];
    assert.deepEqual(rankByAttention(cards).map((c) => c.chatId), ["a", "b", "c"]);
  });
});

describe("strip-intent rejection matrix (06.3-09)", () => {
  const state = (view: string): PanelHostState =>
    ({ view, chatId: "a", live: true, crashed: false, openChatIds: ["a", "b"] }) as unknown as PanelHostState;

  it("chat/new and chat/switch — the strip's + and ⌕ — are unknown commands in every view", () => {
    for (const view of ["show-chat", "consent", "select-agent", "welcome", "add-form", "transitioning"]) {
      for (const command of ["chat/new", "chat/switch"]) {
        const verdict = validatePanelIntent({ command, chatId: "a" }, state(view));
        assert.ok(!verdict.accepted, `${command} rejected in ${view}`);
      }
    }
  });
});

describe("D-05 keybinding freeze", () => {
  it("package.json contributes no global next/prev-chat keybindings (D-05)", () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, "..", "..", "package.json"), "utf8")) as {
      contributes?: { keybindings?: { command: string }[] };
    };
    const nextPrev = (pkg.contributes?.keybindings ?? []).filter((k) => /prev|next/i.test(k.command));
    assert.deepEqual(nextPrev, [], "no global next/prev-chat keybindings (D-05)");
  });
});
