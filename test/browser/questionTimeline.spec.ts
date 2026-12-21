import { test, expect } from "@playwright/test";
import { openRenderer } from "./support/rendererHarness.js";

test("cancelled questions scroll away with their chronological chat position", async ({ context }) => {
  const r = await openRenderer(context);
  await r.page.setViewportSize({ width: 400, height: 600 });
  await r.showChat();
  await r.receive({ t: "snapshot", chatId: "c1", rev: 1, items: [{ type: "agent", id: "before", html: "Earlier" }] });
  const card = { kind: "elicitation", interactionId: "q", mode: "form", message: "Release runner?", fields: [], afterItemId: "before" };
  await r.receive({ t: "interactions", chatId: "c1", interactions: [card], settled: [] });
  const question = r.page.locator('[data-role="timeline"] [data-interaction-id="q"]');
  await expect(question).toBeVisible();
  for (let i = 0; i < 30; i++) {
    await r.receive({ t: "op", chatId: "c1", rev: i + 2, op: { kind: "append", item: { type: "agent", id: `later-${i}`, html: `<p>Later conversation ${i}</p>` } } });
  }
  const settled = { t: "interactions", chatId: "c1", interactions: [], settled: [], settledElicitations: [{ ...card, outcome: "cancelled" }] };
  await r.receive(settled);
  await r.receive(settled);
  await expect(question).toContainText("Cancelled");
  await r.page.locator("[data-role='timeline']").evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect.poll(() => question.evaluate(el => {
    const timeline = document.querySelector("[data-role=\"timeline\"]")!;
    return el.getBoundingClientRect().bottom <= timeline.getBoundingClientRect().top;
  })).toBe(true);
  await r.page.locator("[data-role='timeline']").evaluate(el => { el.scrollTop = 0; });
  await expect.poll(() => question.evaluate(el => {
    const q = el.getBoundingClientRect();
    const t = document.querySelector("[data-role=\"timeline\"]")!.getBoundingClientRect();
    return q.top >= t.top && q.bottom <= t.bottom;
  })).toBe(true);

  const items = [
    { type: "agent", id: "before", html: "Earlier" },
    ...Array.from({ length: 30 }, (_, i) => ({ type: "agent", id: `later-${i}`, html: `<p>Later conversation ${i}</p>` })),
  ];
  for (const freshView of [false, true]) {
    if (freshView) {
      await r.showChat({ chatId: "other" });
      await r.showChat();
    }
    await r.receive({ t: "snapshot", chatId: "c1", rev: 40, items });
    await r.receive(settled);
    await r.receive(settled);
    await expect(question).toHaveCount(1);
    expect(await r.page.locator("[data-role='timeline'] > *").evaluateAll(rows => rows.map(row =>
      (row as HTMLElement).dataset.id ?? row.querySelector<HTMLElement>("[data-interaction-id]")?.dataset.interactionId,
    ))).toEqual(["before", "q", ...items.slice(1).map(item => item.id)]);
    await r.page.locator("[data-role='timeline']").evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect.poll(() => question.evaluate(el =>
      el.getBoundingClientRect().bottom <= document.querySelector("[data-role=\"timeline\"]")!.getBoundingClientRect().top,
    )).toBe(true);
    await r.page.locator("[data-role='timeline']").evaluate(el => { el.scrollTop = 0; });
    await expect(question).toBeInViewport();
  }
  expect(r.pageErrors()).toEqual([]);
});
