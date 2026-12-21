// Extracted from ./layoutShell.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.1-01: the full-height layout shell — \[data-role='bottom'\] wrapper (interactions →
// resize handle → composer → ctx-footer), \[data-role='timeline'\] as the sole scrolling
// middle region, and every audited DOM-insertion seam under the wrapper.
// Wave 0 (Task 1): fake-DOM harness semantics. Task 2 enables the renderer
// cases inside the new shell.

import assert from "node:assert/strict";
import { Element, textOf, renderer, type Element as FakeElement } from "./support/fakeDom.js";
import { PANEL_STYLES } from "../src/webview/styles.js";

describe("layout shell — fake DOM harness (Wave 0)", () => {
  it("a select reports its first option's value by default", () => {
    const sel = new Element("select");
    const a = new Element("option"); a.value = "a"; a.textContent = "Ask";
    const b = new Element("option"); b.value = "b"; b.textContent = "Build";
    sel.append(a, b);
    assert.equal(sel.value, "a");
  });

  it("setting select.value marks the matching option selected and reads back", () => {
    const sel = new Element("select");
    const a = new Element("option"); a.value = "a"; a.textContent = "Ask";
    const b = new Element("option"); b.value = "b"; b.textContent = "Build";
    sel.append(a, b);
    sel.value = "b";
    assert.equal(sel.value, "b");
    assert.equal(a.selected, false);
    assert.equal(b.selected, true);
  });

  it("a select with no options falls back to the plain field; an option's label is its textContent", () => {
    const sel = new Element("select");
    assert.equal(sel.value, "");
    sel.value = "x";
    assert.equal(sel.value, "x");
    const opt = new Element("option");
    opt.value = "m";
    opt.textContent = "Small";
    assert.equal(textOf(opt), "Small");
  });

  it("change dispatch reaches listeners registered through the shared registry", () => {
    const sel = new Element("select");
    const seen: string[] = [];
    sel.addEventListener("change", () => seen.push(sel.value));
    const b = new Element("option"); b.value = "b";
    sel.appendChild(b);
    sel.value = "b";
    sel.dispatch("change");
    assert.deepEqual(seen, ["b"]);
  });

  it("insertBefore throws when the reference element's parent is not the receiver (06.1 Pitfall 1)", () => {
    const app = new Element("div");
    const bottom = new Element("div");
    app.appendChild(bottom);
    const composer = new Element("div");
    bottom.appendChild(composer);
    const card = new Element("div");
    assert.throws(() => app.insertBefore(card, composer), /NotFoundError/);
  });

  it("insertBefore succeeds when the reference is a direct child of the receiver", () => {
    const bottom = new Element("div");
    const composer = new Element("div");
    bottom.appendChild(composer);
    const handle = new Element("div");
    bottom.insertBefore(handle, composer);
    assert.deepEqual(bottom.children.map((c) => c.tag), ["div", "div"]);
    assert.equal(handle.parent, bottom);
  });
});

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

  it("PANEL_STYLES bounds the interactions area (~40vh + scroll) and the options panel", () => {
    const slot = rule("[data-role=interaction-slot]");
    assert.ok(/max-height:\s*min\(40vh,\s*70%\)/.test(slot), "interactions area bounded by 40vh AND remaining pane");
    assert.ok(/overflow-y:\s*auto/.test(slot), "internal scrolling");
    assert.ok(/\[data-role=options-panel\]\s*\{[^}]*max-height:\s*60vh;[^}]*overflow-y:\s*auto;/.test(PANEL_STYLES),
      "options panel stays a bounded, internally scrolling panel");
    assert.ok(/\.permission-card \.opts\s*\{[^}]*position:\s*sticky;[^}]*bottom:\s*0;/.test(PANEL_STYLES),
      "permission actions stay visible (sticky) inside the scrollable area");
  });
});

describe("welcome launcher (06.1 step 4 — D-05/D-06/D-08 + A2)", () => {

  it("no New chat affordance remains in the Chat view — New lives in the overview + launcher + palette (06.3-09)", () => {
    const r = renderer(false);
    prime(r);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "T" });
    assert.equal(r.root.find((e) => e.tag === "button" && e.textContent === "New chat"), undefined,
      "standalone button removed");
    assert.equal(r.root.find((e) => e.getAttribute("aria-label") === "New chat"), undefined,
      "the strip's + died with the strip");
    assert.equal(r.root.querySelector("#strip"), undefined, "no strip mounts in any view");
  });
});

