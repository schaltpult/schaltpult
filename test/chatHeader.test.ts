// 06.3-09 Task 2 (§9.2): the two-line self-identifying Chat header — title;
// agent · directory label · current state — from the coordinator's SHARED
// title/state projection, through the compiled webview bundle (fakeDom).

import assert from "node:assert/strict";
import { renderer, type Element as FakeElement } from "./support/fakeDom.js";
import { PANEL_STYLES } from "../src/webview/styles.js";
import type { ChatHeaderView } from "../src/wire/protocol.js";

const HEADER: ChatHeaderView = {
  title: "Fix auth",
  agent: "demo-agent",
  directoryLabel: "acpgui",
  directory: "/home/buz/code/acpgui",
  stateWord: "Working",
};

function showChat(r: ReturnType<typeof renderer>, header: ChatHeaderView | null | undefined = HEADER): void {
  r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/home/buz/code/acpgui", bannerTitle: "Fix auth", header });
}

function el(r: ReturnType<typeof renderer>, id: string): FakeElement {
  const found = r.root.find((e) => (e.id === id || e.dataset.role === id));
  assert.ok(found, `${id} mounted`);
  return found!;
}

describe("chatHeader (§9.2, 06.3-09)", () => {
  it("line 1 is the conversation title; line 2 is agent · directory label · current state from the shared projection", () => {
    const r = renderer(false);
    showChat(r);
    // 33-01: the title text lives on the span — line 1 also holds the toggles.
    assert.equal(el(r, "banner-title-text").textContent, "Fix auth");
    assert.equal(el(r, "banner-agent").textContent, "demo-agent");
    assert.equal(el(r, "banner-dir").textContent, "acpgui");
    assert.equal(el(r, "banner-state").textContent, "Working");
    const sub = el(r, "banner-sub");
    const order = sub.children.map((c) => c.dataset.role).filter((id) => id !== undefined);
    assert.deepEqual(order, ["banner-agent", "banner-dir", "banner-state"]);
  });

  it("the header title follows the shared header projection, not the host banner fallback (editor-tab mount)", () => {
    const r = renderer(false);
    r.receive({
      t: "view", view: "show-chat", chatId: "c", cwd: "/home/buz/code/acpgui",
      bannerTitle: "Demo Agent", header: { ...HEADER, title: "Conversation 1" },
    });
    assert.equal(el(r, "banner-title-text").textContent, "Conversation 1", "the conversation title, same source as the sidebar header");
    assert.equal(el(r, "banner-title-text").title, "Conversation 1");
    // A headerless host frame keeps the banner fallback.
    const fallback = renderer(false);
    fallback.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/home/buz/code/acpgui", bannerTitle: "Fallback" });
    assert.equal(el(fallback, "banner-title-text").textContent, "Fallback");
  });

  it("long paths/titles never displace the state — full values survive on accessible titles; CSS keeps the state flex:none", () => {
    const r = renderer(false);
    showChat(r, { ...HEADER, directory: "/very/deep/nested/path/to/the/workspace/root-that-keeps-going" });
    const dir = el(r, "banner-dir");
    assert.equal(dir.getAttribute("aria-label"), "/very/deep/nested/path/to/the/workspace/root-that-keeps-going");
    assert.equal(dir.title, "/very/deep/nested/path/to/the/workspace/root-that-keeps-going");
    const title = el(r, "banner-title-text");
    assert.equal(title.title, "Fix auth");
    // Structural guards: the ellipsizing parts shrink; the state never does.
    assert.ok(/\.banner \.banner-sub \.agent, \.banner \.banner-sub \.dir \{[^}]*text-overflow:\s*ellipsis/.test(PANEL_STYLES));
    assert.ok(/\.banner \.banner-sub \.state \{[^}]*flex:\s*none/.test(PANEL_STYLES));
  });

  it("the state word is text with a tone class (crashed reads bad, waiting reads warn)", () => {
    const r = renderer(false);
    showChat(r, { ...HEADER, stateWord: "Crashed" });
    assert.ok(el(r, "banner-state").className.includes("bad"));
    showChat(r, { ...HEADER, stateWord: "Signing in" });
    assert.ok(el(r, "banner-state").className.includes("warn"));
  });

  it("launcher/consent/configuration views render no conversation header (no current card exists there)", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "welcome", catalog: [{ name: "a", displayName: "A" }] });
    assert.equal(r.root.find((e) => e.dataset.role === "banner-title"), undefined);
    assert.equal(r.root.find((e) => e.dataset.role === "banner-sub"), undefined);
    r.receive({ t: "view", view: "consent", chatId: "pending", agentName: "a", displayName: "A", command: "npx", localCodeWarning: "w", npxNote: null });
    assert.equal(r.root.find((e) => e.dataset.role === "banner-title"), undefined, "consent covers a pre-registration chat — headerless");
    r.receive({ t: "view", view: "add-form" });
    assert.equal(r.root.find((e) => e.dataset.role === "banner-sub"), undefined);
  });

  it("a session-meta header refresh patches the mounted lines in place without disturbing transcript scroll or focus", () => {
    const r = renderer(false);
    showChat(r);
    const title = el(r, "banner-title-text");
    const state = el(r, "banner-state");
    const dir = el(r, "banner-dir");
    const timeline = el(r, "timeline");
    timeline.scrollTop = 4242;
    el(r, "composer-input").focus();
    r.receive({
      t: "session-meta",
      chatId: "c",
      bannerTitle: "Renamed by agent",
      usage: { used: 1, size: 10 },
      header: { ...HEADER, title: "Renamed by agent", directoryLabel: "acpgui2", directory: "/other/ws", stateWord: "Needs input" },
    });
    assert.strictEqual(el(r, "banner-title-text"), title, "title element patched, not re-created");
    assert.strictEqual(el(r, "banner-state"), state, "state element patched, not re-created");
    assert.equal(title.textContent, "Renamed by agent");
    assert.equal(dir.textContent, "acpgui2");
    assert.equal(dir.title, "/other/ws");
    assert.equal(state.textContent, "Needs input");
    assert.equal(timeline.scrollTop, 4242, "transcript scroll undisturbed");
    assert.equal(r.document.activeElement?.dataset.role, "composer-input", "focus undisturbed");
  });

  it("a turn push with a refreshed stateWord updates only the header state line in place", () => {
    const r = renderer(false);
    showChat(r);
    const state = el(r, "banner-state");
    const title = el(r, "banner-title-text");
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true, stateWord: "Working" });
    assert.strictEqual(el(r, "banner-state"), state);
    assert.equal(state.textContent, "Working");
    r.receive({ t: "turn", chatId: "c", phase: "idle", ready: false, stateWord: "Crashed" });
    assert.equal(state.textContent, "Crashed");
    assert.ok(state.className.includes("bad"));
    assert.equal(title.textContent, "Fix auth", "the title line is untouched by a state-only refresh");
  });
});
