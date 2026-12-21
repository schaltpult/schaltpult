// 06.1-01: the full-height layout shell — \[data-role='bottom'\] wrapper (interactions →
// resize handle → composer → ctx-footer), \[data-role='timeline'\] as the sole scrolling
// middle region, and every audited DOM-insertion seam under the wrapper.
// Wave 0 (Task 1): fake-DOM harness semantics. Task 2 enables the renderer
// cases inside the new shell.

import assert from "node:assert/strict";
import { Element, textOf, renderer, type Element as FakeElement } from "./support/fakeDom.js";
import { PANEL_STYLES } from "../src/webview/styles.js";

function rule(selector: string): string {
  const match = PANEL_STYLES.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{[^}]*\\}`));
  assert.ok(match, `missing rule for ${selector} in PANEL_STYLES`);
  return match[0];
}

function findId(r: ReturnType<typeof renderer>, id: string): FakeElement {
  const el = r.root.find((e) => e.id === id || e.dataset.role === id);
  assert.ok(el, `missing #${id}`);
  return el!;
}

function prime(r: ReturnType<typeof renderer>, extra: Record<string, unknown> = {}): void {
  r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "T", ...extra });
}

describe("layout shell — renderer [data-role='bottom'] structure", () => {
  it("[data-role='bottom'] children in order: [data-role=interaction-slot], .resize-handle, .composer, [data-role='status-bar']", () => {
    const r = renderer(false);
    prime(r);
    const bottom = findId(r, "bottom");
    assert.equal(bottom.parent, r.root, "[data-role='bottom'] is a direct child of #app");
    assert.deepEqual(bottom.children.map((c) => c.id || c.dataset.role || c.className),
      ["interaction-slot", "composer-resize", "composer", "status-bar"]);
  });

  it("the status bar (session controls + [data-role='ctx-footer'] stats) sits directly below the composer", () => {
    const r = renderer(false);
    prime(r);
    const bottom = findId(r, "bottom");
    const composerAt = bottom.children.findIndex((c) => c.className === "composer");
    const barAt = bottom.children.findIndex((c) => c.dataset.role === "status-bar");
    assert.ok(composerAt !== -1 && barAt === composerAt + 1, "bar directly below the composer");
    assert.ok(bottom.children[barAt]!.find((e) => e.dataset.role === "ctx-footer"), "stats render inside the bar");
  });

  it("[data-role='timeline'] lives in the middle region; PANEL_STYLES makes it the sole scroll container", () => {
    const r = renderer(false);
    prime(r);
    const timeline = findId(r, "timeline");
    const middle = timeline.parent!;
    assert.equal(middle.className, "middle");
    assert.equal(middle.parent, r.root, "middle region is a direct child of #app");
    assert.notEqual(timeline.parent, findId(r, "bottom"), "timeline never inside [data-role='bottom']");
    const tl = rule("[data-role='timeline']");
    assert.ok(tl.includes("min-height: 0") && tl.includes("overflow-y: auto") && tl.includes("overflow-x: hidden"));
    assert.ok(rule(".middle").includes("min-height: 0"));
    assert.ok(rule(".chat-mount").includes("flex-direction: column"));
    assert.ok(rule("[data-role='bottom']").includes("flex: none"));
  });

  it("auth card sits in the [data-role='bottom'] interactions area (renderAuthCard seam)", () => {
    const r = renderer(false);
    prime(r);
    r.receive({ t: "auth", chatId: "c", state: "waiting-pick", methods: [{ id: "m1", name: "OAuth", type: "oauth" }] });
    const card = findId(r, "auth-card");
    const bottom = findId(r, "bottom");
    assert.equal(card.parent, findId(r, "interaction-slot"), "auth card lives in the interactions area");
    assert.equal(card.parent!.parent, bottom, "interactions area is inside [data-role='bottom']");
  });

  it("load overlay follows the middle region, not #app (renderLoadOverlay seam)", () => {
    const r = renderer(false);
    prime(r, { loadInProgress: true, loadLabel: "Resuming session…" });
    const overlay = findId(r, "load-overlay");
    const timeline = findId(r, "timeline");
    assert.equal(overlay.parent, timeline.parent, "overlay is a sibling of the timeline in the middle region");
    assert.equal(overlay.parent!.className, "middle");
    assert.notEqual(overlay.parent, r.root, "never directly inside #app");
  });

  it("slash hint/popup land inside \[data-role='bottom'\] above the composer (anchor seams)", () => {
    const popupR = renderer(false);
    prime(popupR, { availableCommands: [{ name: "a", description: "Do a" }] });
    const input = findId(popupR, "composer-input");
    input.value = "/";
    input.dispatch("input");
    const popup = findId(popupR, "slash-popup");
    const bottom = findId(popupR, "bottom");
    assert.equal(popup.parent, bottom, "popup lives inside [data-role='bottom']");
    assert.ok(bottom.children.indexOf(popup) < bottom.children.indexOf(findId(popupR, "composer-resize")),
      "popup sits above the composer");

    const hintR = renderer(false);
    prime(hintR, { draft: "/", availableCommands: [] }); // G-05-4 restored-draft hint
    const hint = findId(hintR, "slash-empty-hint");
    assert.equal(hint.parent, findId(hintR, "bottom"), "empty-state hint lives inside [data-role='bottom']");
  });

  it("options panel overlays the middle region with the timeline still mounted (renderOptionsSurface seam)", () => {
    const r = renderer(false);
    prime(r, { sessionOptions: { source: "configOptions", options: [
      { id: "mode", name: "Mode", category: "mode", currentValue: "a",
        values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }] },
    ] } });
    findId(r, "options-opener").click();
    const panel = findId(r, "options-panel");
    const timeline = findId(r, "timeline");
    assert.equal(panel.parent, timeline.parent, "panel is a sibling of the timeline in the middle region");
    assert.equal(timeline.style.display, "none", "timeline stays mounted underneath");
  });

  it("pending permission cards render in the interactions area; settled cards stay in [data-role='timeline'] (A1/D-12)", () => {
    const r = renderer(false);
    prime(r);
    const card = {
      kind: "permission", interactionId: "p1", title: "Run tool", toolKind: "execute",
      rawInput: "{}", locations: [], options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }],
    };
    r.receive({ t: "interactions", chatId: "c", interactions: [card], settled: [], autoApprove: false });
    const pending = findId(r, "permission-cards");
    assert.equal(pending.parent, findId(r, "interaction-slot"), "pending cards live in the [data-role='bottom'] interactions area");
    assert.equal(r.root.find((e) => e.id === "permission-cards-settled"), undefined,
      "no settled container without settled cards");
    r.receive({
      t: "interactions", chatId: "c", interactions: [], autoApprove: false,
      settled: [{ ...card, chosenOptionId: "allow", autoPicked: false, outcome: "answered" }],
    });
    const settled = r.root.find((e) => e.dataset.interactionId === "p1")!;
    assert.ok(findId(r, "timeline").contains(settled), "settled audit cards stay in [data-role='timeline']");
    assert.equal(r.root.find((e) => e.dataset.role === "permission-cards"), undefined,
      "pending container removed once settled");
  });

  it("becoming-ready (D-07): composer disabled with an accessible reason; status bar shows the pending placeholder", () => {
    const r = renderer(false);
    prime(r);
    r.receive({ t: "turn", chatId: "c", phase: "idle", ready: false });
    const input = findId(r, "composer-input");
    assert.equal(input.disabled, true, "textarea disabled while the session is starting");
    assert.equal(input.getAttribute("title"), "Waiting for the agent to become ready…", "accessible reason");
    assert.equal(findId(r, "composer-btn").disabled, true, "Send disabled");
    assert.ok(textOf(findId(r, "ctx-footer")).includes("Context unavailable"), "no fabricated stats");
    r.receive({ t: "turn", chatId: "c", phase: "idle", ready: true });
    assert.equal(findId(r, "composer-input").disabled, false, "ready re-enables the composer");
    assert.equal(findId(r, "composer-input").getAttribute("title"), null, "reason cleared");
  });

  it("transient views (welcome, consent, add-agent, replacement, loading) render inside the new shell", () => {
    const welcome = renderer(false);
    welcome.receive({ t: "view", view: "welcome", catalog: [{ name: "a", displayName: "Agent A" }] });
    assert.ok(welcome.root.querySelector("[data-role=welcome-agent]"), "welcome agent selector rendered");
    assert.ok(welcome.root.querySelector(".welcome-launcher"), "compact launcher block rendered");
    assert.equal(welcome.root.querySelector(".card"), undefined, "no oversized .card grid remains");

    const consent = renderer(false);
    consent.receive({ t: "view", view: "consent", chatId: "k", agentName: "a", displayName: "Agent A",
      command: "run-agent", localCodeWarning: "Local code warning", npxNote: null });
    assert.ok(findId(consent, "timeline").querySelector(".consent"), "consent card in the timeline");
    assert.equal(findId(consent, "bottom").children.length, 4, "consent shell keeps the [data-role='bottom'] order");

    const addForm = renderer(false);
    addForm.receive({ t: "view", view: "add-form" });
    assert.ok(addForm.root.find((e) => e.textContent === "Add an agent"), "add-agent form rendered");

    const replacement = renderer(false);
    prime(replacement);
    replacement.receive({ t: "replacement/catalog", liveChatId: "c", catalog: [{ name: "a", displayName: "Agent A" }] });
    assert.ok(findId(replacement, "replacement"), "replacement overlay rendered");
  });
});

