// 05-04 Task 3 (D-10, UI-07): the slash-command popup — a pure renderer
// filter over host-pushed availableCommands (full-list replacement, 05-02).

import assert from "node:assert/strict";
import { renderer, textOf, type Element as FakeElement } from "./support/fakeDom.js";

const COMMANDS = [
  { name: "build", description: "Build it", inputHint: "target" },
  { name: "run", description: "Run the thing" },
];

function chat(r: ReturnType<typeof renderer>, commands: unknown[] | null = COMMANDS): void {
  r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent", availableCommands: commands, sessionOptions: { source: "none" } });
}

function composer(r: ReturnType<typeof renderer>): FakeElement {
  const el = r.root.find((e) => e.dataset.role === "composer-input");
  assert.ok(el, "composer input");
  return el!;
}

function type(r: ReturnType<typeof renderer>, text: string): FakeElement {
  const el = composer(r);
  el.value = text;
  el.dispatch("input");
  return el;
}

function popup(r: ReturnType<typeof renderer>): FakeElement | undefined {
  return r.root.find((e) => e.dataset.role === "slash-popup");
}

function hint(r: ReturnType<typeof renderer>): FakeElement | undefined {
  return r.root.find((e) => e.dataset.role === "slash-empty-hint");
}

function rows(r: ReturnType<typeof renderer>): FakeElement[] {
  return popup(r)?.querySelectorAll(".slash-opt") ?? [];
}

