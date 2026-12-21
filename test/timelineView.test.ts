// 06.2-16 Task 2 (B16/R03/A06): keyed timeline lifecycle and exact empty-state
// transitions, plus native stderr disclosures (U08 part).

import assert from "node:assert/strict";
import { renderer, serializeTree, textOf, type Element } from "./support/fakeDom.js";
import { PANEL_STYLES } from "../src/webview/styles.js";
import { formatElapsed } from "../src/webview/timelineView.js";

function emptyNode(r: ReturnType<typeof renderer>): Element | undefined {
  return r.root.find((el) => el.dataset.role === "timeline-empty");
}

function append(r: ReturnType<typeof renderer>, item: Record<string, unknown>, rev = 2): void {
  r.receive({ t: "op", chatId: "c", rev, op: { kind: "append", item } });
}

function snapshot(r: ReturnType<typeof renderer>, items: Record<string, unknown>[], chatId = "c", rev = 3): void {
  r.receive({ t: "snapshot", chatId, rev, items });
}

function stderrRow(r: ReturnType<typeof renderer>, text: string): Element {
  append(r, { type: "stderr", id: "stderr-1", text }, 2);
  const row = r.rows().find((el) => el.dataset.id === "stderr-1");
  assert.ok(row, "stderr row rendered");
  return row;
}

