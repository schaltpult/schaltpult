// What an update must leave alone: the order the host names, the focus, a click
// under way and a popup the user closed. Real Chromium against the built bundles.
import { test, expect, type Page } from "@playwright/test";
import { makeAgentRow, makeSessionRow, makeSnapshot as agentsSnapshot, openAgentsRenderer } from "./support/agentsHarness.js";
import { makeCard, makeChild, makeSnapshot, openOverviewRenderer } from "./support/overviewHarness.js";
import { openRenderer, type Renderer } from "./support/rendererHarness.js";

const option = (id: string, values: string[]) => ({ id, name: id, category: "mode", currentValue: values[0], values: values.map(value => ({ value, label: value })) });
const options = (...list: ReturnType<typeof option>[]) => ({ source: "configOptions", options: list });
const input = (r: Renderer) => r.page.locator("[data-role='composer-input']");
const focusedText = (page: Page): Promise<string | null> => page.evaluate(() => document.activeElement?.textContent ?? null);

async function chat(r: Renderer, extra: Record<string, unknown> = {}): Promise<void> {
  await r.showChat({ chatId: "c1", bannerTitle: "agent", ...extra });
}

test("overview: cards follow the host's order, and the focus stays where it is", async ({ context }) => {
  const r = await openOverviewRenderer(context);
  const order = () => r.page.locator(".card").evaluateAll(cards => cards.map(card => (card as HTMLElement).dataset.chatId));
  await r.snapshot(makeSnapshot(1, [makeCard("a"), makeCard("b"), makeCard("c")]));
  await r.page.locator(".card[data-chat-id='c'] .card-menu").focus();
  await r.snapshot(makeSnapshot(2, [makeCard("c", { pinned: true }), makeCard("a"), makeCard("b")]));
  await expect.poll(order).toEqual(["c", "a", "b"]);
  await expect(r.page.locator(".card[data-chat-id='c'] .card-menu")).toBeFocused();
  await r.page.locator(".card[data-chat-id='c'] .card-main").focus();
  await r.page.keyboard.press("ArrowDown");
  await expect(r.page.locator(".card[data-chat-id='a'] .card-main")).toBeFocused();
  expect(r.pageErrors()).toEqual([]);
});

test("overview: another chat's change leaves the close question and the subagent rows their focus", async ({ context }) => {
  const r = await openOverviewRenderer(context);
  const cards = (state: "working" | "ready") => [makeCard("a", { children: [makeChild("k1"), makeChild("k2")] }), makeCard("b", { primary: state })];
  const extra = { confirmations: [{ chatId: "a", hasDraft: false }] };
  await r.snapshot(makeSnapshot(1, cards("working"), extra));
  const keep = r.page.locator(".card-confirm-keep");
  await keep.focus();
  await r.snapshot(makeSnapshot(2, cards("ready"), extra));
  await expect(r.page.locator(".card[data-chat-id='b'] .card-state")).toHaveAttribute("data-primary", "ready");
  await expect(keep).toBeFocused();
  await r.page.keyboard.press("Escape");
  await expect.poll(async () => (await r.sent()).some(m => m.command === "overview/close-cancel")).toBe(true);
  const row = r.page.locator(".child-row .child-main, .child-row button").first();
  await row.focus();
  await r.snapshot(makeSnapshot(3, cards("working"), extra));
  await expect(r.page.locator(".card[data-chat-id='b'] .card-state")).toHaveAttribute("data-primary", "working");
  await expect(row).toBeFocused();
});

test("overview: a click elsewhere closes the menu of a card", async ({ context }) => {
  const r = await openOverviewRenderer(context);
  await r.snapshot(makeSnapshot(1, [makeCard("a")]));
  await r.page.locator(".card-menu").click();
  await expect(r.page.locator(".card-menu-popup")).toBeVisible();
  await r.page.locator(".overview-counts-text").click();
  await expect(r.page.locator(".card-menu-popup")).toHaveCount(0);
});

