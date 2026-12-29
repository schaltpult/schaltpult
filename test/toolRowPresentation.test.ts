// UI refresh stage 3b: the tool row (icons, mono target, status chip) and the
// hidden-failure notice. The shared fake DOM
// is the only DOM.

import assert from "node:assert/strict";
import { asHTMLElement, findAll, minimalContext, textOf, type Element } from "./support/fakeDom.js";
import { loadTimeline, loadToolRow, rowEnv, shapeD, timelineEnv } from "./support/webviewHarness.js";

type Ctx = ReturnType<typeof minimalContext>;

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: "tool-1", toolCallId: "call_1", title: "Edit", kind: "edit", status: "done", html: "<p>done</p>", ...overrides };
}

function firstPathD(svg: Element): string | null {
  return svg.children[0]?.getAttribute("d") ?? null;
}

describe("tool row presentation (UI refresh stage 3b)", () => {

  it("a failed row keeps its visible pill", () => {
    const ctx = minimalContext();
    const handle = loadToolRow(ctx)(item({ status: "failed" }), rowEnv(ctx, {}));
    const toggle = findAll(handle.root, "tool-toggle")[0]!;
    const chip = findAll(toggle, "acp-chip")[0]!;
    assert.equal(chip.dataset.tone, "bad");
    assert.ok(chip.classList.contains("status-failed"));
    assert.equal(textOf(chip), "failed");
    assert.equal(toggle.children[1]!.classList.contains("kind-ok"), false, "the failed icon is not ok-tinted");
    handle.dispose();
  });

  it("the chevron swaps in place on toggle and the toggle node is never re-created", () => {
    const ctx = minimalContext();
    const handle = loadToolRow(ctx)(item(), rowEnv(ctx, {}));
    const toggle = findAll(handle.root, "tool-toggle")[0]!;
    const glyph = toggle.children[0]!;
    const before = glyph.children[0]!;
    assert.equal(firstPathD(before), shapeD("chevron-right"), "collapsed rows point right");
    toggle.click();
    const after = glyph.children[0]!;
    assert.equal(findAll(handle.root, "tool-toggle")[0], toggle, "the toggle keeps its identity");
    assert.notEqual(after, before, "the glyph icon is swapped");
    assert.equal(firstPathD(after), shapeD("chevron-down"), "open rows point down");
    handle.dispose();
  });

  it("a kind change swaps the icon in place and keeps the row and toggle nodes", () => {
    const ctx = minimalContext();
    const handle = loadToolRow(ctx)(item({ kind: "read", title: "Read src/http/client.ts" }), rowEnv(ctx, {}));
    const root = handle.root;
    const toggle = findAll(root, "tool-toggle")[0]!;
    const readIcon = toggle.children[1]!;
    assert.equal(firstPathD(readIcon), shapeD("file-search"), "read maps to file-search");
    handle.update(item({ kind: "edit", title: "Edit src/http/client.ts" }));
    const editIcon = toggle.children[1]!;
    assert.notEqual(editIcon, readIcon, "the kind icon node is replaced");
    assert.equal(firstPathD(editIcon), shapeD("file-pen"), "edit maps to file-pen");
    assert.equal(handle.root, root, "the row root is the same node");
    assert.equal(findAll(root, "tool-toggle")[0], toggle, "the toggle is the same node");
    handle.dispose();
  });

  it("the hidden-failure notice is gated and keeps the glyph for forced colors", () => {
    const ctx = minimalContext();
    const el = ctx.mountPoint("timeline");
    const view = loadTimeline(ctx)(asHTMLElement(el), timelineEnv(ctx, {
      visibility: {
        reasoningMode: () => "auto",
        toolMode: () => "hide",
        subscribe: () => () => undefined,
      },
    }));
    view.append({ type: "tool", id: "t1", toolCallId: "c1", title: "Boom", kind: "execute", status: "failed" });
    const notice = el.children.find((c) => c.classList.contains("tool-failure"))!;
    assert.ok(notice, "the notice mounts while tool calls are hidden");
    const icon = notice.children[0]!;
    assert.equal(icon.tag, "svg");
    assert.equal(icon.getAttribute("class"), "acp-icon");
    assert.equal(icon.children[0]!.tag, "circle", "circle-x leads with its ring");
    assert.equal(icon.children[0]!.getAttribute("r"), "10");
    const glyph = findAll(notice, "tool-failure-glyph")[0]!;
    assert.ok(glyph.classList.contains("sr-only"), "the glyph text is visually hidden while the icon shows");
    assert.equal(glyph.textContent, "✗");
    assert.equal(findAll(notice, "tool-failure-text")[0]!.textContent, "Tool call failed: Boom");
    view.dispose();
  });

  it("a whole-row tool patch replaces the hidden and last tool copies", () => {
    const before = { type: "tool", id: "t1", toolCallId: "c1", title: "Old", kind: "execute", status: "running", html: "", locations: [{ path: "a.ts" }], canCancel: true };
    const after = { type: "tool", id: "t1", toolCallId: "c1", title: "New", kind: "execute", status: "done", html: "" };

    const hiddenCtx = minimalContext();
    const hiddenEl = hiddenCtx.mountPoint("timeline");
    const hiddenView = loadTimeline(hiddenCtx)(asHTMLElement(hiddenEl), timelineEnv(hiddenCtx, {
      visibility: { reasoningMode: () => "auto", toolMode: () => "hide", subscribe: () => () => undefined },
    }));
    hiddenView.append(before);
    hiddenView.patch("t1", after);
    const hidden = hiddenView.toolItems()[0]!;
    assert.equal(hidden.title, "New");
    assert.equal("locations" in hidden, false, "deleted fields do not stay in the hidden tool copy");
    assert.equal("canCancel" in hidden, false);
    hiddenView.dispose();

    const shownCtx = minimalContext();
    const shownEl = shownCtx.mountPoint("timeline");
    const shownView = loadTimeline(shownCtx)(asHTMLElement(shownEl), timelineEnv(shownCtx));
    shownView.append(before);
    shownView.patch("t1", after);
    const shown = shownView.toolItems()[0]!;
    assert.equal(shown.title, "New");
    assert.equal("locations" in shown, false, "deleted fields do not stay in lastToolItems");
    assert.equal("canCancel" in shown, false);
    shownView.dispose();
  });
});

describe("tool rows that name a session, and the file of a plan", () => {
  it("a known session is a button for that conversation; an unknown one is text", () => {
    const ctx = minimalContext();
    const sent: Record<string, unknown>[] = [];
    const block = (over: object) => ({ id: "t1", toolCallId: "t1", title: "Ask", kind: "other", status: "paused", html: "", blocks: [{ kind: "session", sessionId: "s2", ...over }] });
    const row = loadToolRow(ctx)(block({ label: "Session s2" }), rowEnv(ctx, { emit: intent => { sent.push(intent); } }));
    assert.equal(textOf(findAll(row.root, "acp-chip")[0]!), "paused");
    assert.equal(findAll(row.root, "tool-label")[0]!.textContent, "Session s2");
    assert.equal(findAll(row.root, "session-link").length, 0);
    row.update(block({ label: "Reader", open: { childId: "c7" } }));
    findAll(row.root, "session-link")[0]!.click();
    row.update(block({ label: "Root conversation", open: {} }));
    findAll(row.root, "session-link")[0]!.click();
    assert.deepEqual(sent.map(intent => ({ ...intent })), [{ t: "open-session", childId: "c7" }, { t: "open-session" }]);
    row.dispose();
  });
});