describe("timelineView (B16/R03/A06)", () => {
  it("allocates new disclosure targets when matching items are rebuilt", () => {
    const r = renderer();
    const ids: (string | null)[][] = [];
    for (let rev = 1; rev <= 2; rev++) {
      snapshot(r, [
        { type: "thought", id: "same", text: "thinking", html: "thinking", createdAt: 1, endedAt: 2 },
        { type: "tool", id: "tool", toolCallId: "tc", title: "Tool", status: "running", rawInputHtml: "input" },
      ], "c", rev);
      ids.push([".thought-toggle", ".tool-toggle"].map(selector => {
        const id = r.root.querySelector(selector)!.getAttribute("aria-controls");
        assert.ok(id);
        assert.ok(r.root.find(el => el.id === id));
        return id;
      }));
    }
    assert.notEqual(ids[0][0], ids[1][0]);
    assert.notEqual(ids[0][1], ids[1][1]);
  });

  it("B16: empty snapshot shows the guidance with an explicit identity", () => {
    const r = renderer();
    snapshot(r, []);
    const empty = emptyNode(r);
    assert.ok(empty, "explicit empty node exists");
    assert.equal(empty.className, "empty");
    assert.equal(empty.textContent, "No messages yet — send a prompt to begin.");
  });

  it("B16: the first user append removes the empty guidance", () => {
    const r = renderer();
    snapshot(r, []);
    append(r, { type: "user", id: "u1", text: "hi" });
    assert.equal(emptyNode(r), undefined, "guidance gone once a real item exists");
  });

  it("B16: agent, tool, and notice appends each remove the empty guidance", () => {
    for (const item of [
      { type: "agent", id: "a1", html: "<p>x</p>" },
      { type: "tool", id: "t1", toolCallId: "tc", title: "T", kind: "k", status: "running" },
      { type: "notice", id: "n1", text: "notice" },
    ]) {
      const r = renderer();
      snapshot(r, []);
      append(r, item);
      assert.equal(emptyNode(r), undefined, `guidance removed by ${item.type}`);
    }
  });

  it("thought rows render sanitized markdown html in the thought body with the md/thought classes", () => {
    const r = renderer();
    append(r, { type: "thought", id: "th1", text: "x", html: "<p><em>x</em></p>" });
    const row = r.rows().find((el) => el.dataset.id === "th1");
    assert.ok(row, "thought row rendered");
    assert.equal(row.classList.contains("md"), true, "thought reuses the md typography");
    assert.equal(row.classList.contains("thought"), true, "thought keeps its distinct class");
    assert.equal(row.classList.contains("placeholder"), false, "thought is not a plain placeholder");
    assert.equal(row.querySelector(".thought-body")!.innerHTML, "<p><em>x</em></p>");
  });

  it("patching a thought row updates the body html in place", () => {
    const r = renderer();
    append(r, { type: "thought", id: "th1", text: "x", html: "<p><em>x</em></p>" });
    r.receive({ t: "op", chatId: "c", rev: 3, op: { kind: "patch", id: "th1", patch: { type: "thought", id: "th1", text: "x y", html: "<p><em>x y</em></p>" } } });
    const row = r.rows().find((el) => el.dataset.id === "th1");
    assert.ok(row, "thought row still mounted");
    assert.equal(row.querySelector(".thought-body")!.innerHTML, "<p><em>x y</em></p>", "patch re-rendered the markdown");
  });

  it("B16: a zero-item replay restores the guidance; settled interaction cards are not real items", () => {
    const r = renderer();
    snapshot(r, []);
    append(r, { type: "user", id: "u1", text: "hi" });
    assert.equal(emptyNode(r), undefined);
    snapshot(r, [], "c", 4);
    assert.ok(emptyNode(r), "replay back to zero restores the guidance");
    // settled cards render into the timeline but never count as real items
    r.receive({
      t: "interactions", chatId: "c",
      interactions: [],
      settled: [{
        interactionId: "i1", title: "T", options: [{ optionId: "o", name: "Allow", kind: "allow_once" }],
        chosenOptionId: "o", autoPicked: true,
      }],
    });
    assert.ok(emptyNode(r), "settled-only timeline still shows the guidance");
  });

  it("U08: the stderr disclosure is a native button with aria wiring and focus exclusion", () => {
    const r = renderer();
    const row = stderrRow(r, "noise");
    const toggle = row.querySelector(".toggle");
    assert.ok(toggle, "toggle rendered");
    assert.equal(toggle.tag, "button", "native button toggle");
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    const textId = toggle.getAttribute("aria-controls");
    assert.ok(textId, "aria-controls present");
    const text = row.querySelector(".text")!;
    assert.equal(text.id, textId);
    assert.equal(text.hasAttribute("hidden"), true, "closed diagnostics are focus-excluded");
    toggle.click();
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    assert.equal(row.classList.contains("open"), true);
    assert.equal(text.hasAttribute("hidden"), false);
    assert.ok(textOf(toggle).includes("stderr"), "label survives");
  });

  it("A06: stderr disclosure state is keyed per chat and survives patches + switch replay", () => {
    const r = renderer();
    const row = stderrRow(r, "first line");
    row.querySelector(".toggle")!.click();
    assert.equal(row.classList.contains("open"), true);
    // streaming patch on the same stderr item keeps it open, same element
    r.receive({ t: "op", chatId: "c", rev: 3, op: { kind: "patch", id: "stderr-1", patch: { type: "stderr", id: "stderr-1", text: "more noise" } } });
    const after = r.rows().find((el) => el.dataset.id === "stderr-1")!;
    assert.ok(after === row, "stderr row updated in place");
    assert.equal(after.classList.contains("open"), true, "open disclosure survives the patch");
    assert.ok(textOf(after).includes("more noise"), "capped text refreshed");
    // switch away and back: per-chat preference restored
    r.receive({ t: "view", view: "show-chat", chatId: "c2", cwd: "/ws" });
    snapshot(r, [], "c2", 5);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
    snapshot(r, [{ type: "stderr", id: "stderr-1", text: "more noise" }], "c", 6);
    const back = r.rows().find((el) => el.dataset.id === "stderr-1")!;
    assert.equal(back.classList.contains("open"), true, "D-07 per-chat stderr preference restored");
  });

  it("A06: disposal clears mounted rows on view rebuild (no stale handles)", () => {
    const r = renderer();
    append(r, { type: "tool", id: "t1", toolCallId: "tc", title: "T", kind: "k", status: "running" });
    const before = r.rows().find((el) => el.dataset.id === "t1");
    assert.ok(before);
    r.receive({ t: "view", view: "welcome", catalog: [] });
    assert.equal(r.root.find((el) => el.dataset?.id === "t1"), undefined, "chat teardown removes the row");
    // a later patch for the disposed view state cannot resurrect a row
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
    snapshot(r, [], "c", 8);
    r.receive({ t: "op", chatId: "c", rev: 9, op: { kind: "patch", id: "t1", patch: { type: "tool", id: "t1", toolCallId: "tc", title: "T", kind: "k", status: "failed" } } });
    assert.equal(r.rows().find((el) => el.dataset.id === "t1"), undefined, "patch without a mounted row creates none");
    assert.ok(emptyNode(r), "empty guidance derived from real item count");
  });

  it("R03: tool completion keeps the user's open disclosure (end-of-turn stability)", () => {
    const r = renderer();
    append(r, { type: "tool", id: "t1", toolCallId: "tc", title: "T", kind: "k", status: "in_progress", html: "<p>partial</p>" });
    r.rows().find((el) => el.dataset.id === "t1")!.querySelector(".tool-toggle")!.click();
    r.receive({ t: "op", chatId: "c", rev: 3, op: { kind: "patch", id: "t1", patch: { type: "tool", id: "t1", toolCallId: "tc", title: "T", kind: "k", status: "done", html: "<p>final</p>" } } });
    const row = r.rows().find((el) => el.dataset.id === "t1")!;
    assert.equal(row.classList.contains("open"), true, "completion patch preserves the open disclosure");
  });
});