describe("slash popup", () => {
  it("opens when the input STARTS with '/'; a mid-text '/' never opens it", () => {
    const r = renderer(false);
    chat(r);
    type(r, "/b");
    assert.ok(popup(r), "popup opens at input start");
    type(r, "say /b please");
    assert.equal(popup(r), undefined, "mid-text '/' never opens the popup");
  });

  it("filters by case-insensitive substring; empty filter shows 'No matching commands'", () => {
    const r = renderer(false);
    chat(r);
    type(r, "/b");
    assert.equal(rows(r).length, 1);
    assert.ok(textOf(rows(r)[0]).includes("build"));
    type(r, "/B");
    assert.equal(rows(r).length, 1, "case-insensitive match on name");
    type(r, "/UIL"); // mid-word substring of "build", not a prefix
    assert.equal(rows(r).length, 1, "substring matches from the middle of the name");
    type(r, "/zz");
    assert.equal(rows(r).length, 0);
    assert.equal(popup(r)!.querySelector(".slash-empty")!.textContent, "No matching commands");
    type(r, "/build target args");
    assert.equal(popup(r), undefined, "closed once arguments are typed (space after the name)");
  });

  it("ranks exact name, then name prefix, then substring, by alphabet within each rank", () => {
    const r = renderer(false);
    chat(r, [
      { name: "pr-review", description: "PR review" },
      { name: "reviews", description: "List reviews" },
      { name: "review", description: "Run review" },
      { name: "preview", description: "Preview" },
      { name: "code-review", description: "Code review" },
    ]);
    const el = type(r, "/review");
    const ranked = ["/review", "/reviews", "/code-review", "/pr-review", "/preview"];
    const names = () => rows(r).map((row) => row.querySelector(".slash-name")!.textContent);
    assert.deepEqual(names(), ranked, "exact match first, then prefix matches, then the rest");
    type(r, "/REVIEW");
    assert.deepEqual(names(), ranked, "ranking uses the same case-insensitive match");
    el.dispatch("keydown", { key: "Enter" });
    assert.ok(r.sent.some((m) => m.command === "chat/send" && m.text === "/review"),
      "Enter sends the exact match, not the earlier substring match");
  });

  it("bare '/' lists every command; completion still uses the full name", () => {
    const r = renderer(false);
    chat(r);
    const el = type(r, "/");
    assert.equal(rows(r).length, COMMANDS.length, "empty query matches all");
    el.dispatch("keydown", { key: "Enter" });
    assert.equal(el.value, "/build ", "completes with the whole name, not the typed fragment");
  });

  it("listbox roles: role=listbox/option + aria-activedescendant; ArrowUp/Down move the active row", () => {
    const r = renderer(false);
    chat(r, [...COMMANDS, { name: "bundle", description: "Bundle" }]);
    const el = type(r, "/b");
    const list = popup(r)!;
    assert.equal(list.getAttribute("role"), "listbox");
    assert.equal(rows(r).every((row) => row.getAttribute("role") === "option"), true);
    assert.equal(el.getAttribute("aria-expanded"), "true");
    assert.equal(el.getAttribute("aria-activedescendant"), rows(r)[0].id);
    el.dispatch("keydown", { key: "ArrowDown" });
    assert.ok(rows(r)[1].className.includes("active"), "activeSelection styling moves");
    assert.equal(el.getAttribute("aria-activedescendant"), rows(r)[1].id);
    el.dispatch("keydown", { key: "ArrowUp" });
    assert.ok(rows(r)[0].className.includes("active"));
    assert.equal(el.getAttribute("aria-activedescendant"), rows(r)[0].id);
  });

  it("Tab and Enter complete; a command with input inserts '/name ' + hint placeholder, focus stays in composer", () => {
    const r = renderer(false);
    chat(r);
    const el = type(r, "/b");
    el.focus();
    el.dispatch("keydown", { key: "Tab" });
    assert.equal(el.value, "/build ");
    assert.equal(el.placeholder, "Command arguments: target");
    assert.equal(popup(r), undefined, "popup closed after completion");
    assert.equal(r.document.activeElement, el, "focus stays in the composer");
    assert.ok(r.sent.some((m) => m.command === "chat/draft" && m.text === "/build "));
  });

  it("an IME-composing Enter leaves the popup and input untouched; a plain Enter completes", () => {
    const r = renderer(false);
    chat(r);
    const el = type(r, "/b");
    el.focus();
    const prevented = el.dispatch("keydown", { key: "Enter", isComposing: true });
    assert.equal(prevented, false, "composing Enter keeps the IME default");
    assert.equal(el.value, "/b", "input unchanged");
    assert.ok(popup(r), "popup stays open");
    el.dispatch("keydown", { key: "Enter" });
    assert.equal(el.value, "/build ", "plain Enter completes");
    assert.equal(popup(r), undefined, "popup closed after completion");
  });

  it("Shift+Enter is a newline: it never completes or sends, and a newline closes the popup", () => {
    const r = renderer(false);
    chat(r);
    const el = type(r, "/run");
    const prevented = el.dispatch("keydown", { key: "Enter", shiftKey: true });
    assert.equal(prevented, false, "the browser inserts the newline");
    assert.equal(el.value, "/run");
    assert.ok(!r.sent.some((m) => m.command === "chat/send"));
    type(r, "/run\nmore");
    assert.equal(popup(r), undefined);
  });

  it("an input-less command sends immediately via chat/send as ordinary prompt text", () => {
    const r = renderer(false);
    chat(r);
    const el = type(r, "/run");
    el.dispatch("keydown", { key: "Enter" });
    assert.ok(r.sent.some((m) => m.command === "chat/send" && m.text === "/run"), "sent immediately");
    assert.equal(el.value, "", "composer cleared");
    assert.equal(popup(r), undefined);
  });

  it("Escape closes the popup AND is consumed (preventDefault + stopPropagation, CROSS-03)", () => {
    const r = renderer(false);
    chat(r);
    const el = type(r, "/b");
    const prevented = el.dispatch("keydown", { key: "Escape" });
    assert.equal(prevented, true, "preventDefault called");
    assert.equal(el.stoppedPropagation, true, "stopPropagation called — schaltpult.cancelCurrentTurn must not fire");
    assert.equal(popup(r), undefined, "popup closed");
    assert.ok(r.sent.some((m) => m.command === "chat/popup-state" && m.open === false), "popup-state signal posted");
  });

  it("no advertised commands → popup never opens; '/foo' sends literally", () => {
    const r = renderer(false);
    chat(r, null);
    const el = type(r, "/foo");
    assert.equal(popup(r), undefined, "never a popup without advertised commands");
    el.dispatch("keydown", { key: "Enter" });
    assert.ok(r.sent.some((m) => m.command === "chat/send" && m.text === "/foo"), "'/' sends literally");
  });

  // G-05-4 (D-10-compatible): a visible, NON-popup outcome when the agent
  // advertises zero commands — an inline hint adjacent to the composer.
  describe("empty-state hint (G-05-4)", () => {
    it("'/' with an EMPTY advertised list renders the inline hint, never a popup", () => {
      const r = renderer(false);
      chat(r, []);
      type(r, "/foo");
      assert.equal(popup(r), undefined, "no popup without advertised commands");
      const el = hint(r);
      assert.ok(el, "hint element rendered");
      assert.equal(el!.getAttribute("aria-live"), "polite");
      assert.ok(el!.textContent!.includes("no slash commands"), "states no slash commands");
      assert.ok(el!.textContent!.includes("'/'"), "states '/' is sent as a message");
      assert.ok(el!.innerHTML === "", "textContent only — never innerHTML (T-5-20)");
      // WR-02: the hint mounts OUTSIDE the flex composer row, at the same
      // anchor as the popup — directly before the resize handle.
      const handle = r.root.find((e) => e.dataset.role === "composer-resize");
      assert.ok(handle, "resize handle rendered");
      assert.equal(handle!.parent!.dataset.role, "bottom", "hint anchors inside [data-role='bottom'] (06.1)");
      assert.equal(el!.parent, handle!.parent, "hint is a sibling of the composer, not a flex child inside it");
      assert.ok(
        handle!.parent!.children.indexOf(el!) < handle!.parent!.children.indexOf(handle!),
        "hint inserted before the resize handle (popup anchor)",
      );
    });

    it("hint also renders when session-meta replaces a non-empty list with []", () => {
      const r = renderer(false);
      chat(r); // non-empty
      type(r, "/b");
      assert.ok(popup(r), "popup while commands exist");
      r.receive({ t: "session-meta", chatId: "c", bannerTitle: "demo-agent", usage: null, availableCommands: [] });
      assert.equal(popup(r), undefined, "popup closes on empty replacement");
      assert.ok(hint(r), "hint appears for the empty list");
    });

    it("hint holds no focus and no key handling — Escape follows the no-popup path (T-5-21)", () => {
      const r = renderer(false);
      chat(r, []);
      const el = type(r, "/foo");
      const prevented = el.dispatch("keydown", { key: "Escape" });
      assert.equal(prevented, false, "Escape not consumed by the hint path");
      assert.equal(el.stoppedPropagation, false, "no stopPropagation — existing routing sees it");
      assert.equal(el.getAttribute("tabindex"), null, "hint-adjacent composer unchanged");
      assert.equal(hint(r)!.getAttribute("tabindex"), null, "hint is not focusable");
    });

    it("hint clears when the input empties, loses its '/' prefix, or gains arguments", () => {
      const r = renderer(false);
      chat(r, []);
      type(r, "/foo");
      assert.ok(hint(r));
      type(r, "plain text");
      assert.equal(hint(r), undefined, "no '/' prefix → no hint");
      type(r, "/cmd arg");
      assert.equal(hint(r), undefined, "space after '/' (arguments) → no hint");
      type(r, "/");
      assert.ok(hint(r));
      type(r, "");
      assert.equal(hint(r), undefined, "emptied → no hint");
    });

    it("hint clears and the popup path works again when session-meta brings commands", () => {
      const r = renderer(false);
      chat(r, []);
      type(r, "/b");
      assert.ok(hint(r));
      r.receive({ t: "session-meta", chatId: "c", bannerTitle: "demo-agent", usage: null, availableCommands: COMMANDS });
      assert.equal(hint(r), undefined, "hint gone with commands");
      assert.ok(popup(r), "popup path restored");
    });

    it("WR-01: a prompt-error draft restore re-evaluates the hint for a recovered '/'-prefixed draft", () => {
      const r = renderer(false);
      chat(r, []);
      const el = type(r, "/foo");
      el.dispatch("keydown", { key: "Enter" });
      assert.equal(hint(r), undefined, "hint gone after send");
      r.receive({ t: "prompt-error", chatId: "c", reason: "x", draft: "/foo" });
      assert.equal(el.value, "/foo", "draft recovered");
      assert.ok(hint(r), "hint re-rendered for the recovered '/' draft");
    });
  });

  it("composer placeholder advertises '/ for commands' only when commands exist", () => {
    const r = renderer(false);
    chat(r);
    assert.equal(composer(r).placeholder, "demo-agent — / for commands");
    const r2 = renderer(false);
    chat(r2, []);
    assert.equal(composer(r2).placeholder, "Message the agent…");
  });

  it("available_commands_update while the popup is open: list re-renders, active row clamped", () => {
    const r = renderer(false);
    chat(r, [{ name: "alpha", description: "A" }, { name: "beta", description: "B" }, { name: "gamma", description: "G" }]);
    const el = type(r, "/b");
    el.dispatch("keydown", { key: "ArrowDown" }); // beta... active index 0 of filtered [beta]? filtered is [beta] only
    // full-list replacement while open
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "demo-agent", usage: null, availableCommands: [{ name: "build", description: "Build" }] });
    assert.deepEqual(rows(r).map((row) => row.querySelector(".slash-name")!.textContent), ["/build"], "re-rendered from the last push");
    assert.equal(el.getAttribute("aria-activedescendant"), rows(r)[0].id, "active clamped into the new list");
  });

  it("a new list keeps the marked command marked, wherever it moved", () => {
    const r = renderer(false);
    const command = (name: string) => ({ name, description: name });
    chat(r, [command("clear"), command("compact")]);
    const el = type(r, "/");
    el.dispatch("keydown", { key: "ArrowDown" });
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "demo-agent", usage: null, availableCommands: [command("agents"), command("clear"), command("compact")] });
    el.dispatch("keydown", { key: "Enter" });
    assert.equal(r.sent.filter(post => post.command === "chat/send").at(-1)?.text, "/compact");
  });

  it("typing marks the best match again", () => {
    const r = renderer(false);
    chat(r, [{ name: "clear", description: "" }, { name: "compact", description: "" }]);
    type(r, "/").dispatch("keydown", { key: "ArrowDown" });
    type(r, "/c").dispatch("keydown", { key: "Enter" });
    assert.equal(r.sent.filter(post => post.command === "chat/send").at(-1)?.text, "/clear");
  });

  it("command names with spaces/markup render as textContent only — never innerHTML", () => {
    const r = renderer(false);
    chat(r, [{ name: "<b>evil</b> x", description: "<img src=x onerror=alert(1)>" }]);
    type(r, "/<");
    const row = rows(r)[0];
    assert.ok(textOf(row).includes("/<b>evil</b> x"), "literal text");
    assert.equal(row.querySelector(".slash-name")!.innerHTML, "", "no markup sink");
    assert.equal(row.querySelector(".slash-name")!.textContent, "/<b>evil</b> x");
  });
});
