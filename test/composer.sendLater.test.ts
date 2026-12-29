// "Send later" at the message box, and a scheduled row in the queue area.

import assert from "node:assert/strict";
import { byClass, byRole, renderer, requireByClass, textOf } from "./support/fakeDom.js";
import type { QueuedPromptDelta, QueuedPromptView, UsageLimitView } from "../src/wire/protocol.js";

type Renderer = ReturnType<typeof renderer>;
const role = (r: Renderer, name: string) => byRole(r.root, name);
const button = (r: Renderer, className: string) => requireByClass(r.root, className);

/** The clock every renderer sees; local noon keeps every test off a day boundary. */
const FIXED_NOW = new Date(2026, 0, 15, 12, 0, 0).getTime();

function open(now = FIXED_NOW): Renderer {
  const fixed = now;
  class FixedDate extends Date {
    static override now(): number { return fixed; }
  }
  const r = renderer(false, {}, false, false, { Date: FixedDate });
  r.receiveFrame({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent", sessionOptions: { source: "none" } });
  r.receiveFrame({ t: "turn", chatId: "c", phase: "idle", ready: true });
  return r;
}
const push = (r: Renderer, items: QueuedPromptView[], count = 0, lastDelta?: QueuedPromptDelta): void =>
  r.receiveFrame({ t: "queued-prompts", chatId: "c", count, items, ...(lastDelta === undefined ? {} : { lastDelta, live: true }) });
const later = (extra: Partial<QueuedPromptView> = {}, now = FIXED_NOW): QueuedPromptView => ({ id: "q-1", preview: "later text", truncated: false, attachments: 0, state: "scheduled", sendAt: now + 3_600_000, ...extra });

describe("composer: send later", () => {
  it("sends the message with an absolute time", () => {
    const r = open();
    const input = role(r, "composer-input")!;
    role(r, "composer-later")!.click();
    role(r, "send-later-form")!.dispatch("submit");
    assert.match(textOf(role(r, "send-later-problem")!), /Write a message first/);
    input.value = "do it later";
    input.dispatch("input");
    role(r, "send-later-amount")!.value = "20";
    role(r, "send-later-form")!.dispatch("submit");
    const sent = r.sent.filter(m => m.command === "chat/send");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.text, "do it later");
    assert.equal(sent[0]!.sendAt, FIXED_NOW + 20 * 60_000);
    assert.equal(role(r, "send-later-form"), undefined, "the form closes");
  });

  it("shows a scheduled row apart from the queue, with its actions", () => {
    const r = open();
    push(r, [{ id: "q-0", preview: "queued", truncated: false, attachments: 0, missingAttachments: 1 }, later()], 1, "scheduled");
    const strip = role(r, "queue-preview")!;
    assert.match(textOf(strip), /1 attachment is missing after the restart/);
    assert.match(textOf(strip), /Scheduledlater textSends today at 13:00/);
    assert.equal(role(r, "queue-live")!.textContent, "Scheduled a message.");
    button(r, "queue-send").click();
    assert.deepEqual(r.sent.filter(m => m.command === "chat/queue-send").map(m => m.id), ["q-1"]);
  });

  it("offers Send now on a queued row only while the host does", () => {
    const r = open();
    const row = { id: "q-0", preview: "queued", truncated: false, attachments: 0 };
    const frame = (sendNowOffered: boolean): void =>
      r.receiveFrame({ t: "queued-prompts", chatId: "c", count: 1, items: [{ ...row, id: "q-9", state: "next" }, row], sendNowOffered });
    frame(false);
    assert.equal(byClass(r.root, "queue-send"), undefined);
    frame(true);
    assert.equal(button(r, "queue-send").getAttribute("aria-label"), "Send now: queued message 1 of 1");
    button(r, "queue-send").click();
    assert.deepEqual(r.sent.filter(m => m.command === "chat/queue-send").map(m => m.id), ["q-0"]);
    frame(false);
    assert.equal(byClass(r.root, "queue-send"), undefined);
  });

  it("edits the text; the time stays, and a push does not take the typed text away", () => {
    const r = open();
    push(r, [later({ held: "restart" })]);
    assert.match(textOf(role(r, "queue-preview")!), /Not sent after the restart/);
    button(r, "queue-edit").click();
    const text = role(r, "send-later-text")!;
    assert.equal(text.value, "later text");
    text.value = "better text";
    push(r, [{ id: "q-2", preview: "queued", truncated: false, attachments: 0 }, later({ held: "restart" })], 1);
    assert.equal(role(r, "send-later-text")!.value, "better text");
    role(r, "send-later-form")!.dispatch("submit");
    const [update] = r.sent.filter(m => m.command === "chat/queue-update");
    assert.equal(update!.text, "better text");
    assert.equal(update!.sendAt, undefined);
    assert.equal(role(r, "send-later-form"), undefined);
  });

  it("opens the editor on the whole text of a long message", () => {
    const r = open();
    push(r, [later({ truncated: true, preview: "beg" })]);
    button(r, "queue-edit").click();
    assert.equal(role(r, "send-later-text"), undefined);
    assert.equal(r.sent.filter(m => m.command === "chat/queue-show").length, 1);
    r.receiveFrame({ t: "queued-prompt-text", chatId: "c", id: "q-1", status: "present", text: "beginning and end" });
    assert.equal(role(r, "send-later-text")!.value, "beginning and end");
  });

  it("offers a date only for a row after tomorrow, and keeps its day when only the time changes", () => {
    const r = open();
    const now = new Date(FIXED_NOW);
    const due = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3, 10, 30);
    const pad = (n: number): string => String(n).padStart(2, "0");
    const day = `${due.getFullYear()}-${pad(due.getMonth() + 1)}-${pad(due.getDate())}`;
    push(r, [later({ sendAt: due.getTime() })]);
    button(r, "queue-edit").click();
    const kind = role(r, "send-later-kind")!;
    assert.equal(kind.value, "on");
    assert.ok(kind.children.filter(child => child.tag === "option").some(option => option.value === "on"));
    const date = role(r, "send-later-date")!;
    assert.equal(date.value, day);
    assert.equal(role(r, "send-later-time")!.value, "10:30");
    role(r, "send-later-time")!.value = "23:59";
    r.root.find(e => e.classList.contains("send-later-when"))!.dispatch("change");
    role(r, "send-later-form")!.dispatch("submit");
    const update = r.sent.find(m => m.command === "chat/queue-update")!;
    const sentAt = new Date(update.sendAt as number);
    assert.equal(`${sentAt.getFullYear()}-${pad(sentAt.getMonth() + 1)}-${pad(sentAt.getDate())}`, day);
    assert.equal(sentAt.getHours(), 23);
    assert.equal(sentAt.getMinutes(), 59);
  });

  it("offers no date choice for a new message or a row due today or tomorrow", () => {
    const r = open();
    const optionValues = (name: string): string[] =>
      role(r, name)!.children.filter(child => child.tag === "option").map(option => option.value);
    role(r, "composer-later")!.click();
    assert.deepEqual(optionValues("send-later-kind"), ["in", "today", "tomorrow"]);
    role(r, "composer-later")!.click();
    const now = new Date(FIXED_NOW);
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12, 0);
    push(r, [later({ sendAt: tomorrow.getTime() })]);
    button(r, "queue-edit").click();
    assert.deepEqual(optionValues("send-later-kind"), ["in", "today", "tomorrow"]);
  });

  const limited = (r: Renderer, limit?: UsageLimitView): void =>
    r.receiveFrame({ t: "queued-prompts", chatId: "c", count: 0, items: [], ...(limit === undefined ? {} : { limit }) });

  it("offers to go on after a usage limit, at the host's time", () => {
    const r = open();
    limited(r, { resetsAt: FIXED_NOW + 3_600_000, continueAt: FIXED_NOW + 3_700_000 });
    const strip = role(r, "queue-preview")!;
    assert.equal(strip.getAttribute("hidden"), null);
    assert.match(textOf(strip), /Usage limit reached\. It resets (today|tomorrow) at \d\d:\d\d\.Continue (today|tomorrow) at \d\d:\d\dDismiss/);
    button(r, "limit-continue").click();
    button(r, "limit-dismiss").click();
    const sent = r.sent.filter(m => String(m.command).startsWith("chat/limit-"));
    assert.deepEqual(sent.map(m => [m.command, m.sendAt]), [["chat/limit-continue", undefined], ["chat/limit-dismiss", undefined]]);
    limited(r);
    assert.notEqual(role(r, "queue-preview")!.getAttribute("hidden"), null);
  });

  it("offers to go on now once the limit has reset", () => {
    const r = open();
    limited(r, { resetsAt: FIXED_NOW - 3_600_000, continueAt: FIXED_NOW - 3_500_000 });
    assert.match(textOf(role(r, "queue-preview")!), /The usage limit has reset\.Continue nowDismiss/);
  });

  it("asks for the time when the agent named none; a push keeps the open question", () => {
    const r = open();
    limited(r, {});
    assert.match(textOf(role(r, "queue-preview")!), /did not say when it resets/);
    button(r, "limit-continue").click();
    assert.equal(r.sent.some(m => m.command === "chat/limit-continue"), false);
    role(r, "send-later-amount")!.value = "45";
    limited(r, {});
    role(r, "send-later-form")!.dispatch("submit");
    const [sent] = r.sent.filter(m => m.command === "chat/limit-continue");
    assert.equal(sent!.sendAt, FIXED_NOW + 45 * 60_000);
  });

  it("reads the day boundary from the injected clock, not the wall clock", () => {
    const nearMidnight = new Date(2026, 0, 15, 23, 59, 30).getTime();
    const nextDay = new Date(2026, 0, 16, 0, 5, 0).getTime();
    const r = open(nearMidnight);
    push(r, [later({ sendAt: nextDay }, nearMidnight)]);
    assert.match(textOf(role(r, "queue-preview")!), /Sends tomorrow at 00:05/);
    button(r, "queue-edit").click();
    assert.equal(role(r, "send-later-kind")!.value, "tomorrow");
    assert.equal(role(r, "send-later-time")!.value, "00:05");
  });
});
