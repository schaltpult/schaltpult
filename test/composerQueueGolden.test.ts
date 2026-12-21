// Q-14: the two composer queue renderers (shared / shipped style) record the DOM they
// build for a set of queue states, plus the intents their controls emit, in a golden
// file recorded on the code before the renderers were merged. Re-record with
// UPDATE_COMPOSER_QUEUE_GOLDEN=1.

import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Element, loadWebviewModule, minimalContext, serializeTree } from "./support/fakeDom.js";
import type { InteractionCapabilities } from "../src/webview/interactionForms.js";

const GOLDEN = path.resolve(process.cwd(), "test", "fixtures", "composerQueueGolden.json");
const SHOW_CHAT = { t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent" } as const;

interface Item { id: string; preview: string; truncated: boolean; attachments: number; state?: "delivering" | "sent" | "next"; cancelable?: true }
const A: Item = { id: "q1", preview: "first", truncated: false, attachments: 0 };
const B: Item = { id: "q2", preview: "second", truncated: false, attachments: 2 };
const C: Item = { id: "q3", preview: "third", truncated: false, attachments: 1 };
const DELIVERING: Item = { id: "d1", preview: "going out", truncated: false, attachments: 0, state: "delivering" };
const SENT: Item = { id: "s1", preview: "sent one", truncated: false, attachments: 1, state: "sent" };
const SENT_CANCELABLE: Item = { id: "s2", preview: "cancel me", truncated: false, attachments: 0, state: "sent", cancelable: true };
const DELIVERING_CANCELABLE: Item = { id: "d2", preview: "cancel too", truncated: false, attachments: 0, state: "delivering", cancelable: true };
const NEXT: Item = { id: "n1", preview: "next one", truncated: false, attachments: 1, state: "next" };
const NEXT2: Item = { id: "n2", preview: "next two", truncated: false, attachments: 0, state: "next" };
const LONG: Item = { id: "long", preview: "long preview", truncated: true, attachments: 0 };
const LONG2: Item = { id: "long2", preview: "second preview", truncated: true, attachments: 0 };

interface Step { name: string; items?: Item[]; lastDelta?: string; live?: boolean; paused?: boolean; message?: Record<string, unknown>; noClicks?: boolean }
const STEPS: Step[] = [
  { name: "empty", items: [] },
  { name: "one", items: [A], lastDelta: "enqueued", live: true },
  { name: "many", items: [A, B, C], lastDelta: "enqueued", live: true },
  { name: "removed one (delta)", items: [A, C], lastDelta: "removed", live: true },
  { name: "delivered head (delta)", items: [C], lastDelta: "delivered", live: true },
  { name: "delta-less shrink", items: [], live: true },
  { name: "many again, snapshot", items: [A, B, C] },
  { name: "delivered head, no delta field", items: [B, C] },
  { name: "delivered head, delta delivered", items: [C], lastDelta: "delivered", live: true },
  { name: "cleared", items: [], lastDelta: "cleared", live: true },
  { name: "delivering only", items: [DELIVERING], lastDelta: "delivered", live: true },
  { name: "sent only", items: [SENT] },
  { name: "delivering plus waiting", items: [DELIVERING, A, B], lastDelta: "enqueued", live: true },
  { name: "waiting plus sent", items: [A, SENT, B] },
  { name: "cancelable rows mixed", items: [SENT_CANCELABLE, A, DELIVERING_CANCELABLE, B, SENT] },
  { name: "failed", items: [A], lastDelta: "failed", live: true },
  { name: "uncertain", items: [A], lastDelta: "uncertain", live: true },
  // send-now rows (state "next") with and without waiting rows
  { name: "send-now alone", items: [NEXT], lastDelta: "enqueued", live: true },
  { name: "send-now with waiting", items: [A, NEXT, B], lastDelta: "enqueued", live: true },
  { name: "send-now next removed", items: [A, NEXT2], lastDelta: "next-removed", live: true },
  // paused transitions (resume/discard header actions)
  { name: "paused with waiting", items: [A, B, NEXT], paused: true, lastDelta: "paused", live: true },
  { name: "paused resumed", items: [A, NEXT], lastDelta: "resumed", live: true },
  { name: "paused next only", items: [NEXT], paused: true, lastDelta: "paused", live: true },
  { name: "discarded with next", items: [], lastDelta: "discarded", live: true },
  { name: "paused empty", items: [], paused: true },
  // held/handoff rows with cancelable and next neighbours
  { name: "held cancelable plus next", items: [DELIVERING_CANCELABLE, A, SENT_CANCELABLE, NEXT, B] },
  // full-text edit flow on truncated rows
  { name: "truncated pending", items: [LONG, A] },
  { name: "truncated stale answer", message: { t: "queued-prompt-text", chatId: "c", id: "other", status: "present", text: "wrong" } },
  { name: "truncated present answer", message: { t: "queued-prompt-text", chatId: "c", id: "long", status: "present", text: "full long text" }, noClicks: true },
  { name: "truncated pruned after removal", items: [A, B] },
  { name: "truncated request again", items: [LONG2] },
  { name: "truncated absent answer", message: { t: "queued-prompt-text", chatId: "c", id: "long2", status: "absent" } },
  { name: "truncated expand and switch", items: [LONG, LONG2] },
  { name: "truncated answer then other row", message: { t: "queued-prompt-text", chatId: "c", id: "long2", status: "present", text: "second full" } },
  // clear all on a non-empty waiting queue
  { name: "many before clear", items: [A, B, C], lastDelta: "enqueued", live: true },
  { name: "cleared from many", items: [], lastDelta: "cleared", live: true },
  { name: "empty at the end", items: [] },
];

function mount(sharedQueue: boolean, connection: string | undefined): {
  root: Element; sent: Record<string, unknown>[]; push(step: Step): void; update(message: unknown): void;
} {
  const env = minimalContext();
  if (connection !== undefined) env.root.dataset.connection = connection;
  const module = loadWebviewModule(env.context, path.join(__dirname, "..", "src", "webview", "chatMount.js"));
  const mountChat = module.mountChatView as (input: {
    root: HTMLElement;
    bridge: { post(message: Record<string, unknown>): void; subscribe(listener: (message: unknown) => void): () => void; ready(): void };
    capabilities?: InteractionCapabilities;
  }) => { update(message: unknown): void };
  const sent: Record<string, unknown>[] = [];
  const view = mountChat({
    root: env.root as unknown as HTMLElement,
    bridge: {
      post: (message) => sent.push(JSON.parse(JSON.stringify(message)) as Record<string, unknown>),
      subscribe: () => () => undefined,
      ready: () => undefined,
    },
    capabilities: { sharedQueue } as unknown as InteractionCapabilities,
  });
  view.update(SHOW_CHAT);
  return {
    root: env.root,
    sent,
    update: (message) => view.update(message),
    push: (step) => view.update({
      t: "queued-prompts", chatId: "c", count: step.items!.filter((item) => item.state === undefined).length, items: step.items!,
      ...(step.lastDelta !== undefined ? { lastDelta: step.lastDelta } : {}),
      ...(step.paused === true ? { paused: true as const } : {}),
      ...(step.live === true ? { live: true } : {}),
    }),
  };
}

const queueNodes = (root: Element): Element[] => [
  root.find((el) => el.dataset.role === "queue-preview")!,
  root.find((el) => el.dataset.role === "queue-live")!,
  root.find((el) => el.classList.contains("composer-pending-chip"))!,
];

function collectButtons(el: Element): Element[] {
  return el.children.flatMap((child) => [...(child.tag === "button" ? [child] : []), ...collectButtons(child)]);
}

function record(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [style, shared] of [["shipped", false], ["shared", true]] as const) {
    for (const connection of shared ? [undefined, "disconnected"] : [undefined]) {
      const key = `${style}${connection === undefined ? "" : `/${connection}`}`;
      const m = mount(shared, connection);
      const frames: unknown[] = [];
      for (const step of STEPS) {
        if (step.message !== undefined) m.update(step.message);
        else m.push(step);
        frames.push({ step: step.name, nodes: queueNodes(m.root).map(serializeTree) });
        if (step.noClicks === true) continue;
        // Activate every queue control after each frame; record what the host would receive.
        const before = m.sent.length;
        const buttons = collectButtons(queueNodes(m.root)[0]!);
        for (const button of buttons) button.click();
        frames.push({ step: `${step.name} / clicks`, sent: m.sent.slice(before), after: queueNodes(m.root).map(serializeTree) });
      }
      out[key] = frames;
    }
  }
  return out;
}

describe("composer queue renderers golden (Q-14)", () => {
  it("shared and shipped queue DOM and emitted intents match the recorded golden", () => {
    const actual = JSON.parse(JSON.stringify(record())) as unknown;
    if (process.env.UPDATE_COMPOSER_QUEUE_GOLDEN === "1" || !existsSync(GOLDEN)) {
      writeFileSync(GOLDEN, `${JSON.stringify(actual, null, 1)}\n`);
    }
    assert.deepEqual(actual, JSON.parse(readFileSync(GOLDEN, "utf8")));
  });
});