describe("welcome launcher (06.1 step 4 — D-05/D-06/D-08 + A2)", () => {
  const launcherOf = (r: ReturnType<typeof renderer>): FakeElement => {
    const el = r.root.querySelector(".welcome-launcher");
    assert.ok(el, "launcher block rendered");
    return el!;
  };

  it("renders the heading, labeled agent select, and Start conversation primary", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "welcome", catalog: [
      { name: "a", displayName: "Agent A" },
      { name: "b", displayName: "Agent B" },
    ] });
    assert.ok(r.root.find((e) => e.textContent === "Start a conversation"), "heading");
    const select = r.root.querySelector("[data-role=welcome-agent]")!;
    assert.ok(select, "native <select> (no custom dropdown)");
    assert.deepEqual(select.children.map((o) => o.textContent), ["Agent A", "Agent B"]);
    assert.equal(select.getAttribute("aria-label"), "Agent");
    const start = launcherOf(r).children.find((e) => e.tag === "button" && e.textContent === "Start conversation")!;
    assert.ok(start.className.includes("btn-primary"), "Start conversation is the primary action");
  });

  it("default selection = most-recent agent for the cwd; falls back to the first entry", () => {
    const recent = renderer(false);
    recent.receive({ t: "view", view: "welcome", recentAgent: "b", catalog: [
      { name: "a", displayName: "Agent A" },
      { name: "b", displayName: "Agent B" },
    ] });
    assert.equal(recent.root.querySelector("[data-role=welcome-agent]")!.value, "b", "host-computed recency wins");

    const stale = renderer(false);
    stale.receive({ t: "view", view: "welcome", recentAgent: "gone", catalog: [
      { name: "a", displayName: "Agent A" },
      { name: "b", displayName: "Agent B" },
    ] });
    assert.equal(stale.root.querySelector("[data-role=welcome-agent]")!.value, "a", "unknown recency degrades to the first entry");

    const none = renderer(false);
    none.receive({ t: "view", view: "welcome", catalog: [{ name: "solo", displayName: "Solo" }] });
    assert.equal(none.root.querySelector("[data-role=welcome-agent]")!.value, "solo", "single agent preselected");
  });

  it("Start conversation emits the existing welcome/click intent; no manage QuickPick entry remains", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "welcome", recentAgent: "b", catalog: [
      { name: "a", displayName: "Agent A" },
      { name: "b", displayName: "Agent B" },
    ] });
    const start = launcherOf(r).children.find((e) => e.tag === "button" && e.textContent === "Start conversation")!;
    start.click();
    const click = r.sent.at(-1) as { command?: string; name?: string };
    assert.equal(click.command, "welcome/click");
    assert.equal(click.name, "b", "host-owned selection/start flow reused unchanged");
    assert.equal(
      r.root.find((e) => e.tag === "button" && e.textContent === "Manage agents…"),
      undefined,
      "the D-11 manage QuickPick entry is gone",
    );
  });

  it("zero agents → direct configuration action instead of an empty selector", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "welcome", catalog: [] });
    assert.equal(r.root.querySelector("[data-role=welcome-agent]"), undefined, "no empty selector");
    const add = r.root.find((e) => e.tag === "button" && e.textContent === "Add agent…")!;
    assert.ok(add.className.includes("btn-secondary"));
    assert.ok(r.root.find((e) => e.textContent?.includes("No agents configured")), "AGT-02 explicit empty state");
    add.click();
    assert.equal((r.sent.at(-1) as { command?: string }).command, "welcome/add-agent");
  });
});

