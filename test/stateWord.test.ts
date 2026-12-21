// W-6/3E: the shared state-word predicates and the two surfaces that consume
// them. The surfaces keep their own normalisation, check order and output
// vocabulary; this table records the disagreement instead of erasing it.

import assert from "node:assert/strict";
import { chatStateTone, type ChatStateTone } from "../src/webapp/shell.js";
import { isBadStateWord, isWarnStateWord } from "../src/webview/stateWord.js";
import type { ChatHeaderView } from "../src/wire/protocol.js";
import { renderer } from "./support/fakeDom.js";

describe("stateWord predicates (W-6)", () => {
  it("isBadStateWord matches exactly the shell's bad group", () => {
    const cases: [string, boolean][] = [
      ["crashed", true],
      ["crash", true],
      ["crash-loop", true],
      ["crashing", true],
      ["error", true],
      ["failed", true],
      ["restore failed", true],
      ["errored", false],
      ["ready", false],
      ["needs input", false],
      ["waiting", false],
      ["signing in", false],
      ["", false],
    ];
    for (const [word, expected] of cases) {
      assert.equal(isBadStateWord(word), expected, `isBadStateWord(${JSON.stringify(word)})`);
    }
  });

  it("isWarnStateWord matches exactly the shell's warn group", () => {
    const cases: [string, boolean][] = [
      ["needs input", true],
      ["waiting", true],
      ["auth required", true],
      ["authenticating", true],
      ["sign", true],
      ["signing in", true],
      ["sign-in failed", true],
      ["ready", false],
      ["crashed", false],
      ["restore failed", false],
      ["design", false],
      ["", false],
    ];
    for (const [word, expected] of cases) {
      assert.equal(isWarnStateWord(word), expected, `isWarnStateWord(${JSON.stringify(word)})`);
    }
  });

  it("groups overlap; the caller's order decides", () => {
    assert.equal(isWarnStateWord("sign-in failed"), true);
    assert.equal(isBadStateWord("sign-in failed"), true);
    assert.equal(isWarnStateWord("signing failed"), true);
    assert.equal(isBadStateWord("signing failed"), true);
  });

  it("normalises nothing: case and surrounding whitespace belong to the surfaces", () => {
    assert.equal(isBadStateWord("Crashed"), false);
    assert.equal(isBadStateWord(" crashed"), false);
    assert.equal(isWarnStateWord("Signing in"), false);
    assert.equal(isWarnStateWord("needs input "), false);
  });
});

describe("chat state words — the surfaces disagree by design (W-6)", () => {
  type Case = { word: string; tone: ChatStateTone; chatClass: string };
  const cases: Case[] = [
    { word: "Ready", tone: "ok", chatClass: "state" },
    { word: "  Ready  ", tone: "ok", chatClass: "state" },
    { word: "Needs input", tone: "warn", chatClass: "state warn" },
    // Overlap: the shell checks warn first, the chat mount checks bad first.
    { word: "Sign-in failed", tone: "warn", chatClass: "state bad" },
    { word: "Signing in", tone: "warn", chatClass: "state warn" },
    { word: "Signing failed", tone: "warn", chatClass: "state bad" },
    { word: "Crashed", tone: "bad", chatClass: "state bad" },
    // Trimming: observable only when the padded word belongs to a group.
    { word: "  Crashed  ", tone: "bad", chatClass: "state" },
    { word: "Restore failed", tone: "bad", chatClass: "state bad" },
    { word: "Crashing", tone: "bad", chatClass: "state bad" },
    { word: "Error", tone: "bad", chatClass: "state bad" },
    { word: "auth required", tone: "warn", chatClass: "state warn" },
    { word: "design", tone: "info", chatClass: "state" },
    { word: "Working", tone: "info", chatClass: "state" },
    { word: "", tone: "info", chatClass: "state" },
  ];

  const header = (stateWord: string): ChatHeaderView =>
    ({ title: "t", agent: "a", directoryLabel: "ws", directory: "/ws", stateWord });

  it("chatStateTone keeps the browser shell's tone for every word", () => {
    for (const c of cases) {
      assert.equal(chatStateTone(c.word), c.tone, `tone for ${JSON.stringify(c.word)}`);
    }
  });

  it("the chat-mount banner keeps its own class for every word", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "t", header: header("Working") });
    const state = r.root.find((e) => e.dataset.role === "banner-state")!;
    for (const c of cases) {
      // session-meta patches the mounted header in place, the live update path.
      r.receive({ t: "session-meta", chatId: "c", bannerTitle: "t", usage: null, header: header(c.word) });
      assert.equal(state.textContent, c.word, `text for ${JSON.stringify(c.word)}`);
      assert.equal(state.className, c.chatClass, `class for ${JSON.stringify(c.word)}`);
    }
  });
});