test("agents: sessions follow the host's order, and a click on a question opens nothing", async ({ context }) => {
  const r = await openAgentsRenderer(context);
  const confirm = { kind: "forget" as const, prompt: "Forget it?", facts: [], notes: [], confirmLabel: "Forget", cancelLabel: "Cancel" };
  const agent = makeAgentRow("demo", { expanded: true });
  const [s1, s2] = [makeSessionRow("demo", "s1"), makeSessionRow("demo", "s2", { confirm })];
  await r.snapshot(agentsSnapshot(1, [agent, s1, s2]));
  await r.snapshot(agentsSnapshot(2, [agent, s2, s1]));
  await expect.poll(() => r.page.locator(".agents-row").evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.rowId)))
    .toEqual([agent.id, s2.id, s1.id]);
  await r.page.locator(`.agents-row[data-row-id='${s2.id}']`).click({ button: "right" });
  await r.page.getByRole("menuitem", { name: "Forget Session" }).click();
  await r.page.locator(".agents-inline-prompt", { hasText: "Forget it?" }).click();
  await expect(r.page.locator(".agents-inline-prompt", { hasText: "Forget it?" })).toBeVisible();
  expect((await r.sent()).filter(m => m.command !== "agents/ready")).toEqual([]);
});

test("slash commands: a push does not open a closed list, the active row stays in sight, a click keeps the focus", async ({ context }) => {
  const r = await openRenderer(context);
  const availableCommands = Array.from({ length: 30 }, (_, at) => ({ name: `cmd${at}`, description: "", inputHint: "what" }));
  await chat(r, { availableCommands });
  const popup = r.page.locator("[data-role='slash-popup']");
  await input(r).click();
  await input(r).pressSequentially("/cmd");
  await expect(popup).toBeVisible();
  await r.page.keyboard.press("Escape");
  await r.receive({ t: "session-meta", chatId: "c1", bannerTitle: "renamed", usage: { used: 1, size: 100 } });
  await expect(r.page.locator("[data-role='banner-title-text']")).toHaveText("renamed");
  await expect(popup).toHaveCount(0);
  await input(r).pressSequentially("1");
  await expect(popup).toBeVisible();
  await r.page.keyboard.press("Backspace");
  for (let at = 0; at < 20; at++) await r.page.keyboard.press("ArrowDown");
  const inside = await popup.evaluate(list => {
    const [box, row] = [list.getBoundingClientRect(), list.querySelector(".active")!.getBoundingClientRect()];
    return row.top >= box.top - 1 && row.bottom <= box.bottom + 1;
  });
  expect(inside).toBe(true);
  await popup.locator(".active").click();
  await expect(input(r)).toBeFocused();
});

test("queue: an unchanged strip keeps its buttons, a changed one keeps the focus", async ({ context }) => {
  const r = await openRenderer(context);
  await chat(r);
  const item = (id: string) => ({ id, preview: `text ${id}`, truncated: false, attachments: 0 });
  await r.receive({ t: "queued-prompts", chatId: "c1", count: 2, items: [item("q1"), item("q2")] });
  const show = r.page.locator(".queue-item[data-queue-id='q2'] .queue-show");
  await show.focus();
  const before = await show.elementHandle();
  await r.receive({ t: "session-meta", chatId: "c1", bannerTitle: "renamed", usage: { used: 1, size: 100 } });
  await expect(r.page.locator("[data-role='banner-title-text']")).toHaveText("renamed");
  expect(await before!.evaluate(button => button.isConnected && button === document.activeElement)).toBe(true);
  await r.receive({ t: "queued-prompts", chatId: "c1", count: 1, items: [item("q2")] });
  await expect(r.page.locator(".queue-item")).toHaveCount(1);
  await expect(show).toBeFocused();
});

test("session options: a new option leaves the focus on the one just changed, with its list closed", async ({ context }) => {
  const r = await openRenderer(context);
  await chat(r, { sessionOptions: options(option("mode", ["a", "b"]), option("model", ["m1", "m2"])) });
  const grown = options(option("mode", ["a", "b"]), option("model", ["m2", "m1"]), option("effort", ["low", "high"]));
  const model = r.page.locator("[data-role='status-bar'] .session-control[data-config-id='model'] .model-picker-input");
  await model.focus();
  await r.receive({ t: "session-meta", chatId: "c1", bannerTitle: "agent", usage: null, sessionOptions: grown });
  await expect(r.page.locator("[data-role='status-bar'] .session-control")).toHaveCount(3);
  await expect(model).toBeFocused();
  await expect(model).toHaveAttribute("aria-expanded", "false");
  await r.page.locator("[data-role='options-opener']").click();
  const inPanel = r.page.locator("[data-role='options-panel'] .picker[data-config-id='model'] .model-picker-input");
  await inPanel.focus();
  await r.receive({ t: "session-meta", chatId: "c1", bannerTitle: "agent", usage: null, sessionOptions: options(option("mode", ["a", "b"]), option("model", ["m1", "m2"])) });
  await expect(r.page.locator("[data-role='options-panel'] .picker")).toHaveCount(2);
  await expect(inPanel).toBeFocused();
  await expect(inPanel).toHaveAttribute("aria-expanded", "false");
});