// 14-01 (IMG-05): rejected image blocks render a labeled reject box; the
// renderer consumes item.label verbatim and never formats strings.
describe("timelineView image rows (14-01 IMG-05)", () => {
  const LABEL = "Image not shown — invalid base64 encoding";

  it("a reason-carrying placeholder keeps the label on .clip-label while the row carries the timestamp", () => {
    const r = renderer();
    append(r, {
      type: "placeholder", id: "ph-1", reason: "invalid-base64", label: LABEL,
      createdAt: 1_760_000_000_000, createdAtLabel: "2025-10-09 10:13:20",
    });
    const row = r.root.find((el) => el.dataset.id === "ph-1");
    assert.ok(row, "reject row rendered");
    assert.equal(row.className, "row placeholder image-reject");
    const clip = row.querySelector(".clip-label");
    assert.ok(clip, "label moved into its own ellipsized span");
    assert.equal(clip.title, LABEL, "full label still tooltips");
    assert.equal(textOf(clip), LABEL);
    assert.equal(row.title, "2025-10-09 10:13:20", "row root carries the host timestamp");
    assert.equal(row.dataset.createdAt, "1760000000000");
  });

  it("a non-reason placeholder keeps the italic text row", () => {
    const r = renderer();
    append(r, { type: "placeholder", id: "ph-2", label: "[audio]" });
    const row = r.root.find((el) => el.dataset.id === "ph-2");
    assert.ok(row);
    assert.equal(row.className, "row placeholder");
    assert.equal(textOf(row), "[audio]");
  });

  it("IN-01: a reason-carrying placeholder without a label falls back to [unknown]", () => {
    const r = renderer();
    append(r, { type: "placeholder", id: "ph-3", reason: "svg" });
    const row = r.root.find((el) => el.dataset.id === "ph-3");
    assert.ok(row, "reject row rendered");
    assert.equal(textOf(row), "[unknown]");
    assert.equal(row.querySelector(".clip-label")!.title, "[unknown]");
    assert.equal(row.title, "", "no host timestamp on a legacy item");
    assert.equal(row.dataset.createdAt, undefined);
  });

  it("IN-01: an accepted image item renders the inline .image-frame img with verbatim attributes (15-02 IMG-01)", () => {
    const r = renderer();
    const item = {
      type: "image", id: "img-1", src: "data:image/png;base64,AAAA", width: 1280, height: 720,
      size: 3, hash: "0".repeat(64), alt: "Image 1280×720", title: "Image 1280×720 · 3 B",
      animated: false, playLabel: "Animated image 1280×720 — select to play",
    };
    append(r, item);
    const row = r.root.find((el) => el.dataset.id === "img-1");
    assert.ok(row, "image row rendered");
    assert.equal(row.className, "row image");
    const img = row.children[0];
    assert.ok(img, "img child rendered");
    assert.equal(img.tag, "img");
    assert.equal(img.className, "image-frame");
    assert.deepEqual(img.attrs, {
      src: "data:image/png;base64,AAAA",
      alt: "Image 1280×720",
      title: "Image 1280×720 · 3 B",
      width: "1280",
      height: "720",
      loading: "lazy",
      decoding: "async",
    });
    // no tabindex, no cursor style, no click wiring — not interactive (v2 IMG-F03)
    assert.equal(img.hasAttribute("tabindex"), false);
    assert.equal(Object.keys(img.style).length, 0);
  });

  it("an old-snapshot image item without alt/title/animated/playLabel renders with empty-string alt fallback", () => {
    const r = renderer();
    append(r, { type: "image", id: "img-old", src: "data:image/png;base64,AAAA", width: 1, height: 1, size: 3, hash: "0".repeat(64) });
    const row = r.root.find((el) => el.dataset.id === "img-old");
    assert.ok(row, "pre-Phase-15 snapshot image row renders without throwing");
    const img = row.children[0]!;
    assert.equal(img.attrs.alt, "");
    assert.equal(img.attrs.width, "1");
    assert.equal(img.attrs.height, "1");
    assert.equal(img.attrs.loading, "lazy");
    assert.equal(img.attrs.decoding, "async");
  });

  it("PANEL_STYLES contains the pinned .image-frame rule as an exact substring (IMG-07)", () => {
    assert.ok(PANEL_STYLES.includes(
      ".image-frame { display: block; max-width: 100%; max-height: 300px; object-fit: contain; border: 1px solid var(--ui-border); border-radius: var(--ui-radius-lg); margin: var(--ui-space-xs) 0; box-sizing: border-box; }",
    ), "pinned .image-frame rule present verbatim");
  });

  it("IMG-09: an animated GIF under motion-allowed default renders the plain autoplaying img", () => {
    const r = renderer();
    append(r, {
      type: "image", id: "gif-1", src: "data:image/gif;base64,AAAA", width: 2, height: 2,
      size: 6, hash: "0".repeat(64), animated: true, playLabel: "Animated image 2×2 — select to play",
    });
    const row = r.root.find((el) => el.dataset.id === "gif-1")!;
    assert.equal(row.className, "row image", "no gate, no overlay by default");
    assert.equal(row.children[0]!.tag, "img");
  });

  it("IMG-09: an animated GIF under matchMedia reduced motion renders the click-to-play row", () => {
    const r = renderer(true, {}, true);
    const label = "Animated image 2×2 — select to play";
    append(r, {
      type: "image", id: "gif-1", src: "data:image/gif;base64,AAAA", width: 2, height: 2,
      size: 6, hash: "0".repeat(64), animated: true, playLabel: label,
    });
    const row = r.root.find((el) => el.dataset.id === "gif-1")!;
    assert.equal(row.className, "row placeholder image-reject", "reject-family row");
    assert.equal(row.querySelector("img"), undefined, "no autoplaying img before activation");
    const btn = row.children[0]!;
    assert.equal(btn.tag, "button", "native button");
    assert.equal(btn.className, "image-play");
    assert.equal(textOf(btn), label, "textContent = host-built playLabel");
    assert.equal(btn.getAttribute("aria-label"), label, "aria-label = host-built playLabel");
  });

  it("IMG-09: activating the play button swaps the row for the img (one-way)", () => {
    const r = renderer(true, {}, true);
    append(r, {
      type: "image", id: "gif-1", src: "data:image/gif;base64,AAAA", width: 2, height: 2,
      size: 6, hash: "0".repeat(64), animated: true, playLabel: "Animated image 2×2 — select to play",
    });
    r.root.find((el) => el.dataset.id === "gif-1")!.children[0]!.click();
    const row = r.root.find((el) => el.dataset.id === "gif-1")!;
    assert.equal(row.className, "row image", "played row is the img presentation");
    const img = row.children[0]!;
    assert.equal(img.tag, "img");
    assert.equal(img.className, "image-frame");
    assert.equal(row.querySelector("button"), undefined, "no toggle-back");
  });

  it("IMG-09: the vscode-reduce-motion body class alone also gates (additive OR signal)", () => {
    const r = renderer(true, {}, false, true);
    append(r, {
      type: "image", id: "gif-1", src: "data:image/gif;base64,AAAA", width: 2, height: 2,
      size: 6, hash: "0".repeat(64), animated: true, playLabel: "Animated image 2×2 — select to play",
    });
    const row = r.root.find((el) => el.dataset.id === "gif-1")!;
    assert.equal(row.className, "row placeholder image-reject");
    assert.equal(row.children[0]!.className, "image-play");
  });

  it("IMG-09: a non-animated image under reduced motion renders the plain img", () => {
    const r = renderer(true, {}, true);
    append(r, {
      type: "image", id: "png-1", src: "data:image/png;base64,AAAA", width: 2, height: 2,
      size: 6, hash: "0".repeat(64), animated: false, playLabel: "Animated image 2×2 — select to play",
    });
    const row = r.root.find((el) => el.dataset.id === "png-1")!;
    assert.equal(row.className, "row image", "'animated' keys off item.animated only");
    assert.equal(row.children[0]!.tag, "img");
  });

  it("IMG-09: replaceSnapshot clears the played set — the GIF returns to the unplayed row", () => {
    const r = renderer(true, {}, true);
    const gif = {
      type: "image", id: "gif-1", src: "data:image/gif;base64,AAAA", width: 2, height: 2,
      size: 6, hash: "0".repeat(64), animated: true, playLabel: "Animated image 2×2 — select to play",
    };
    append(r, gif);
    r.root.find((el) => el.dataset.id === "gif-1")!.children[0]!.click();
    assert.equal(r.root.find((el) => el.dataset.id === "gif-1")!.className, "row image");
    snapshot(r, [gif], "c", 4);
    const row = r.root.find((el) => el.dataset.id === "gif-1")!;
    assert.equal(row.className, "row placeholder image-reject", "snapshot replace resets played state");
  });

  it("IMG-09: an old-snapshot image item without playLabel/animated renders under reduced motion without throwing", () => {
    const r = renderer(true, {}, true);
    append(r, { type: "image", id: "img-old", src: "data:image/png;base64,AAAA", width: 1, height: 1, size: 3, hash: "0".repeat(64) });
    const row = r.root.find((el) => el.dataset.id === "img-old")!;
    assert.equal(row.className, "row image", "no animated flag → plain img branch");
  });

  it("reject and accept rows render identically under snapshot replay (stateless keyed rows)", () => {
    const items = [
      { type: "placeholder", id: "ph-1", reason: "invalid-base64", label: LABEL },
      { type: "image", id: "img-1", src: "data:image/png;base64,AAAA", width: 1, height: 1, size: 3, hash: "0".repeat(64) },
    ];
    const live = renderer();
    for (const item of items) append(live, item);
    const replay = renderer();
    snapshot(replay, items);
    const liveReject = live.root.find((el) => el.dataset.id === "ph-1");
    const replayReject = replay.root.find((el) => el.dataset.id === "ph-1");
    const liveImage = live.root.find((el) => el.dataset.id === "img-1");
    const replayImage = replay.root.find((el) => el.dataset.id === "img-1");
    assert.ok(liveReject && replayReject && liveImage && replayImage);
    assert.equal(serializeTree(liveReject), serializeTree(replayReject));
    assert.equal(serializeTree(liveImage), serializeTree(replayImage));
  });
});