// 38-01 (UXR-05, UXR-06): the launcher explanation and the two contextual
// Escape hints — static plain text only, no new live region or role.
describe("38-01: launcher explanation and Escape hints", () => {
  const LAUNCHER_HINT = "Runs locally in the selected folder; first use asks for approval.";

  it("keeps the hint when a prefill is passed and preserves 'Chosen when starting'", () => {
    const r = renderer(false);
    r.receive({
      t: "view", view: "welcome", catalog: [{ name: "a", displayName: "Agent A" }],
      prefill: { agentName: null, cwdDir: null, returnChatId: null },
    });
    assert.equal(r.root.querySelector(".welcome-hint")!.textContent, LAUNCHER_HINT);
    assert.equal(findId(r, "welcome-cwd").textContent, "Chosen when starting");
  });

  it("places the load hint after .load-sub and before the Cancel button, with one live region", () => {
    const r = renderer(false);
    prime(r, { loadInProgress: true, loadLabel: "Resuming session…" });
    const overlay = findId(r, "load-overlay");
    const hint = overlay.querySelector(".load-hint")!;
    assert.equal(hint.textContent, "Esc cancels opening");
    const order = overlay.children.map((c) => c.className || c.tag);
    assert.deepEqual(order, ["load-spinner", "load-title", "load-sub", "load-hint", "cancel-load"]);
    assert.equal(overlay.getAttribute("role"), "status");
    assert.equal(overlay.getAttribute("aria-live"), "polite");
    const live = overlay.find((e) => e.getAttribute("aria-live") !== null);
    assert.equal(live, overlay, "the overlay remains the only live region in its subtree");
    assert.equal(hint.getAttribute("aria-live"), null, "hint is static text");
  });
});

describe("responsive + short-pane rules (06.1 step 5 — BRIEF AC 5, layout rule 9)", () => {
  const containerBlock = (max: number): string => {
    const m = PANEL_STYLES.match(new RegExp(`@container \\(max-width: ${max}px\\)\\s*\\{([\\s\\S]*?)\\n  \\}`));
    assert.ok(m, `missing @container (max-width: ${max}px) block on the [data-role='bottom'] container`);
    return m[1]!;
  };

  it("narrow panes wrap the status bar into two rows below the composer: controls first, stats second", () => {
    const narrow = containerBlock(360);
    assert.ok(/\[data-role='status-bar'\]\s*\{[^}]*flex-direction:\s*column/.test(narrow), "two-row stack at the breakpoint");
    assert.ok(narrow.indexOf(".status-controls { order: 0") < narrow.indexOf(".status-stats { order: 1"),
      "controls cluster above the stats row");
  });

  it("below 280px secondary option selects fold into Options before the context summary or Send", () => {
    const tight = containerBlock(280);
    assert.ok(tight.includes("[data-role='status-bar'] .status-controls .session-select { display: none; }"),
      "secondary selects collapse (reachable via the Options overlay)");
    assert.ok(!/\.status-stats\s*\{[^}]*display:\s*none/.test(tight), "context summary never hidden");
    assert.ok(!/composer/.test(tight), "composer/Send untouched at this width");
  });

  it("no horizontal page scrolling: shell and bar keep min-width discipline, no overflow-x escape", () => {
    assert.ok(rule(".chat-mount").includes("min-width: 0"));
    assert.ok(rule("[data-role='bottom']").includes("min-width: 0"));
    for (const sel of [".chat-mount", "[data-role='bottom']", "[data-role='status-bar']", ".middle", "[data-role='timeline']"]) {
      assert.ok(!new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{[^}]*overflow-x:\\s*(auto|scroll)`).test(PANEL_STYLES),
        `${sel} never scrolls horizontally`);
    }
  });
});

describe("U05 short-pane explicit allocation (06.2-26)", () => {
  it("[data-role='bottom'] replaces hidden parent clipping with bounded internal scrolling", () => {
    const bottom = rule("[data-role='bottom']");
    assert.ok(/max-height:\s*70%/.test(bottom), "still capped relative to the pane");
    assert.ok(/overflow-y:\s*auto/.test(bottom), "last-resort internal bottom scrolling");
    assert.ok(/overflow-x:\s*hidden/.test(bottom), "never horizontal");
    assert.ok(!/overflow:\s*hidden/.test(bottom), "no hidden clipping of actions");
  });

  it("the textarea fits first: shrinkable with a floor, actions reserved", () => {
    const ta = rule(".composer textarea");
    assert.ok(/flex:\s*1 1 auto/.test(ta), "textarea takes preferred height and shrinks under pressure");
    assert.ok(/min-height:\s*2\.4em/.test(ta), "never collapses below a usable floor");
    assert.ok(/overflow-y:\s*auto/.test(ta), "long input scrolls inside the textarea");
    const composer = rule(".composer");
    assert.ok(/min-height:\s*0/.test(composer) && /max-height:\s*45vh/.test(composer),
      "composer region shrinkable and bounded");
    assert.ok(/\.composer button\s*\{[^}]*flex:\s*none/.test(PANEL_STYLES), "Send/Stop row reserved");
  });

  it("status bar and interaction slot are reserved participants, never clipped away", () => {
    assert.ok(/\[data-role='status-bar'\]\s*\{[^}]*flex:\s*none/.test(PANEL_STYLES), "status row reserved");
    assert.ok(/\[data-role=interaction-slot\]\s*\{[^}]*flex:\s*none/.test(PANEL_STYLES), "interaction region reserved");
    assert.ok(/\[data-role=interaction-slot\]\s*\{[^}]*max-height:\s*min\(40vh,\s*70%\)/.test(PANEL_STYLES),
      "interaction content bounded by 40vh and remaining pane");
  });
});
