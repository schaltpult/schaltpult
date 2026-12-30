// Focused tests for the pure parts of the browser page helpers (marker-block
// parsing, PNG fixture bytes and horizontal geometry) and the temp-root and
// management fixtures.
import { existsSync } from "node:fs";
import { expect } from "@playwright/test";
import { cleanupRegisteredTempDirs, tempDir, test } from "./support/serverHarness";
import { openManagement } from "./support/configurationPage";
import { PNG_1X1_HEX, promptBlocks, sendBlocks } from "./support/uploadKit";
import { centerDelta } from "./support/geometry";
import { CANCEL_CURRENT_WORK, READY, RUNNING, designationFor } from "../support/copy.js";
import { QUIESCENCE_MS, expectNoAck, flushPageTasks, nextFrames, settleWindow, waitForSentCommand } from "../support/waits.js";
import { EXTENDED, EXTREME, LONG, MEDIUM, SHORT, SLOW, STANDARD, VERY_SLOW } from "./support/timeouts";

test("promptBlocks parses each prompt-blocks marker and sendBlocks returns the newest since an index", () => {
  const lines = [
    "prompt-start:one",
    'prompt-blocks [{"type":"text"}]',
    "prompt-done",
    "prompt-blocks [{\"type\":\"text\"},{\"type\":\"resource\"}]",
    "other",
  ];
  expect(promptBlocks(lines)).toEqual([[{ type: "text" }], [{ type: "text" }, { type: "resource" }]]);
  expect(sendBlocks(lines, 2)).toEqual([{ type: "text" }, { type: "resource" }]);
  expect(sendBlocks(lines, 4)).toBeUndefined();
  expect(sendBlocks(["no markers"], 0)).toBeUndefined();
});

test("the shared PNG fixture carries the PNG signature", () => {
  expect(PNG_1X1_HEX.startsWith("89504e47")).toBe(true);
  expect(PNG_1X1_HEX.length % 2).toBe(0);
  expect(PNG_1X1_HEX.endsWith("49454e44ae426082")).toBe(true);
});

test("centerDelta reports the horizontal distance between two box centers", () => {
  expect(centerDelta({ x: 0, width: 10 }, { x: 20, width: 10 })).toBe(20);
  expect(centerDelta({ x: 10, width: 40 }, { x: 10, width: 20 })).toBe(-10);
  expect(centerDelta({ x: 5, width: 10 }, { x: 5, width: 10 })).toBe(0);
});

test("designationFor builds the shared subagent designation and the shared copy constants stay stable", () => {
  expect(designationFor("Researcher")).toBe("Subagent · Researcher");
  expect(designationFor("Reader")).toBe("Subagent · Reader");
  expect([READY, RUNNING, CANCEL_CURRENT_WORK]).toEqual(["Ready", "Running", "Stop this subagent's work"]);
});

test("tempDir creates a tracked root and cleanupRegisteredTempDirs removes it", async () => {
  const dir = await tempDir("acp-support-tempdir-");
  expect(existsSync(dir)).toBe(true);
  await cleanupRegisteredTempDirs();
  expect(existsSync(dir)).toBe(false);
});

test("openManagement boots the management surface and dispose removes its temp roots", async ({ page }) => {
  const fixture = await openManagement(page);
  const dir = fixture.dir;
  const configDir = fixture.configDir;
  expect(existsSync(dir)).toBe(true);
  expect(existsSync(configDir)).toBe(true);
  try {
    await expect(page.locator("#configuration-panel")).toBeVisible();
    await expect(page.locator("#app")).toHaveAttribute("data-state", "authorized");
  } finally {
    await fixture.dispose();
  }
  expect(existsSync(dir)).toBe(false);
  expect(existsSync(configDir)).toBe(false);
});

test("named timeout budgets keep each Playwright value exact and ordered", () => {
  expect([SHORT, STANDARD, MEDIUM, EXTENDED, LONG, SLOW, VERY_SLOW, EXTREME])
    .toEqual([60_000, 90_000, 120_000, 150_000, 180_000, 240_000, 300_000, 420_000]);
});

test("nextFrames and flushPageTasks drain queued page work", async ({ page }) => {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: number; __task: boolean };
    w.__frames = 0;
    w.__task = false;
    requestAnimationFrame(() => requestAnimationFrame(() => { w.__frames += 1; }));
    setTimeout(() => { w.__task = true; }, 0);
  });
  await nextFrames(page, 2);
  await flushPageTasks(page);
  expect(await page.evaluate(() => (window as unknown as { __frames: number }).__frames)).toBe(1);
  expect(await page.evaluate(() => (window as unknown as { __task: boolean }).__task)).toBe(true);
});

test("settleWindow waits the requested window and expectNoAck fails once an ack appears", async ({ page }) => {
  const started = Date.now();
  await settleWindow(page, 30);
  expect(Date.now() - started).toBeGreaterThanOrEqual(25);
  await expect(expectNoAck(page, () => [], "no ack", 20)).resolves.toBeUndefined();
  await expect(expectNoAck(page, () => [{ command: "roots/ack" }], "unexpected ack", 20))
    .rejects.toThrow(/unexpected ack|roots\/ack|\[\{/);
  expect(QUIESCENCE_MS).toBe(300);
});

test("waitForSentCommand polls a collected frame list and names a timeout", async () => {
  const frames: { command?: string; rev?: number }[] = [];
  setTimeout(() => { frames.push({ command: "roots/ack", rev: 3 }); }, 20);
  await expect(waitForSentCommand(frames, "roots/ack", "ack", 1_000)).resolves.toEqual({ command: "roots/ack", rev: 3 });
  await expect(waitForSentCommand(frames, "chat/send", "send frame", 30)).rejects.toThrow(/send frame/);
});