// 25-03 (FIX-03): thought disclosure + elapsed clock. The vm has no host
// timers, so these tests exercise the guarded path (mounted label, no tick).
describe("timelineView thought rows (25-03 FIX-03)", () => {
  const T0 = 1_760_000_000_000;

  function patchThought(r: ReturnType<typeof renderer>, patch: Record<string, unknown>, rev = 3): void {
    r.receive({ t: "op", chatId: "c", rev, op: { kind: "patch", id: "th1", patch: { type: "thought", id: "th1", ...patch } } });
  }

  function thoughtRow(r: ReturnType<typeof renderer>): Element {
    const row = r.rows().find((el) => el.dataset.id === "th1");
    assert.ok(row, "thought row rendered");
    return row;
  }

  function state(row: Element): { expanded: string | null; open: boolean; hidden: boolean } {
    return {
      expanded: row.querySelector(".thought-toggle")!.getAttribute("aria-expanded"),
      open: row.classList.contains("open"),
      hidden: row.querySelector(".thought-body")!.hasAttribute("hidden"),
    };
  }

  it("running thought starts expanded with a live mm:ss label and native button wiring", () => {
    const r = renderer();
    append(r, { type: "thought", id: "th1", html: "<p>x</p>", createdAt: Date.now() - 7000, createdAtLabel: "label" });
    const row = thoughtRow(r);
    const toggle = row.querySelector(".thought-toggle")!;
    assert.equal(toggle.tag, "button", "native button toggle");
    assert.equal(toggle.getAttribute("type"), "button");
    assert.equal(toggle.getAttribute("aria-label"), "Toggle reasoning");
    assert.equal(toggle.getAttribute("aria-controls"), row.querySelector(".thought-body")!.id);
    const elapsed = toggle.querySelector(".thought-elapsed")!;
    assert.equal(toggle.getAttribute("aria-describedby"), elapsed.id, "the duration rides the focus announcement");
    assert.deepEqual(state(row), { expanded: "true", open: true, hidden: false });
    const glyph = toggle.querySelector(".toggle-glyph")!;
    assert.equal(glyph.children[0]!.tag, "svg", "the open glyph is a chevron");
    assert.equal(glyph.textContent, "", "no text marker remains");
    assert.deepEqual(
      toggle.children.map((c) => c.className),
      ["toggle-glyph", "thought-label", "thought-elapsed"],
      "glyph, then the Reasoning caption, then the clock",
    );
    assert.equal(toggle.querySelector(".thought-label")!.textContent, "Reasoning");
    assert.match(toggle.querySelector(".thought-elapsed")!.textContent, /^\d{2,}:\d{2}$/);
    assert.equal(row.querySelectorAll("[aria-live]").length, 0, "no live region");
  });

  it("an explicit collapse while running wins over the running default", () => {
    const r = renderer();
    append(r, { type: "thought", id: "th1", html: "<p>x</p>", createdAt: Date.now(), createdAtLabel: "label" });
    const row = thoughtRow(r);
    const toggle = row.querySelector(".thought-toggle")!;
    toggle.click();
    assert.deepEqual(state(row), { expanded: "false", open: false, hidden: true });
    patchThought(r, { html: "<p>more</p>" });
    assert.deepEqual(state(row), { expanded: "false", open: false, hidden: true }, "patch keeps the choice");
  });

  it("done auto-collapses without a choice and freezes the elapsed at endedAt − createdAt", () => {
    const r = renderer();
    append(r, { type: "thought", id: "th1", html: "<p>x</p>", createdAt: T0, createdAtLabel: "label" });
    const row = thoughtRow(r);
    patchThought(r, { html: "<p>x</p>", createdAt: T0, createdAtLabel: "label", endedAt: T0 + 75_000 });
    assert.deepEqual(state(row), { expanded: "false", open: false, hidden: true });
    assert.equal(row.querySelector(".thought-elapsed")!.textContent, formatElapsed(75_000));
    assert.equal(row.querySelector(".thought-elapsed")!.textContent, "01:15");
  });

  it("an explicit expand survives the done transition", () => {
    const r = renderer();
    append(r, { type: "thought", id: "th1", html: "<p>x</p>", createdAt: T0 });
    const row = thoughtRow(r);
    const toggle = row.querySelector(".thought-toggle")!;
    toggle.click(); // collapse
    toggle.click(); // expand — the user's explicit choice
    patchThought(r, { html: "<p>x</p>", createdAt: T0, endedAt: T0 + 4000 });
    assert.deepEqual(state(row), { expanded: "true", open: true, hidden: false });
    assert.equal(row.querySelector(".thought-elapsed")!.textContent, "00:04");
  });

  it("the toggle node identity survives streaming patches", () => {
    const r = renderer();
    append(r, { type: "thought", id: "th1", html: "<p>x</p>", createdAt: Date.now() });
    const row = thoughtRow(r);
    const toggle = row.querySelector(".thought-toggle")!;
    toggle.click();
    (toggle as unknown as Record<string, unknown>).__p25mark = true;
    patchThought(r, { html: "<p>streamed</p>", createdAt: Date.now() });
    const after = thoughtRow(r);
    assert.ok(after === row, "row root updated in place");
    const sameToggle = after.querySelector(".thought-toggle")!;
    assert.ok(sameToggle === toggle, "toggle node identity preserved");
    assert.equal((sameToggle as unknown as Record<string, unknown>).__p25mark, true);
    assert.equal(after.querySelector(".thought-body")!.innerHTML, "<p>streamed</p>");
  });

  it("a legacy thought without createdAt renders no timer and still toggles", () => {
    const r = renderer();
    append(r, { type: "thought", id: "th1", html: "<p>x</p>" });
    const row = thoughtRow(r);
    assert.equal(row.querySelector(".thought-elapsed"), undefined, "no fabricated clock");
    assert.equal(row.querySelector(".thought-toggle")!.querySelector(".thought-label")!.textContent, "Reasoning", "the caption still names the row");
    row.querySelector(".thought-toggle")!.click();
    assert.equal(row.classList.contains("open"), false, "toggle still works");
  });

  it("removing or replaying the row leaves no mounted thought state behind", () => {
    const r = renderer();
    append(r, { type: "thought", id: "th1", html: "<p>x</p>", createdAt: Date.now() });
    r.receive({ t: "op", chatId: "c", rev: 3, op: { kind: "remove", id: "th1" } });
    assert.equal(r.rows().find((el) => el.dataset.id === "th1"), undefined);
    append(r, { type: "thought", id: "th1", html: "<p>y</p>", createdAt: Date.now() }, 4);
    snapshot(r, [{ type: "thought", id: "th1", html: "<p>z</p>", createdAt: Date.now() }], "c", 5);
    assert.equal(r.rows().find((el) => el.dataset.id === "th1")!.querySelector(".thought-body")!.innerHTML, "<p>z</p>");
  });
});

