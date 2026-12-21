// 06.2-04 Task 2 (B04): the slash surfaces in a REAL browser. Before the
// parentage fix the popup/hint mount used the fake-DOM-only `parent`
// property, so in Chromium `insertBefore` against the wrong host threw
// NotFoundError and the popup never appeared.
import { test, expect } from "@playwright/test";
import { openRenderer } from "./support/rendererHarness.js";

const COMMANDS = [
  { name: "build", description: "Build it" },
  { name: "run", description: "Run it" },
];

async function chat(r: Awaited<ReturnType<typeof openRenderer>>, commands: unknown[] | null) {
  await r.showChat({ availableCommands: commands });
}

async function typeSlash(r: Awaited<ReturnType<typeof openRenderer>>, text: string) {
  const input = r.page.locator("[data-role='composer-input']");
  await input.click();
  await input.fill(text);
}

function popup(r: Awaited<ReturnType<typeof openRenderer>>) {
  return r.page.locator("[data-role='slash-popup']");
}

function assertNoErrors(r: Awaited<ReturnType<typeof openRenderer>>) {
  expect(r.pageErrors(), r.pageErrors().join("\n")).toEqual([]);
}

test.describe("B04 slash parentage (five cases)", () => {
  test("advertised commands: popup lives inside [data-role='bottom'], above the resize handle", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r, COMMANDS);
      await typeSlash(r, "/b");
      await expect(popup(r)).toBeVisible();
      await expect(popup(r).locator(".slash-opt .slash-name").first()).toHaveText("/build");
      // Standard parentage only: the popup's real DOM parent is \[data-role='bottom'\].
      const parent = await popup(r).evaluate((el) => el.parentElement!.dataset.role);
      expect(parent).toBe("bottom");
      const beforeHandle = await popup(r).evaluate((el) => {
        const handle = document.querySelector("[data-role=\"composer-resize\"]")!;
        const kids = Array.from(el.parentElement!.children);
        return kids.indexOf(el) < kids.indexOf(handle);
      });
      expect(beforeHandle).toBe(true);
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("advertised-empty: hint mounts in [data-role='bottom'], '/' still sends literally", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r, []);
      await typeSlash(r, "/");
      const hint = r.page.locator("[data-role='slash-empty-hint']");
      await expect(hint).toBeVisible();
      expect(await hint.evaluate((el) => el.parentElement!.dataset.role)).toBe("bottom");
      // G-05-4/D-10: no popup, the slash text is an ordinary message.
      await r.page.locator("[data-role='composer-input']").press("Enter");
      await r.waitForMessage((m) => m.command === "chat/send" && m.text === "/");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("no-match: popup shows 'No matching commands' with valid parentage", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r, COMMANDS);
      await typeSlash(r, "/zzz");
      await expect(popup(r)).toBeVisible();
      await expect(popup(r).locator(".slash-empty")).toHaveText("No matching commands");
      expect(await popup(r).evaluate((el) => el.parentElement!.dataset.role)).toBe("bottom");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("restored slash draft: hint (no popup) on load with empty command list", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await r.showChat({ availableCommands: [], draft: "/par" });
      await expect(r.page.locator("[data-role='slash-empty-hint']")).toBeVisible();
      await expect(popup(r)).toHaveCount(0); // G-05-4: never a popup on load
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("live command-list replacement: popup rows swap in place, no page error", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r, COMMANDS);
      await typeSlash(r, "/");
      await expect(popup(r).locator(".slash-opt")).toHaveCount(2);
      // session-meta pushes a full replacement list (05-02).
      await r.receive({ t: "session-meta", chatId: "c1", usage: null, availableCommands: [{ name: "bundle", description: "Bundle" }] });
      await expect(popup(r).locator(".slash-opt .slash-name")).toHaveText(["/bundle"]);
      expect(await popup(r).evaluate((el) => el.parentElement!.dataset.role)).toBe("bottom");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });
});

test.describe("slash behavior preserved", () => {
  test("Escape closes the popup and is not forwarded as turn cancel", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r, COMMANDS);
      await typeSlash(r, "/b");
      await expect(popup(r)).toBeVisible();
      await r.page.locator("[data-role='composer-input']").press("Escape");
      await expect(popup(r)).toHaveCount(0);
      // CROSS-03 popup-wins: no schaltpult.cancelCurrentTurn emission.
      expect((await r.sent()).some((m) => m.command === "acp/cancelCurrentTurn" || m.command === "chat/cancel")).toBe(false);
      await r.waitForMessage((m) => m.command === "chat/popup-state" && m.open === false);
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });

  test("input-less completion sends '/build' immediately via click", async ({ browser }) => {
    const ctx = await browser.newContext();
    const r = await openRenderer(ctx);
    try {
      await chat(r, COMMANDS);
      await typeSlash(r, "/b");
      await popup(r).locator(".slash-opt", { hasText: "/build" }).click();
      await r.waitForMessage((m) => m.command === "chat/send" && m.text === "/build");
      assertNoErrors(r);
    } finally {
      await ctx.close();
    }
  });
});