test("messages: the arrow keys reach the other tab", async ({ context }) => {
  const r = await openRenderer(context);
  await chat(r);
  await r.page.locator("[data-role='message-bar'] .mbar-toggle").click();
  await expect(r.page.getByRole("tab", { name: "Current" })).toBeFocused();
  await r.page.keyboard.press("ArrowRight");
  const recent = r.page.getByRole("tab", { name: "Recent" });
  await expect(recent).toBeFocused();
  await expect(recent).toHaveAttribute("aria-selected", "true");
  await r.page.keyboard.press("Home");
  await expect(r.page.getByRole("tab", { name: "Current" })).toBeFocused();
});

test("a two-step form keeps the focus: Confirm after Send, the first field after Back", async ({ context }) => {
  const r = await openRenderer(context);
  await chat(r);
  const fields = ["one", "two", "three", "four"].map(name => ({ name, label: name, control: "text", required: false }));
  await r.receive({ t: "interactions", chatId: "c1", settled: [], autoApprove: false, interactions: [{ kind: "elicitation", interactionId: "i1", mode: "form", message: "Fill", fields, required: [] }] });
  await r.page.getByRole("button", { name: "Send", exact: true }).and(r.page.locator(".elicitation-card button")).press("Enter");
  await expect(r.page.getByRole("button", { name: "Confirm" })).toBeFocused();
  await r.page.getByRole("button", { name: "Back" }).press("Enter");
  await expect(r.page.locator("[data-field-name='one']")).toBeFocused();
});

test("the inactivity warning keeps the focus over a turn update", async ({ context }) => {
  const r = await openRenderer(context);
  await chat(r);
  await r.receive({ t: "turn", chatId: "c1", phase: "running", ready: true });
  await r.receive({ t: "turn-health", chatId: "c1", health: { thresholdSeconds: 300, secondsSinceProgress: 305 }, dismissed: false });
  await r.page.locator("[data-role=stalled-card]").getByRole("button", { name: "Cancel turn" }).focus();
  await r.receive({ t: "turn", chatId: "c1", phase: "running", ready: true, sendNowOffered: true });
  await expect(r.page.locator("[data-role='composer-send-now']")).toBeVisible();
  expect(await focusedText(r.page)).toBe("Cancel turn");
});

test("a finished tool call loses its Stop button", async ({ context }) => {
  const r = await openRenderer(context);
  await chat(r);
  const item = { type: "tool", id: "t1", toolCallId: "call", title: "Run", kind: "execute", blocks: [], locations: [] };
  await r.receive({ t: "op", chatId: "c1", rev: 1, op: { kind: "append", item: { ...item, status: "in_progress", canCancel: true } } });
  await r.page.locator("[data-id='t1'] .tool-toggle").click();
  await expect(r.page.locator("[data-id='t1'] .tool-cancel-item")).toHaveCount(1);
  await r.receive({ t: "op", chatId: "c1", rev: 2, op: { kind: "patch", id: "t1", patch: { ...item, status: "completed" } } });
  await expect(r.page.locator("[data-id='t1'] .tool-cancel-item")).toHaveCount(0);
});

test("Escape that ends a composition leaves the send-later form open", async ({ context }) => {
  const r = await openRenderer(context);
  await chat(r);
  await r.receive({ t: "turn", chatId: "c1", phase: "idle", ready: true });
  await r.page.locator("[data-role='composer-later']").click();
  const form = r.page.locator("[data-role='send-later-form']");
  await form.evaluate(el => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true })));
  await expect(form).toBeVisible();
  await form.evaluate(el => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await expect(form).toHaveCount(0);
});
