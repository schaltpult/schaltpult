// T01 tracer: one production-bundle chat roundtrip in real Chromium.
// The fixture loads the ACTUAL dist/webview.js and the ACTUAL PANEL_STYLES
// production stylesheet — it must not reproduce app logic (T-06.2-06).
import { test, expect } from "@playwright/test";
import { openRenderer, type Renderer } from "./support/rendererHarness.js";

test("production chat: show-chat renders composer, Enter sends", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRenderer(ctx);
  try {
    await r.showChat({ availableCommands: [{ name: "build", description: "Build it" }] });

    const input = r.page.locator("[data-role='composer-input']");
    await expect(input).toBeVisible();
    await expect(r.page.locator("[data-role='composer-btn']")).toHaveText("Send");

    // Normal send intent through the real bundle (UI-01 Enter path).
    await input.click();
    await input.fill("hello from chromium");
    await input.press("Enter");
    await r.waitForMessage((m) => m.command === "chat/send" && (m as { text?: string }).text === "hello from chromium");
    await expect(input).toHaveValue(""); // send clears the composer

    // Any page error fails the test (fail-on-pageerror, T-06.2-06).
    expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("Send button path emits the same intent", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRenderer(ctx);
  try {
    await r.showChat({});
    await r.page.locator("[data-role='composer-input']").fill("btn send");
    await r.page.locator("[data-role='composer-btn']").click();
    await r.waitForMessage((m) => m.command === "chat/send" && (m as { text?: string }).text === "btn send");
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("regression 06.3-11: typed prompt reaches the timeline as a user row; a withdrawn echo removes it", async ({ browser }) => {
  const ctx = await browser.newContext();
  const r = await openRenderer(ctx);
  try {
    await r.showChat({});
    const input = r.page.locator("[data-role='composer-input']");
    await input.click();
    await input.fill("hello from chromium");
    await input.press("Enter");
    await r.waitForMessage((m) => m.command === "chat/send" && (m as { text?: string }).text === "hello from chromium");

    // Host side of the send: the client-owned echo append renders a user row.
    await r.receive({
      t: "op", chatId: "c1", rev: 1,
      op: { kind: "append", item: { type: "user", id: "user-1", text: "hello from chromium" } },
    });
    const row = r.page.locator("[data-role='timeline'] [data-id='user-1']");
    await expect(row).toHaveCount(1);
    await expect(row).toHaveText("hello from chromium");

    // The empty state is gone while the row exists...
    await expect(r.page.locator("[data-role='timeline-empty']")).toHaveCount(0);
    // ...and a withdrawn echo (prompt never reached the agent) removes it again.
    await r.receive({ t: "op", chatId: "c1", rev: 2, op: { kind: "remove", id: "user-1" } });
    await expect(row).toHaveCount(0);
    await expect(r.page.locator("[data-role='timeline-empty']")).toHaveCount(1);
    expect(r.pageErrors()).toEqual([]);
  } finally {
    await ctx.close();
  }
});

// Typing helper reused by slash.spec via import of the shared harness only.
export type { Renderer };
