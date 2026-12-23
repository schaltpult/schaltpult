// 06.2-24: the mounted composer in a REAL Chromium browser against the built
// production renderer — accessible naming/help, send semantics, focus
// retention across same-chat updates, and per-chat draft restoration on
// switching. Unit coverage stays on the shared fake DOM (Mocha).
import { test, expect } from "@playwright/test";
import { openRenderer, type Renderer } from "./support/rendererHarness.js";

async function chat(r: Renderer, overrides: Record<string, unknown> = {}) {
  await r.showChat({
    chatId: "c1",
    bannerTitle: "agent",
    availableCommands: [{ name: "build", description: "Build it" }],
    ...overrides,
  });
}

function assertNoErrors(r: Renderer) {
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
}

test.describe("U02 composer (built renderer)", () => {

  test("Enter sends once; Shift+Enter inserts a newline and sends nothing", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      const input = r.page.locator("[data-role='composer-input']");
      await input.click();
      await input.fill("hello");
      await input.press("Enter");
      await r.waitForMessage((m) => m.command === "chat/send" && m.text === "hello");
      await input.fill("two");
      await input.press("Shift+Enter");
      expect(await input.inputValue()).toContain("\n");
      const sends = (await r.sent()).filter((m) => m.command === "chat/send");
      expect(sends).toHaveLength(1);
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("the send-action button is absent on idle and v1 (no host offer) and sends the draft when offered", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      const control = r.page.locator("[data-role='composer-send-now']");
      await expect(control).toHaveCount(0);
      // A running v1/unknown chat carries no sendNowOffered fact.
      await r.receive({ t: "turn", chatId: "c1", phase: "running", ready: true });
      await expect(control).toHaveCount(0);
      await expect(r.page.locator("[data-role='composer-btn']")).toContainText("Stop");
      // Idle stays absent even when an explicit false is pushed.
      await r.receive({ t: "turn", chatId: "c1", phase: "idle", ready: true, sendNowOffered: false });
      await expect(control).toHaveCount(0);
      // Offered busy v2: the send action appears, ignores an empty draft and sends mode send-now.
      await r.receive({ t: "turn", chatId: "c1", phase: "running", ready: true, sendNowOffered: true });
      await expect(control).toBeVisible();
      await expect(control).toHaveText("Send now");
      await expect(control).toHaveAttribute("aria-label", "Send now");
      expect(await control.getAttribute("aria-pressed")).toBeNull();
      await expect(control).not.toHaveAttribute("aria-disabled", "true");
      const input = r.page.locator("[data-role='composer-input']");
      await input.fill("now");
      await control.click();
      const sent = await r.waitForMessage((m) => m.command === "chat/send" && m.text === "now");
      expect(sent.mode).toBe("send-now");
      await expect(input).toHaveValue("");
      // The default flips the button label and its action mode live.
      await r.receive({ t: "turn", chatId: "c1", phase: "running", ready: true, sendNowOffered: true, sendNowDefault: true });
      await expect(control).toHaveText("Queue");
      await expect(control).toHaveAttribute("aria-label", "Add to queue");
      await input.fill("queued");
      await control.click();
      const queued = await r.waitForMessage((m) => m.command === "chat/send" && m.text === "queued");
      expect(queued.mode).toBeUndefined();
      await expect(input).toHaveValue("");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("same-chat session-meta preserves the focused textarea and its selection", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      const input = r.page.locator("[data-role='composer-input']");
      await input.click();
      await input.fill("a long draft message");
      await input.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(2, 5));
      await r.receive({ t: "session-meta", chatId: "c1", bannerTitle: "renamed", usage: { used: 1, size: 100 } });
      await expect(input).toBeFocused();
      expect(await input.evaluate((el) => {
        const t = el as HTMLTextAreaElement;
        return [t.selectionStart, t.selectionEnd];
      })).toEqual([2, 5]);
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("attachment chips: no horizontal overflow at 360/280px; Attach reachable on the ladder (UI-16)", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await r.receive({
        t: "chat-attachments",
        chatId: "c1",
        supported: true,
        attachments: [
          { id: "att-1", name: "a-very-long-attachment-filename-final.txt", size: 12288 },
          { id: "att-2", name: "second file.png", size: 2048 },
          { id: "att-3", name: "pasted-image-1.png", size: 70, image: true },
        ],
      });
      const row = r.page.locator("[data-role=attachment-row]");
      await expect(row).toBeVisible();
      await expect(r.page.locator(".attachment-chip")).toHaveCount(3);
      // 09.1-02: the pasted chip renders the image glyph (distinct from the
      // file glyph) and the image-kind a11y label.
      const glyphs = r.page.locator(".attachment-chip .attach-glyph");
      expect(await glyphs.allTextContents()).toEqual(["▤", "▤", "◈"]);
      await expect(r.page.locator(".attachment-chip").nth(2)).toHaveAttribute(
        "aria-label", "pasted-image-1.png, 70 B, image");
      const attach = r.page.locator("[data-role='composer-attach']");
      for (const width of [360, 280]) {
        await r.page.setViewportSize({ width, height: 600 });
        // UI-14/UI-16: no horizontal page scroll with chips present.
        const overflow = await r.page.evaluate(() => ({
          doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          body: document.body.scrollWidth - document.body.clientWidth,
        }));
        expect(overflow, `width ${width}`).toEqual({ doc: 0, body: 0 });
        await expect(attach).toBeVisible();
        await expect(attach).toBeEnabled();
      }
      // 09-05 (D9-10): Attach drives the hidden local file input — driving it
      // via setInputFiles avoids opening the real OS picker in CI; the old
      // host-dialog chat/attach intent is no longer emitted by the renderer.
      const hidden = r.page.locator("[data-role='composer-file-input']");
      await expect(hidden).toHaveAttribute("type", "file");
      await expect(hidden).toHaveAttribute("multiple", "");
      await r.page.setInputFiles("[data-role='composer-file-input']", {
        name: "browser-note.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("browser file payload", "utf8"),
      });
      await r.waitForMessage((m) => m.command === "chat/attach-client-file");
      await r.page.locator(".attachment-remove").first().click();
      await r.waitForMessage((m) => m.command === "chat/attach-remove" && m.attachmentId === "att-1");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });


  // 09-05 (G-09-2): attach → hidden file input → chat/attach-client-file with
  // base64 bytes + basename; a host chip push renders — no path ever appears
  // in any intent payload (T-9-17).
  test("attach flows local file bytes to the host as chat/attach-client-file", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await r.receive({ t: "chat-attachments", chatId: "c1", supported: true, attachments: [] });
      await r.page.setInputFiles("[data-role='composer-file-input']", {
        name: "local-note.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("picked locally", "utf8"),
      });
      const intent = await r.waitForMessage((m) => m.command === "chat/attach-client-file");
      expect(intent.name).toBe("local-note.txt");
      expect(intent.bytesBase64).toBe(Buffer.from("picked locally", "utf8").toString("base64"));
      expect(Object.keys(intent).sort()).toEqual(["bytesBase64", "chatId", "command", "mimeType", "name"]);
      expect((await r.sent()).filter((m) => m.command === "chat/attach")).toEqual([]);
      // The host pushes the chip; the renderer holds no bytes after handoff.
      await r.receive({
        t: "chat-attachments",
        chatId: "c1",
        supported: true,
        attachments: [{ id: "att-9", name: "local-note.txt", size: 14 }],
      });
      await expect(r.page.locator(".attachment-chip")).toHaveCount(1);
      await expect(r.page.locator(".attachment-chip").first()).toContainText("local-note.txt");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  // 09-07 (UI-SPEC rows 87/103/119/137/183): an oversize pick must show a
  // VISIBLE error note — the sr-only treatment clipped it to 1px, which no
  // fakeDom assertion can observe (no layout). Playwright visibility is the
  // proof the notice is not a silent no-op.
  test("oversize picks show a visible per-kind note and never reach the host (2.5 MiB other / 8.5 MiB image)", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      await r.page.setInputFiles("[data-role='composer-file-input']", {
        name: "big-notes.txt",
        mimeType: "text/plain",
        buffer: Buffer.alloc(2.5 * 1024 * 1024, 0x61),
      });
      const note = r.page.locator("[data-role='composer-file-note']");
      await expect(note).toBeVisible();
      await expect(note).toContainText("big-notes.txt is larger than 2 MB and was not added.");

      await r.page.setInputFiles("[data-role='composer-file-input']", {
        name: "huge-photo.png",
        mimeType: "image/png",
        buffer: Buffer.alloc(8.5 * 1024 * 1024, 0x89),
      });
      await expect(note).toBeVisible();
      await expect(note).toContainText("huge-photo.png is larger than 8 MB and was not added.");
      expect((await r.sent()).filter((m) => m.command === "chat/attach-client-file")).toEqual([]);
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("attachment composer ladder 240/320/480px: no page scroll, \[data-role='timeline'\] is the sole scroll region (UI-14/UI-16)", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 480, height: 700 } });
    const r = await openRenderer(ctx);
    try {
      await chat(r, { draft: "send these" });
      await r.receive({
        t: "op",
        chatId: "c1",
        rev: 1,
        op: {
          kind: "append",
          item: {
            type: "agent",
            id: "m1",
            html: `<div class='md'><p>${"tall content ".repeat(2000)}</p></div>`,
          },
        },
      });
      await r.receive({
        t: "chat-attachments",
        chatId: "c1",
        supported: true,
        attachments: [
          { id: "att-1", name: "an-extremely-long-attachment-filename-that-must-wrap.txt", size: 4096 },
          { id: "att-2", name: "notes.md", size: 512 },
          { id: "att-3", name: "pasted-image-3-with-a-long-name.png", size: 8192, image: true },
        ],
      });
      const attach = r.page.locator("[data-role='composer-attach']");
      for (const width of [240, 320, 480]) {
        await r.page.setViewportSize({ width, height: 700 });
        const overflow = await r.page.evaluate(() => ({
          doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          body: document.body.scrollWidth - document.body.clientWidth,
        }));
        expect(overflow, `width ${width}`).toEqual({ doc: 0, body: 0 });
        // Essential action reachable by deliberate scroll on the ladder.
        await attach.scrollIntoViewIfNeeded();
        expect(await attach.isVisible(), `attach visible at ${width}`).toBe(true);
        // UI-14: only the timeline (plus the composer/chip internal regions)
        // may scroll vertically — the page itself never becomes the scroller.
        const scrollers = await r.page.evaluate(() => {
          const out: string[] = [];
          for (const el of Array.from(document.querySelectorAll("*"))) {
            const cs = getComputedStyle(el);
            if (!/(auto|scroll)/.test(cs.overflowY)) continue;
            if (el.scrollHeight > el.clientHeight + 1) {
              out.push((el as HTMLElement).dataset.role || el.id || el.tagName);
            }
          }
          return out;
        });
        const allowed = new Set(["timeline", "bottom", "TEXTAREA", "attachment-row", "composer-input"]);
        const illegal = scrollers.filter((s) => !allowed.has(s));
        expect(illegal, `width ${width} scrollers: ${scrollers.join(",")}`).toEqual([]);
        expect(scrollers).toContain("timeline");
      }
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  // 09.1-02 (ATT-01-PI): the REAL browser paste path against the compiled
  // composer — a DataTransfer image blob becomes the paste intent (bytes
  // once, first image item only) and the host push renders the image chip;
  // a text-only paste stays native (no chip, no intent, no insertion).
  test("real image paste adds the chip and rides the send; text paste stays native", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    const PNG_B64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    try {
      await chat(r);
      const input = r.page.locator("[data-role='composer-input']");
      await input.click();
      const dispatchPaste = (payload: string) => input.evaluate((el, p) => {
        const dt = new DataTransfer();
        if (p === "image") {
          const b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          dt.items.add(new File([bytes], "image.png", { type: "image/png" }));
        } else {
          dt.setData("text/plain", p);
        }
        const ev = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "clipboardData", { value: dt });
        el.dispatchEvent(ev);
      }, payload);

      // Image paste → the paste intent carries exactly the PNG bytes once.
      await dispatchPaste("image");
      const pasteMsg = await r.waitForMessage((m) => m.command === "chat/attach-paste-image");
      expect(pasteMsg.chatId).toBe("c1");
      expect(pasteMsg.mime).toBe("image/png");
      expect(pasteMsg.fileName).toBeUndefined(); // generic bitmap name is not a filename
      expect(Buffer.from(pasteMsg.bytesBase64 as string, "base64"))
        .toEqual(Buffer.from(PNG_B64, "base64"));

      // Host push renders the image chip with the image glyph + label.
      await r.receive({
        t: "chat-attachments",
        chatId: "c1",
        supported: true,
        attachments: [{ id: "att-i1", name: "pasted-image-1.png", size: 70, image: true }],
      });
      await expect(r.page.locator(".attachment-chip .attach-glyph")).toHaveText("◈");
      await expect(r.page.locator(".attachment-chip")).toHaveAttribute(
        "aria-label", "pasted-image-1.png, 70 B, image");

      // Enter send reaches the harness with the image attachment id.
      await input.fill("look at this");
      await input.press("Enter");
      const send = await r.waitForMessage((m) => m.command === "chat/send" && m.text === "look at this");
      expect(send.attachmentIds).toEqual(["att-i1"]);

      // Text-only paste: no intent, no chip, value untouched by the handler.
      await input.fill("plain stays");
      await dispatchPaste("plain stays");
      const pastes = (await r.sent()).filter((m) => m.command === "chat/attach-paste-image");
      expect(pastes).toHaveLength(1); // only the earlier image paste
      await expect(r.page.locator("[data-role=attachment-row]")).toHaveCount(0);
      expect(await input.inputValue()).toBe("plain stays");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  // WR-01: a >5 MiB clipboard image is dropped from file.size BEFORE
  // arrayBuffer()/toBase64() — no encode, no paste intent across the bridge.
  test("oversized clipboard image is dropped before any read or encode (WR-01)", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r);
      const input = r.page.locator("[data-role='composer-input']");
      await input.click();
      await input.evaluate((el) => {
        const bytes = new Uint8Array(8 * 1024 * 1024 + 1);
        bytes[0] = 0x89; bytes[1] = 0x50; // PNG magic — only size differs
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], "image.png", { type: "image/png" }));
        const ev = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "clipboardData", { value: dt });
        el.dispatchEvent(ev);
      });
      await r.page.waitForTimeout(200);
      expect((await r.sent()).filter((m) => m.command === "chat/attach-paste-image")).toHaveLength(0);
      await expect(r.page.locator(".attachment-chip")).toHaveCount(0);
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  // WR-03: the paste channel is gated like Attach/Send — a paste while a
  // turn is busy never becomes a draft intent; back at idle it works again.
  // 17-02 QUEUE-02 inverted the busy gate: paste/attach/files/slash stay
  // usable during a running turn (Send alone becomes Stop). The WR-03 spec
  // row now pins the inverted contract.
  test("image paste still attaches while the turn is busy (WR-03, 17-02 QUEUE-02 inversion)", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    const dispatchImagePaste = () => r.page.locator("[data-role='composer-input']").evaluate((el) => {
      const b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], "image.png", { type: "image/png" }));
      const ev = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "clipboardData", { value: dt });
      el.dispatchEvent(ev);
    });
    try {
      await chat(r);
      await r.page.locator("[data-role='composer-input']").click();
      await r.receive({ t: "turn", chatId: "c1", phase: "running", ready: true });
      await dispatchImagePaste();
      await r.waitForMessage((m) => m.command === "chat/attach-paste-image");
      // Still accepted when idle (gate inversion, not a removed gate).
      await r.receive({ t: "turn", chatId: "c1", phase: "idle", ready: true });
      await dispatchImagePaste();
      await r.waitForMessage((m) => m.command === "chat/attach-paste-image");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  // 09.1-03 (G-09.1-2): real environments deliver the screenshot via
  // clipboardData.files or a text/html data-URI string flavor — each shape
  // must attach with one intent and the correct bytes.
  test("alternate clipboard shapes attach: files-list, html data-URI, getAsFile-null", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    const PNG_B64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const pasteIntents = async () => (await r.sent()).filter((m) => m.command === "chat/attach-paste-image");
    try {
      await chat(r);
      const input = r.page.locator("[data-role='composer-input']");
      await input.click();

      // Shape 1: image only in clipboardData.files, items empty.
      await input.evaluate((el, b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], "image.png", { type: "image/png" }));
        const ev = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "clipboardData", { value: { items: [], files: dt.files } });
        el.dispatchEvent(ev);
      }, PNG_B64);
      await expect.poll(async () => (await pasteIntents()).length).toBe(1);
      const m1 = (await pasteIntents())[0]!;
      expect(m1["mime"]).toBe("image/png");
      expect(Buffer.from(m1["bytesBase64"] as string, "base64"))
        .toEqual(Buffer.from(PNG_B64, "base64"));

      // Shape 2: only a text/html string flavor carrying a data-URI img.
      // getAsString delivers asynchronously — the impl must not rely on sync.
      await input.evaluate((el, b64) => {
        const markup = `<meta charset="utf-8"><img src="data:image/png;base64,${b64}">`;
        const items = [{
          kind: "string",
          type: "text/html",
          getAsString: (cb: (s: string) => void) => { setTimeout(() => cb(markup), 10); },
        }];
        const ev = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "clipboardData", { value: { items, files: [] } });
        el.dispatchEvent(ev);
      }, PNG_B64);
      await expect.poll(async () => (await pasteIntents()).length).toBe(2);
      const m2 = (await pasteIntents())[1]!;
      expect(m2["mime"]).toBe("image/png"); // data-URI mediatype is the hint
      expect(m2["bytesBase64"]).toBe(PNG_B64); // base64 body passes through verbatim

      // Shape 3: file-kind image item whose getAsFile() is null + files holds it.
      await input.evaluate((el, b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], "image.png", { type: "image/png" }));
        const items = [{
          kind: "file",
          type: "image/png",
          getAsFile: () => null,
        }];
        const ev = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "clipboardData", { value: { items, files: dt.files } });
        el.dispatchEvent(ev);
      }, PNG_B64);
      await expect.poll(async () => (await pasteIntents()).length).toBe(3);
      const m3 = (await pasteIntents())[2]!;
      expect(m3["mime"]).toBe("image/png");
      expect(Buffer.from(m3["bytesBase64"] as string, "base64"))
        .toEqual(Buffer.from(PNG_B64, "base64"));

      // Regression pin: the single File-in-items shape still emits exactly once.
      await input.evaluate((el) => {
        const b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], "image.png", { type: "image/png" }));
        const ev = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "clipboardData", { value: dt });
        el.dispatchEvent(ev);
      });
      await expect.poll(async () => (await pasteIntents()).length).toBe(4);

      // Text/plain-only paste stays native: no new intent, value untouched.
      await input.fill("still native");
      await input.evaluate((el) => {
        const dt = new DataTransfer();
        dt.setData("text/plain", "typed text");
        const ev = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "clipboardData", { value: dt });
        el.dispatchEvent(ev);
      });
      await r.page.waitForTimeout(200);
      expect(await pasteIntents()).toHaveLength(4);
      await expect(r.page.locator(".attachment-chip")).toHaveCount(0);
      expect(await input.inputValue()).toBe("still native");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  // 09.1-03 (CROSS-06): no silent failure path remains in onPaste — an
  // image-ish paste that yields no bytes, and a rejected arrayBuffer()
  // read, each show a visible note; a later success retires the note.
  test("unextractable and failed-read pastes show a visible note, never silent", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    const pasteIntents = async () => (await r.sent()).filter((m) => m.command === "chat/attach-paste-image");
    try {
      await chat(r);
      const input = r.page.locator("[data-role='composer-input']");
      const note = r.page.locator("[data-role='composer-paste-note']");
      await input.click();

      // Image-ish but unextractable: null getAsFile + empty files + no html.
      await input.evaluate(() => {
        const items = [{ kind: "file", type: "image/png", getAsFile: () => null }];
        const ev = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "clipboardData", { value: { items, files: [] } });
        (document.querySelector("[data-role='composer-input']") as HTMLElement).dispatchEvent(ev);
      });
      await r.page.waitForTimeout(200);
      expect(await pasteIntents()).toHaveLength(0);
      await expect(note).toHaveText(/^Image not attached:/);

      // Rejected arrayBuffer(): paste is already taken, read fails — note,
      // no intent, no unhandled rejection.
      await input.evaluate(() => {
        const file = {
          name: "image.png", size: 70, type: "image/png",
          arrayBuffer: () => Promise.reject(new Error("read failed")),
        };
        const items = [{ kind: "file", type: "image/png", getAsFile: () => file }];
        const ev = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "clipboardData", { value: { items, files: [] } });
        (document.querySelector("[data-role='composer-input']") as HTMLElement).dispatchEvent(ev);
      });
      await r.page.waitForTimeout(200);
      expect(await pasteIntents()).toHaveLength(0);
      await expect(note).toHaveText(
        "Image not attached: couldn't read the image from the clipboard. If you copied a file, its path may not be readable — try the Attach button.");
      assertNoErrors(r);

      // A subsequent successful paste retires the note.
      await input.evaluate(() => {
        const b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], "image.png", { type: "image/png" }));
        const ev = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "clipboardData", { value: dt });
        (document.querySelector("[data-role='composer-input']") as HTMLElement).dispatchEvent(ev);
      });
      await expect.poll(async () => (await pasteIntents()).length).toBe(1);
      await expect(note).toHaveText("");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  // 09.1-04 (G-09.1-3): a Linux file-manager copy arrives as text/uri-list
  // (or a text/plain payload that is solely file:// URI lines) — the 4th
  // cascade step extracts the URI + real basename and emits exactly one
  // chat/attach-paste-uri intent. Non-image and mixed-text payloads stay
  // native; earlier cascade shapes keep precedence.
  test("uri-list and plain file:// string flavors emit one chat/attach-paste-uri intent (09.1-04)", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    const uriIntents = async () => (await r.sent()).filter((m) => m.command === "chat/attach-paste-uri");
    const dispatchStringPaste = (type: string, payload: string) =>
      r.page.locator("[data-role='composer-input']").evaluate((el, args) => {
        const [t, p] = args as [string, string];
        const items = [{
          kind: "string",
          type: t,
          getAsString: (cb: (s: string) => void) => { setTimeout(() => cb(p), 10); },
        }];
        const ev = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "clipboardData", { value: { items, files: [] } });
        el.dispatchEvent(ev);
        return (ev as Event).defaultPrevented;
      }, [type, payload]);
    try {
      await chat(r);
      const input = r.page.locator("[data-role='composer-input']");
      await input.click();

      // Shape 1: text/uri-list — first image-ext entry wins, comment lines
      // stripped, real basename carried; NO preventDefault (async payload).
      let prevented = await dispatchStringPaste(
        "text/uri-list",
        "# comment\r\nfile:///home/u/notes.txt\r\nfile:///home/u/pics/cat.png",
      );
      expect(prevented).toBe(false);
      let m = await r.waitForMessage((x) => x.command === "chat/attach-paste-uri");
      expect(m.chatId).toBe("c1");
      expect(m.uri).toBe("file:///home/u/pics/cat.png");
      expect(m.fileName).toBe("cat.png");
      expect(Object.keys(m).sort()).toEqual(["chatId", "command", "fileName", "uri"]);

      // Shape 2: text/plain whose ENTIRE trimmed payload is one file:// URI line.
      await dispatchStringPaste("text/plain", "file:///home/u/pics/cat.png");
      await expect.poll(async () => (await uriIntents()).length).toBe(2);
      m = (await uriIntents())[1]!;
      expect(m.uri).toBe("file:///home/u/pics/cat.png");
      expect(m.fileName).toBe("cat.png");

      // Mixed text/plain mentioning a URI stays native: no intent, no note.
      prevented = await dispatchStringPaste("text/plain", "see file:///home/u/pics/cat.png please");
      await r.page.waitForTimeout(200);
      expect(prevented).toBe(false);
      expect(await uriIntents()).toHaveLength(2);
      await expect(r.page.locator("[data-role='composer-paste-note']")).toHaveText("");

      // Non-image uri-list stays native: no intent, no note, no preventDefault.
      prevented = await dispatchStringPaste("text/uri-list", "file:///home/u/notes.txt");
      await r.page.waitForTimeout(200);
      expect(prevented).toBe(false);
      expect(await uriIntents()).toHaveLength(2);
      await expect(r.page.locator("[data-role='composer-paste-note']")).toHaveText("");

      // Regression pin: cascade precedence — a File in items beats the URI
      // flavors; the byte path (chat/attach-paste-image) still fires once.
      await input.evaluate(() => {
        const b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], "image.png", { type: "image/png" }));
        dt.setData("text/uri-list", "file:///home/u/pics/cat.png");
        const ev = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "clipboardData", { value: dt });
        (document.querySelector("[data-role='composer-input']") as HTMLElement).dispatchEvent(ev);
      });
      await r.waitForMessage((x) => x.command === "chat/attach-paste-image");
      expect(await uriIntents()).toHaveLength(2); // no additional URI intent
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  // 09.1-05 (G-09.1-4 / G-09.1-5): gap-closure pins — a plain text paste
  // whose clipboard ALSO carries a text/html flavor must stay native (no
  // note, no intent, no suppressed insertion), and a URI-flavor accept must
  // leave the textarea clean — the raw file:// line may never ride a send.
  test("html-flavor plain pastes stay native; uri accepts leave a clean textarea (09.1-05)", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    const dispatchFlavors = (flavors: { type: string; payload: string }[]) =>
      r.page.locator("[data-role='composer-input']").evaluate((el, args) => {
        const items = (args as { type: string; payload: string }[]).map((f) => ({
          kind: "string",
          type: f.type,
          getAsString: (cb: (s: string) => void) => { setTimeout(() => cb(f.payload), 10); },
        }));
        const ev = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "clipboardData", { value: { items, files: [] } });
        el.dispatchEvent(ev);
        return (ev as Event).defaultPrevented;
      }, flavors);
    try {
      await chat(r);
      const input = r.page.locator("[data-role='composer-input']");
      const note = r.page.locator("[data-role='composer-paste-note']");
      await input.click();

      // G-09.1-4: plain+html clipboard (editor/browser copy). A usable
      // text/plain flavor exists → native insertion, no note, no intent.
      await input.fill("before");
      let prevented = await dispatchFlavors([
        { type: "text/plain", payload: "hello world" },
        { type: "text/html", payload: "<p>hello world</p>" },
      ]);
      await r.page.waitForTimeout(300);
      expect(prevented).toBe(false);
      await expect(note).toHaveText("");
      expect((await r.sent()).filter((m) => m.command.startsWith("chat/attach-paste"))).toHaveLength(0);

      // Empty-plain+html: the vacuous entries.every() on [] must not
      // classify this as a URI paste — no note, no intent.
      prevented = await dispatchFlavors([
        { type: "text/plain", payload: "" },
        { type: "text/html", payload: "<p>x</p>" },
      ]);
      await r.page.waitForTimeout(300);
      expect(prevented).toBe(false);
      await expect(note).toHaveText("");
      expect((await r.sent()).filter((m) => m.command.startsWith("chat/attach-paste"))).toHaveLength(0);

      // G-09.1-5: URI accept strips the inserted URI line — simulate the
      // real-world post-insert state by pre-filling exactly as the browser
      // would insert it; after the accept settles the value is clean.
      await input.fill("file:///home/u/pic.PNG");
      await dispatchFlavors([{ type: "text/uri-list", payload: "file:///home/u/pic.PNG" }]);
      const uri = await r.waitForMessage((m) => m.command === "chat/attach-paste-uri");
      expect(uri.uri).toBe("file:///home/u/pic.PNG");
      expect(uri.fileName).toBe("pic.PNG");
      await expect.poll(async () => await input.inputValue()).toBe("");
      expect((await r.sent()).filter((m) => m.command === "chat/attach-paste-uri")).toHaveLength(1);

      // Plain text mentioning a URI stays fully native (existing pin, kept).
      await input.fill("see file:///tmp/a.txt here");
      prevented = await dispatchFlavors([{ type: "text/plain", payload: "see file:///tmp/a.txt here" }]);
      await r.page.waitForTimeout(300);
      expect(prevented).toBe(false);
      expect(await input.inputValue()).toBe("see file:///tmp/a.txt here");
      await expect(note).toHaveText("");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  // 28-08 (FIX-16): recovery owns the chat's context, so every clipboard
  // ingress — immediate and deferred — must be inert in the REAL built
  // renderer before notes, emissions or draft mutation. The cascade and
  // attachment limits themselves are unchanged.
  test.describe("recovery blocks every clipboard flavor (FIX-16)", () => {
    const RECOVERY = {
      t: "recovery",
      chatId: "c1",
      kind: "gone",
      agentName: "demo-agent",
      agentDisplayName: "Demo Agent",
      cwd: "/workspace/repo",
    } as const;
    const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

    async function openBlocked(context: Parameters<typeof openRenderer>[0]) {
      const r = await openRenderer(context);
      await r.showChat({ chatId: "c1", draft: "kept draft" });
      await r.receive({
        t: "chat-attachments",
        chatId: "c1",
        supported: true,
        attachments: [{ id: "att-1", name: "keep.txt", size: 4 }],
      });
      await r.receive({ ...RECOVERY });
      const input = r.page.locator("[data-role='composer-input']");
      await input.click();
      return { r, input };
    }

    async function expectInert(
      r: Renderer,
      input: ReturnType<Renderer["page"]["locator"]>,
      baseline: number,
      draft = "kept draft",
    ): Promise<void> {
      await r.page.waitForTimeout(200);
      const sent = (await r.sent()).slice(baseline);
      expect(sent.filter((m) => String(m.command).startsWith("chat/attach-paste"))).toEqual([]);
      expect(sent.filter((m) => m.command === "chat/send")).toEqual([]);
      expect(sent.filter((m) => m.command === "chat/draft")).toEqual([]);
      expect(await input.inputValue()).toBe(draft);
      await expect(r.page.locator(".attachment-chip")).toHaveCount(1);
      await expect(r.page.locator("[data-role='composer-paste-note']")).toHaveText("");
      expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
    }

    test("immediate shapes: item file, files fallback, html data URI, URI list, plain URI and oversize", async ({ context }) => {
      const { r, input } = await openBlocked(context);
      const dispatch = (shape: string, payload = "") => input.evaluate((el, args) => {
        const [shape, payload, b64] = args as [string, string, string];
        const ev = new Event("paste", { bubbles: true, cancelable: true });
        if (shape === "item") {
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          const dt = new DataTransfer();
          dt.items.add(new File([bytes], "image.png", { type: "image/png" }));
          Object.defineProperty(ev, "clipboardData", { value: dt });
        } else if (shape === "files") {
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          const dt = new DataTransfer();
          dt.items.add(new File([bytes], "image.png", { type: "image/png" }));
          Object.defineProperty(ev, "clipboardData", { value: { items: [], files: dt.files } });
        } else if (shape === "html" || shape === "html-fallback") {
          const html = shape === "html"
            ? `<img src="data:image/png;base64,${b64}">`
            : "<p>no image here</p>";
          const items = [
            { kind: "string", type: "text/html", getAsString: (cb: (s: string) => void) => { setTimeout(() => cb(html), 0); } },
          ];
          if (shape === "html-fallback") {
            items.push({ kind: "string", type: "text/plain", getAsString: (cb: (s: string) => void) => { setTimeout(() => cb(payload), 0); } });
          }
          Object.defineProperty(ev, "clipboardData", { value: { items, files: [] } });
        } else if (shape === "uri" || shape === "plain-uri") {
          const type = shape === "uri" ? "text/uri-list" : "text/plain";
          const items = [{
            kind: "string", type,
            getAsString: (cb: (s: string) => void) => { setTimeout(() => cb(payload), 0); },
          }];
          Object.defineProperty(ev, "clipboardData", { value: { items, files: [] } });
        } else if (shape === "oversize") {
          const file = { name: "huge.png", size: 8 * 1024 * 1024 + 1, type: "image/png", arrayBuffer: async () => new ArrayBuffer(4) };
          const items = [{ kind: "file", type: "image/png", getAsFile: () => file }];
          Object.defineProperty(ev, "clipboardData", { value: { items, files: [] } });
        }
        el.dispatchEvent(ev);
      }, [shape, payload, PNG_B64]);

      await dispatch("item");
      await dispatch("files");
      await dispatch("html");
      // A real file-manager copy has already inserted the URI line natively.
      await input.fill("file:///home/u/pics/cat.png");
      const baseline = (await r.sent()).length;
      await dispatch("uri", "file:///home/u/pics/cat.png");
      await expectInert(r, input, baseline, "file:///home/u/pics/cat.png");

      await input.fill("kept draft");
      await input.fill("file:///home/u/pics/plain.png");
      const uriBaseline = (await r.sent()).length;
      await dispatch("plain-uri", "file:///home/u/pics/plain.png");
      await expectInert(r, input, uriBaseline, "file:///home/u/pics/plain.png");

      await input.fill("kept draft");
      const fallbackBaseline = (await r.sent()).length;
      await dispatch("html-fallback", "file:///home/u/pics/cat.png");
      await expectInert(r, input, fallbackBaseline, "kept draft");

      const oversizeBaseline = (await r.sent()).length;
      await dispatch("oversize");
      await expectInert(r, input, oversizeBaseline, "kept draft");
      expect(r.pageErrors()).toEqual([]);
    });

    test("deferred file reads started while eligible: fulfillment and rejection emit nothing after recovery", async ({ browser }) => {
      for (const mode of ["resolve", "reject"] as const) {
        const ctx = await browser.newContext();
        try {
          const { r, input } = await openBlocked(ctx);
          // Start the read from an eligible state, then let recovery land.
          await r.receive({ ...RECOVERY, kind: "none" });
          const baseline = (await r.sent()).length;
          await input.evaluate((el) => {
            const file = {
              name: "slow.png",
              size: 70,
              type: "image/png",
              arrayBuffer: () => new Promise<ArrayBuffer>((resolve, reject) => {
                const w = window as unknown as Record<string, unknown>;
                w.__resolveRead = resolve;
                w.__rejectRead = reject;
              }),
            };
            const ev = new Event("paste", { bubbles: true, cancelable: true });
            Object.defineProperty(ev, "clipboardData", {
              value: { items: [{ kind: "file", type: "image/png", getAsFile: () => file }], files: [] },
            });
            el.dispatchEvent(ev);
          });
          await r.receive({ ...RECOVERY });
          await input.evaluate((_el, which) => {
            const w = window as unknown as Record<string, unknown>;
            if (which === "resolve") (w.__resolveRead as (b: ArrayBuffer) => void)(new ArrayBuffer(8));
            else (w.__rejectRead as (e: Error) => void)(new Error("read failed"));
          }, mode);
          await expectInert(r, input, baseline, "kept draft");
        } finally {
          await ctx.close();
        }
      }
    });

    test("deferred getAsString callbacks (URI, HTML and HTML fallback) emit nothing after recovery", async ({ browser }) => {
      for (const shape of ["uri", "html", "html-fallback"] as const) {
        const ctx = await browser.newContext();
        try {
          const { r, input } = await openBlocked(ctx);
          await r.receive({ ...RECOVERY, kind: "none" });
          if (shape === "uri") await input.fill("file:///home/u/pics/cat.png");
          const baseline = (await r.sent()).length;
          await input.evaluate((el, which) => {
            const items = which === "uri"
              ? [{ kind: "string", type: "text/uri-list", getAsString: (cb: (s: string) => void) => {
                  (window as unknown as Record<string, unknown>).__deliver = cb;
                } }]
              : [
                  { kind: "string", type: "text/html", getAsString: (cb: (s: string) => void) => {
                    (window as unknown as Record<string, unknown>).__deliverHtml = cb;
                  } },
                  ...(which === "html-fallback"
                    ? [{ kind: "string", type: "text/plain", getAsString: (cb: (s: string) => void) => {
                        (window as unknown as Record<string, unknown>).__deliverPlain = cb;
                      } }]
                    : []),
                ];
            const ev = new Event("paste", { bubbles: true, cancelable: true });
            Object.defineProperty(ev, "clipboardData", { value: { items, files: [] } });
            el.dispatchEvent(ev);
          }, shape);
          await r.receive({ ...RECOVERY });
          await input.evaluate((_el, which) => {
            const w = window as unknown as Record<string, unknown>;
            if (which === "uri") (w.__deliver as (s: string) => void)("file:///home/u/pics/cat.png");
            else {
              (w.__deliverHtml as (s: string) => void)(
                which === "html" ? `<img src="data:image/png;base64,${"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="}">` : "<p>no image here</p>",
              );
              // html-fallback: the inert html callback never starts the URI
              // fallback, so no plain-flavor delivery is available (or needed).
            }
          }, shape);
          await expectInert(r, input, baseline, shape === "uri" ? "file:///home/u/pics/cat.png" : "kept draft");
        } finally {
          await ctx.close();
        }
      }
    });

    test("a blocked real attach pick emits no intent and no note", async ({ context }) => {
      const { r } = await openBlocked(context);
      const baseline = (await r.sent()).length;
      await r.page.setInputFiles("[data-role='composer-file-input']", {
        name: "blocked-note.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("blocked pick", "utf8"),
      });
      await r.page.waitForTimeout(200);
      const sent = (await r.sent()).slice(baseline);
      expect(sent.filter((m) => m.command === "chat/attach-client-file")).toEqual([]);
      await expect(r.page.locator("[data-role='composer-file-note']")).toHaveText("Files were not attached because the composer is not ready.");
      expect(r.pageErrors()).toEqual([]);
    });

    test("clearing recovery restores normal and busy input exactly", async ({ context }) => {
      const { r, input } = await openBlocked(context);
      await r.receive({ ...RECOVERY, kind: "none" });
      // The renderer applies the push asynchronously; Enter before it lands is
      // swallowed by the recovery gate. Attach mirrors that gate, so wait for it.
      await expect(r.page.locator(".composer-attach")).toBeEnabled();

      // Normal: Enter sends the retained draft with its chip.
      await input.press("Enter");
      const send = await r.waitForMessage((m) => m.command === "chat/send");
      expect(send.text).toBe("kept draft");
      expect(send.attachmentIds).toEqual(["att-1"]);

      // A fresh image paste attaches again.
      await input.evaluate((el, b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], "image.png", { type: "image/png" }));
        const ev = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "clipboardData", { value: dt });
        el.dispatchEvent(ev);
      }, PNG_B64);
      await r.waitForMessage((m) => m.command === "chat/attach-paste-image");

      // Busy: Enter still emits chat/send (the host queues) and paste still attaches.
      await r.receive({ t: "turn", chatId: "c1", phase: "running", ready: true });
      await input.fill("busy while running");
      await input.press("Enter");
      await r.waitForMessage((m) => m.command === "chat/send" && m.text === "busy while running");
      await input.evaluate((el, b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], "image.png", { type: "image/png" }));
        const ev = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "clipboardData", { value: dt });
        el.dispatchEvent(ev);
      }, PNG_B64);
      await expect.poll(async () => (await r.sent()).filter((m) => m.command === "chat/attach-paste-image").length).toBe(2);
      expect(r.pageErrors()).toEqual([]);
    });
  });
});