// 38-01 (UXR-05, UXR-06): the launcher explanation and the two contextual
// Escape hints — static plain text only, no new live region or role.
describe("38-01: launcher explanation and Escape hints", () => {
  const LAUNCHER_HINT = "Runs locally in the selected folder; first use asks for approval.";

  it("renders one launcher hint directly under the heading for a non-empty catalog", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "welcome", catalog: [{ name: "a", displayName: "Agent A" }] });
    const hints = r.root.querySelectorAll(".welcome-hint");
    assert.equal(hints.length, 1, "exactly one hint line");
    assert.equal(hints[0]!.textContent, LAUNCHER_HINT);
    const content = hints[0]!.parent!;
    assert.equal(content.children[0]!.className, "welcome-heading", "heading first");
    assert.equal(content.children[1], hints[0], "hint immediately after the heading");
  });

  it("renders no hint for an empty catalog and keeps the add-agent path", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "welcome", catalog: [] });
    assert.equal(r.root.querySelector(".welcome-hint"), undefined, "no hint without agents");
    assert.ok(r.root.find((e) => e.tag === "button" && e.textContent === "Add agent…"), "add-agent path intact");
  });
});

describe("preserved-behavior invariants (BRIEF AC 9)", () => {
  it("[data-role='timeline'] stays the sole scroll owner across shell rebuilds and never unmounts", () => {
    const r = renderer(false);
    prime(r);
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "T2",
      usage: { used: 1, size: 10 } } as never);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "T3" });
    const timeline = r.root.find((e) => e.dataset.role === "timeline");
    assert.ok(timeline, "[data-role='timeline'] mounted after rebuild");
    const tl = rule("[data-role='timeline']");
    assert.ok(tl.includes("overflow-y: auto") && tl.includes("overflow-x: hidden"), "timeline owns vertical scroll");
    assert.ok(rule("[data-role='bottom']").includes("overflow-y: auto"), "[data-role='bottom'] scrolls internally as a last resort");
    assert.ok(rule("[data-role='bottom']").includes("overflow-x: hidden"), "[data-role='bottom'] never scrolls horizontally");
    assert.ok(rule("[data-role='timeline']").includes("overflow-y: auto"), "[data-role='timeline'] keeps the conversation scroll");
    assert.ok(!/\[data-role='timeline'\]\s*\{[^}]*display:\s*none/.test(PANEL_STYLES), "no rule hides the timeline");
  });

  it("drafts restore across shell rebuilds (verbatim, before user interaction)", () => {
    const r = renderer(false);
    prime(r);
    const input = findId(r, "composer-input");
    input.value = "typed before switch";
    // Switch away (welcome) and back with a host-carried draft.
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", draft: "restored draft" });
    assert.equal(findId(r, "composer-input").value, "restored draft", "draft restored verbatim on rebuild");
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", draft: "restored draft" });
    assert.equal(findId(r, "composer-input").value, "restored draft",
      "a second rebuild restores the same draft verbatim (no clobber, no duplication)");
  });
});

describe("U05 short-pane explicit allocation (06.2-26)", () => {

  it("fitting never rewrites the preferred composer height (renderer trace)", () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", composerHeight: 320 });
    // Shell churn under a short pane must leave the persisted preference alone.
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", composerHeight: 320 });
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "t", usage: { used: 1, size: 10 } } as never);
    assert.equal(r.root.find((el) => el.dataset.role === "composer-input")!.style.height, "320px",
      "preferred height applied unchanged");
    assert.deepEqual(r.sent.filter((m) => m.command === "ui/composer-height"), [],
      "no fitting-driven persistence");
  });
});
