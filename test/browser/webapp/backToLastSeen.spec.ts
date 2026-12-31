// Real-server + real-Chromium evidence for "Back to last seen": long unseen
// output, the marker acknowledged at the end, the link back to the first
// unseen row, and no overlap at phone width or in a dense display mode.

import { expect, type Page } from "@playwright/test";
import { SMOKE_AGENT_NAME } from "../support/agents.js";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";
import { agentServer } from "./support/agentServer";
import { composerButton, typePrompt } from "./support/composer";
import type { WireFrame } from "./support/frames";
import { joinChatTab, openChat } from "./support/openChat";
import { timeline } from "./support/readPosition";
import { ROOT_TIMELINE, rowOffsetFromTop } from "./support/timelineScroll";
import { installVisibilityShim, setVisibility } from "./support/visibility";
import { test } from "./support/serverHarness";
import { MEDIUM } from "./support/timeouts";

test.describe.configure({ timeout: MEDIUM });

const backServer = () => agentServer({
  configPrefix: "acp-back-",
  projectPrefix: "acp-back-project-",
  cleanup: false,
  agents: [{ key: "smoke", displayName: SMOKE_AGENT_NAME, args: [SMOKE_AGENT] }],
});

async function sendPrompt(page: Page, text: string): Promise<void> {
  await typePrompt(page, text);
  await expect(timeline(page)).toContainText(text, { timeout: 15_000 });
  await expect(composerButton(page)).toHaveText("Send", { timeout: 20_000 });
}

async function markerNextId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const node = document.querySelector("#app .chat-unseen-marker");
    if (node === null) return null;
    return (node.nextElementSibling as HTMLElement | null)?.dataset.id ?? null;
  });
}

async function scrollToEnd(page: Page): Promise<void> {
  await page.evaluate(() => {
    const el = document.querySelector("#app [data-role='timeline']") as HTMLElement;
    el.scrollTop = el.scrollHeight;
    el.dispatchEvent(new Event("scroll"));
  });
}

async function controlBoxes(page: Page): Promise<{
  back: { left: number; right: number; top: number; bottom: number; width: number; height: number } | null;
  jump: { left: number; right: number; top: number; bottom: number; width: number; height: number } | null;
  overlaps: { backJump: boolean; backComposer: boolean; jumpComposer: boolean; backText: boolean; jumpText: boolean };
}> {
  return page.evaluate(() => {
    const box = (selector: string) => {
      const el = document.querySelector(selector) as HTMLElement | null;
      if (el === null) return null;
      const rect = el.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
    };
    const overlap = (a: ReturnType<typeof box>, b: ReturnType<typeof box>): boolean =>
      a !== null && b !== null && a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
    const back = box(".back-to-last-seen");
    const jump = box(".jump-to-latest");
    const composer = box(".composer");
    const timeline = box("#app [data-role='timeline']");
    return {
      back,
      jump,
      overlaps: {
        backJump: overlap(back, jump),
        backComposer: overlap(back, composer),
        jumpComposer: overlap(jump, composer),
        backText: overlap(back, timeline),
        jumpText: overlap(jump, timeline),
      },
    };
  });
}

async function expectControlsSeparate(page: Page, label: string): Promise<void> {
  const boxes = await controlBoxes(page);
  expect(boxes.back, `${label}: back control mounted`).not.toBeNull();
  expect(boxes.jump, `${label}: jump control mounted`).not.toBeNull();
  expect(boxes.back!.width, `${label}: back visible`).toBeGreaterThan(0);
  expect(boxes.back!.height, `${label}: back visible`).toBeGreaterThan(0);
  expect(boxes.jump!.width, `${label}: jump visible`).toBeGreaterThan(0);
  expect(boxes.jump!.height, `${label}: jump visible`).toBeGreaterThan(0);
  expect(boxes.overlaps, `${label}: controls do not overlap each other, the composer or the text`).toEqual({
    backJump: false,
    backComposer: false,
    jumpComposer: false,
    backText: false,
    jumpText: false,
  });
}

test("returns to the first unseen row from the end and keeps both controls clear at phone width", async ({ page, context }) => {
  const ctx = await backServer();
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(page.locator("#chat-region")).toHaveAttribute("data-display", "live");
    await sendPrompt(page, "corpus: seed");

    const sentB: WireFrame[] = [];
    const b = await joinChatTab(context, { server: { url: ctx.server.url }, project: ctx.project }, {
      install: async p => { await installVisibilityShim(p); },
      sentFrames: sentB,
    });
    await b.setViewportSize({ width: 390, height: 800 });

    // Long unseen output arrives while B is hidden.
    await setVisibility(b, "hidden");
    for (const word of ["one", "two", "three", "four", "five", "six"]) {
      await sendPrompt(page, `corpus: away ${word}`);
    }
    await expect(b.locator("#app [data-role='row-user']", { hasText: "corpus: away six" })).toHaveCount(1);
    await expect(timeline(b)).toContainText("after tool");

    await setVisibility(b, "visible");
    await expect(b.locator("#app .chat-unseen-marker")).toHaveCount(1);
    const firstUnseen = await markerNextId(b);
    expect(firstUnseen, "the marker names the first unseen row").not.toBeNull();
    await scrollToEnd(b);

    const back = b.locator("#app .back-to-last-seen");
    const jump = b.locator("#app .jump-to-latest");
    await expect(back).toBeVisible();
    await expect(back).toHaveText("Back to last seen");

    // A wheel interaction acknowledges the rendered revision; the marker goes,
    // the remembered row stays.
    await timeline(b).hover();
    await b.mouse.wheel(0, 160);
    await expect(b.locator("#app .chat-unseen-marker")).toHaveCount(0);
    await expect(back).toBeVisible();

    // Detach a little so both controls are needed together.
    await b.evaluate(() => {
      const el = document.querySelector("#app [data-role='timeline']") as HTMLElement;
      el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 120);
      el.dispatchEvent(new Event("scroll"));
    });
    await expect(jump).toBeVisible();
    await expect(back).toBeVisible();
    await expectControlsSeparate(b, "phone width");

    await b.evaluate(() => { (document.querySelector("#app") as HTMLElement).dataset.density = "extra-dense"; });
    await b.evaluate(() => {
      const el = document.querySelector("#app [data-role='timeline']") as HTMLElement;
      el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 120);
      el.dispatchEvent(new Event("scroll"));
    });
    await expect(back).toBeVisible();
    await expect(jump).toBeVisible();
    await expectControlsSeparate(b, "phone width, extra dense");
    await b.evaluate(() => { (document.querySelector("#app") as HTMLElement).dataset.density = "compact"; });

    const acksBefore = sentB.filter(frame => frame.command === "roots/ack").length;
    await back.click();
    await expect(back).toBeHidden();
    await expect.poll(async () => {
      const offset = await rowOffsetFromTop(b, ROOT_TIMELINE, firstUnseen!);
      return offset === null ? null : Math.abs(offset);
    }, { message: "the first unseen row is at the top" }).toBeLessThanOrEqual(1);
    await b.waitForTimeout(150);
    expect(sentB.filter(frame => frame.command === "roots/ack").length, "using the link sends no read acknowledgment").toBe(acksBefore);

    await expect(jump).toBeVisible();
    await jump.click();
    await expect.poll(async () => b.evaluate(() => {
      const el = document.querySelector("#app [data-role='timeline']") as HTMLElement;
      return el.scrollHeight - el.scrollTop - el.clientHeight;
    }), { message: "Jump to latest returns to the end" }).toBeLessThanOrEqual(1);
  } finally {
    await ctx.dispose();
  }
});