// 25-03 (FIX-04): every row root exposes the host-built timestamp verbatim.
describe("timelineView timestamps (25-03 FIX-04)", () => {
  const AT = 1_760_000_000_000;
  const LABEL = "2025-10-09 10:13:20";
  const stamp = { createdAt: AT, createdAtLabel: LABEL };

  function row(r: ReturnType<typeof renderer>, id: string): Element {
    const found = r.rows().find((el) => el.dataset.id === id);
    assert.ok(found, `row ${id} rendered`);
    return found;
  }

  const cases: { name: string; item: Record<string, unknown> }[] = [
    { name: "user", item: { type: "user", id: "i1", text: "hi" } },
    { name: "agent", item: { type: "agent", id: "i1", html: "<p>x</p>" } },
    { name: "thought", item: { type: "thought", id: "i1", html: "<p>x</p>" } },
    { name: "tool", item: { type: "tool", id: "i1", toolCallId: "tc", title: "T", kind: "k", status: "running" } },
    {
      name: "plan",
      item: {
        type: "plan", id: "i1", emptyLabel: "No plan items",
        entries: [{ content: "a", status: "pending", priority: "low", glyph: "○", statusLabel: "pending", priorityLabel: "Priority: low" }],
      },
    },
    { name: "placeholder", item: { type: "placeholder", id: "i1", label: "[audio]" } },
    { name: "image reject", item: { type: "placeholder", id: "i1", reason: "svg", label: "rejected" } },
    { name: "notice", item: { type: "notice", id: "i1", text: "n", tone: "warning" } },
    { name: "stderr", item: { type: "stderr", id: "i1", text: "noise" } },
    { name: "crash", item: { type: "crash", id: "i1", text: "boom" } },
    {
      name: "image",
      item: { type: "image", id: "i1", src: "data:image/png;base64,AA", width: 1, height: 1, alt: "a", title: "Image 1×1", hash: "h" },
    },
  ];

  for (const { name, item } of cases) {
    it(`${name} row carries title and data-created-at verbatim`, () => {
      const r = renderer();
      append(r, { ...item, ...stamp });
      const el = row(r, "i1");
      assert.equal(el.title, LABEL, "host label assigned verbatim");
      assert.equal(el.dataset.createdAt, String(AT));
    });
  }

  it("absent timestamp fields set neither the title nor the attribute", () => {
    for (const { name, item } of cases) {
      const r = renderer();
      append(r, item);
      const el = row(r, "i1");
      assert.equal(el.title, "", `${name}: no invented title`);
      assert.equal(el.dataset.createdAt, undefined, `${name}: no invented attribute`);
    }
  });

  it("in-place patches re-apply the timestamp from the full item", () => {
    const r = renderer();
    const items: Record<string, Record<string, unknown>> = {
      t1: { type: "tool", id: "t1", toolCallId: "tc", title: "T", kind: "k", status: "running" },
      "stderr-1": { type: "stderr", id: "stderr-1", text: "a" },
      p1: { type: "plan", id: "p1", emptyLabel: "No plan items", entries: [] },
      th1: { type: "thought", id: "th1", html: "<p>x</p>" },
      a1: { type: "agent", id: "a1", html: "<p>x</p>" },
    };
    for (const item of Object.values(items)) append(r, item);
    for (const [id, item] of Object.entries(items)) {
      r.receive({ t: "op", chatId: "c", rev: 3, op: { kind: "patch", id, patch: { ...item, ...stamp } } });
      const el = row(r, id);
      assert.equal(el.title, LABEL, `${item.type}: patch applied the label`);
      assert.equal(el.dataset.createdAt, String(AT), `${item.type}: patch applied the attribute`);
    }
  });

  it("a plan patch preserves the timestamp the row was mounted with", () => {
    const r = renderer();
    append(r, { type: "plan", id: "p1", emptyLabel: "No plan items", entries: [], ...stamp });
    r.receive({ t: "op", chatId: "c", rev: 3, op: { kind: "patch", id: "p1", patch: { type: "plan", id: "p1", emptyLabel: "No plan items", entries: [], ...stamp } } });
    const el = row(r, "p1");
    assert.equal(el.title, LABEL);
    assert.equal(el.dataset.createdAt, String(AT));
    assert.equal(el.querySelector(".plan-entry--empty")!.textContent, "No plan items");
  });

  it("the reduced-motion play button keeps its own title while the row carries the timestamp", () => {
    const r = renderer(true, {}, true);
    const playLabel = "Animated image 2×2 — select to play";
    append(r, { type: "image", id: "gif-1", src: "data:image/gif;base64,AA", width: 2, height: 2, animated: true, playLabel, hash: "h", ...stamp });
    const el = row(r, "gif-1");
    const btn = el.querySelector(".image-play")!;
    assert.equal(btn.title, playLabel);
    assert.equal(el.title, LABEL);
  });

  it("snapshot replay applies the timestamp on built and harvested image rows", () => {
    const img = { type: "image", id: "img-1", src: "data:image/png;base64,AA", width: 1, height: 1, alt: "a", title: "Image 1×1", hash: "h" };
    const r = renderer();
    append(r, { ...img, ...stamp });
    snapshot(r, [{ ...img, createdAt: AT + 1, createdAtLabel: "replayed" }], "c", 4);
    const el = row(r, "img-1");
    assert.equal(el.title, "replayed", "harvest reuse re-applies the served item's label");
    assert.equal(el.dataset.createdAt, String(AT + 1));
  });
});
