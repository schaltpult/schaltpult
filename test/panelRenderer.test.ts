// Panel renderer tests: load overlay and the auth card.
import assert from "node:assert/strict";
import { renderer, textOf, type Element } from "./support/fakeDom.js";
import { ALLOWED_COMMANDS, validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";
import { panelHostState } from "./support/panelHostState.js";

describe("load overlay (06-02, HIST-08)", () => {
  const overlayOf = (r: ReturnType<typeof renderer>): Element | undefined =>
    r.root.find((el) => el.dataset.role === "load-overlay");

  it("renders the overlay with verbatim copy, status role and Cancel loading; composer disabled while up", () => {
    const r = renderer();
    r.receive({ t: "load/overlay", chatId: "c", up: true, label: "My session · ws" });
    const overlay = overlayOf(r);
    assert.ok(overlay, "overlay mounted");
    assert.strictEqual(overlay.getAttribute("role"), "status");
    assert.strictEqual(overlay.getAttribute("aria-live"), "polite");
    assert.ok(textOf(overlay).includes("Loading session…"), "600-weight line verbatim");
    assert.ok(textOf(overlay).includes("My session · ws"), "11px sub-line carries the host label");
    const cancel = overlay.find((el) => el.tag === "button")!;
    assert.strictEqual(textOf(cancel), "Cancel loading");
    assert.strictEqual(r.root.querySelector("[data-role=\"composer-input\"]")!.disabled, true, "composer disabled while up");
    assert.strictEqual(r.root.querySelector("[data-role=\"composer-btn\"]")!.disabled, true);
  });

  it("overlay lift removes the scrim, re-enables the composer and returns focus to it", () => {
    const r = renderer();
    r.receive({ t: "load/overlay", chatId: "c", up: true, label: "x" });
    r.receive({ t: "load/overlay", chatId: "c", up: false });
    assert.strictEqual(overlayOf(r), undefined, "scrim removed");
    assert.strictEqual(r.root.querySelector("[data-role=\"composer-input\"]")!.disabled, false);
    assert.strictEqual(r.document.activeElement, r.root.querySelector("[data-role=\"composer-input\"]"), "focus returns to the composer");
  });

  it("focus moves to Cancel loading when the overlay appears", () => {
    const r = renderer();
    r.receive({ t: "load/overlay", chatId: "c", up: true, label: "x" });
    const cancel = overlayOf(r)!.find((el) => el.tag === "button")!;
    assert.strictEqual(r.document.activeElement, cancel);
  });

  it("Cancel loading posts the allow-listed host-validated intent", () => {
    const r = renderer();
    r.receive({ t: "load/overlay", chatId: "c", up: true, label: "x" });
    overlayOf(r)!.find((el) => el.tag === "button")!.click();
    const posted = r.sent.find((m) => (m as { command?: string }).command === "chat/cancel-load") as {
      command?: string;
      chatId?: string;
    };
    assert.ok(posted, "cancel intent posted");
    assert.strictEqual(posted.command, "chat/cancel-load");
    assert.strictEqual(posted.chatId, "c");
  });

  it("Escape over the overlay cancels the load, never the turn (CROSS-03)", () => {
    const r = renderer();
    r.receive({ t: "load/overlay", chatId: "c", up: true, label: "x" });
    const input = r.root.querySelector("[data-role=\"composer-input\"]")!;
    const prevented = input.dispatch("keydown", { key: "Escape" });
    assert.ok(prevented, "Escape consumed");
    assert.ok(input.stoppedPropagation, "never reaches the turn-cancellation floor");
    assert.ok(r.sent.some((m) => (m as { command?: string }).command === "chat/cancel-load"));
  });

  it("a show-chat snapshot envelope with loadInProgress reconstructs the overlay (reload-safe)", () => {
    const r = renderer();
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", loadInProgress: true, loadLabel: "L" });
    assert.ok(overlayOf(r), "overlay reconstructed from the snapshot envelope");
    assert.ok(textOf(overlayOf(r)!).includes("Loading session…"));
  });

  it("the resume notice renders both copy lines as the first timeline row", () => {
    const r = renderer();
    r.receive({
      t: "snapshot", chatId: "c", rev: 1,
      items: [{
        type: "notice", id: "notice-1", tone: "warning",
        text: "⚠ Earlier messages unavailable",
        subLine: "This session resumed without a transcript. The agent still has the context.",
      }],
    });
    const first = r.rows()[0]!;
    assert.ok(first.className.includes("tone-warning"));
    assert.ok(textOf(first).includes("⚠ Earlier messages unavailable"));
    assert.ok(textOf(first).includes("This session resumed without a transcript. The agent still has the context."));
  });

  it("chat/cancel-load is allow-listed and validated against the host-owned loading chat", () => {
    assert.ok(ALLOWED_COMMANDS.has("chat/cancel-load"));
    const loading = panelHostState({
      view: "show-chat", chatId: "a", live: true,
      openChatIds: ["a"],
      loadInProgressChatId: "a",
    });
    assert.ok(validatePanelIntent({ command: "chat/cancel-load", chatId: "a" }, loading).accepted);
    const notLoading: PanelHostState = { ...loading, loadInProgressChatId: undefined };
    assert.ok(!validatePanelIntent({ command: "chat/cancel-load", chatId: "a" }, notLoading).accepted);
    assert.ok(!validatePanelIntent({ command: "chat/cancel-load", chatId: "b" }, loading).accepted);
    const welcome: PanelHostState = { ...loading, view: "welcome", chatId: "" };
    assert.ok(!validatePanelIntent({ command: "chat/cancel-load", chatId: "a" }, welcome).accepted);
  });
});

// --- U01/B12: auth card reveal copy, return navigation, setup-failed retry --

describe("auth card reveal and return (U01/B12)", () => {
  const authCard = (r: ReturnType<typeof renderer>): Element | undefined =>
    r.root.find((el) => el.dataset.role === "auth-card");

  it("terminal-waiting card carries the approved Waiting copy, Cancel sign-in and Return to chat", () => {
    const r = renderer();
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "T" });
    r.receive({
      t: "auth", chatId: "c", state: "terminal-waiting",
      methods: [{ id: "m1", name: "Terminal login", type: "terminal" }],
    });
    const card = authCard(r)!;
    assert.ok(card, "card mounted");
    assert.ok(textOf(card).includes("Waiting for sign-in in the terminal…"), "approved waiting copy");
    const buttons = card.querySelectorAll("button");
    const labels = buttons.map((b) => textOf(b));
    assert.ok(labels.includes("Cancel sign-in"), "Cancel sign-in label");
    const back = buttons.find((b) => textOf(b) === "Return to chat")!;
    assert.ok(back, "Return to chat action present");
    back.click();
    const posted = r.sent.find((m) => (m as { command?: string }).command === "chat/auth-return") as {
      command?: string;
      chatId?: string;
    };
    assert.ok(posted, "return intent posted");
    assert.strictEqual(posted.chatId, "c");
  });

  it("setup-failed card offers Retry sign-in and Cancel sign-in with the approved failure copy", () => {
    const r = renderer();
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "T" });
    r.receive({
      t: "auth", chatId: "c", state: "setup-failed",
      methods: [{ id: "m1", name: "Terminal login", type: "terminal" }],
    });
    const card = authCard(r)!;
    assert.ok(textOf(card).includes("Could not start sign-in. Retry sign-in or cancel."));
    const retry = card.querySelectorAll("button").find((b) => textOf(b) === "Retry sign-in")!;
    assert.ok(retry, "single-method retry action");
    retry.click();
    assert.ok(r.sent.some((m) =>
      (m as { command?: string; methodId?: string }).command === "chat/auth-pick" &&
      (m as { methodId?: string }).methodId === "m1"));
    const cancel = card.querySelectorAll("button").find((b) => textOf(b) === "Cancel sign-in")!;
    cancel.click();
    assert.ok(r.sent.some((m) => (m as { command?: string }).command === "chat/auth-cancel"));
  });

  it("chat/auth-return is allow-listed and validated against the owning flow", () => {
    assert.ok(ALLOWED_COMMANDS.has("chat/auth-return"));
    const base = panelHostState({
      view: "show-chat", chatId: "a", live: true,
      openChatIds: ["a"],
      authFlow: { chatId: "a", state: "terminal-waiting", methodIds: ["m1"] },
    });
    assert.ok(validatePanelIntent({ command: "chat/auth-return", chatId: "a" }, base).accepted);
    assert.ok(!validatePanelIntent({ command: "chat/auth-return", chatId: "b" }, base).accepted);
    assert.ok(!validatePanelIntent({ command: "chat/auth-return", chatId: "a" }, panelHostState({ ...base, authFlow: undefined })).accepted);
    assert.ok(!validatePanelIntent(
      { command: "chat/auth-return", chatId: "a" },
      panelHostState({ ...base, view: "welcome", chatId: "" }),
    ).accepted);
  });

  it("chat/auth-pick is accepted for a setup-failed flow (B12 retry)", () => {
    const state = panelHostState({
      view: "show-chat", chatId: "a", live: true,
      openChatIds: ["a"],
      authFlow: { chatId: "a", state: "setup-failed", methodIds: ["m1"] },
    });
    assert.ok(validatePanelIntent({ command: "chat/auth-pick", chatId: "a", methodId: "m1" }, state).accepted);
    assert.ok(!validatePanelIntent({ command: "chat/auth-pick", chatId: "a", methodId: "nope" }, state).accepted);
  });
});
