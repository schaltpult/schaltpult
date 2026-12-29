// A resume `receipts` push settles this tab's pending composer send by the same
// rules as a live `receipt` frame (accepted/sent clear only unchanged drafts;
// failed keeps the draft; uncertain settles the pending state).

import assert from "node:assert/strict";
import { createNavigation } from "../src/client/navigation.js";
import type { ReceiptsFeatureCtx } from "../src/client/receipts.js";
import { Element, loadSourceModule, minimalContext } from "./support/fakeDom.js";
import { receiptsFeatureCtx } from "./support/receiptsFeatureFixture.js";

type ReceiptsFeature = {
  mount(): void;
  handleMessage(message: Record<string, unknown>): void;
  noteInstall(): void;
  noteSend(chatId: string | undefined, actionId: string, text: string | undefined): void;
  onSocketClosed(): void;
  resetForConnection(): void;
};

type Raised = { code: string; key?: string; params?: unknown };

function setup(options: {
  snapshot?: unknown;
  requestRootActivation?: (chatId: string) => boolean;
} = {}) {
  const navigation = createNavigation();
  const env = minimalContext();
  const input = new Element("textarea");
  const regions = {
    deliveryNotice: new Element("div"),
    deliveryText: new Element("span"),
    rejectedWork: new Element("div"),
    rejectedWorkList: new Element("ul"),
    rejectedWorkOverflow: new Element("p"),
  };
  const local: Record<string, unknown>[] = [];
  const posts: Record<string, unknown>[] = [];
  const raises: Raised[] = [];
  const clears: string[] = [];
  const stored = new Map<string, string>();
  const session = {
    selection: { kind: "present" as const, projectId: "p" },
    currentChatId: "c" as string | undefined,
  };
  const module = loadSourceModule<{ createReceiptsFeature(ctx: Record<string, unknown>): ReceiptsFeature }>(
    env,
    "src/client/receipts.js",
  );
  const views = loadSourceModule<{ createReceiptViews(opts: Record<string, unknown>): unknown }>(
    env,
    "src/webapp/receiptViews.js",
  );
  const feature = module.createReceiptsFeature(receiptsFeatureCtx({
    createViews: (onRestore) => views.createReceiptViews({
      deliveryNotice: regions.deliveryNotice,
      deliveryText: regions.deliveryText,
      rejectedWork: regions.rejectedWork,
      rejectedList: regions.rejectedWorkList,
      rejectedOverflow: regions.rejectedWorkOverflow,
      onRestore,
    }) as unknown as ReturnType<ReceiptsFeatureCtx["createViews"]>,
    composer: { text: () => input.value, focusEnd: () => undefined },
    session: session as unknown as ReceiptsFeatureCtx["session"],
    navigation,
    lastOverviewSnapshot: () => options.snapshot as unknown as ReturnType<ReceiptsFeatureCtx["lastOverviewSnapshot"]>,
    postToHost: (message: Record<string, unknown>) => { posts.push(message); },
    deliverLocal: (message: Record<string, unknown>) => { local.push(message); },
    requestRootActivation: options.requestRootActivation ?? ((chatId: string) => { navigation.request(chatId); return true; }),
    sessionStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value); },
      removeItem: (key: string) => { stored.delete(key); },
    },
    localStatus: {
      raise: (code: string, _scope: unknown, params: unknown, opts?: { key?: string }) => {
        raises.push({ code, ...(opts?.key !== undefined ? { key: opts.key } : {}), ...(params !== undefined ? { params } : {}) });
        return undefined;
      },
      clear: (key: string) => { clears.push(key); return true; },
    },
  }));
  feature.mount();
  feature.noteInstall();
  return { feature, input, local, posts, raises, clears, regions, session, navigation };
}


/** A send whose receipt was lost with the connection: the tab holds `text`. */
function lostSend(text = "do it", actionId = "a1", chatId = "c") {
  const f = setup();
  f.input.value = text;
  f.feature.noteSend(chatId, actionId, text);
  f.feature.onSocketClosed();
  f.local.length = 0;
  f.raises.length = 0;
  f.clears.length = 0;
  return f;
}

const states = (f: ReturnType<typeof setup>) =>
  f.local.filter((frame) => frame.t === "submission-state").map((frame) => frame.state);

describe("receipts feature: resume push settles the pending composer send", () => {
  it("accepted clears the composer only when the text is unchanged", () => {
    const unchanged = lostSend();
    unchanged.feature.resetForConnection();
    unchanged.feature.noteInstall();
    unchanged.feature.handleMessage({
      t: "receipts",
      receipts: [{ chatId: "c", actionId: "a1", outcome: "accepted" }],
      rejected: [],
    });
    assert.deepEqual(states(unchanged), ["accepted"]);
    assert.ok(unchanged.raises.some((entry) => entry.code === "delivery.accepted"));

    const changed = lostSend();
    changed.input.value = "a newer draft";
    changed.feature.resetForConnection();
    changed.feature.noteInstall();
    changed.feature.handleMessage({
      t: "receipts",
      receipts: [{ chatId: "c", actionId: "a1", outcome: "accepted" }],
      rejected: [],
    });
    assert.deepEqual(states(changed), ["refused"], "a changed draft is not cleared");
    assert.equal(changed.input.value, "a newer draft");
    assert.equal(changed.raises.some((entry) => entry.code === "delivery.accepted"), false);
  });

  it("sent clears only an unchanged composer and acknowledges the record", () => {
    const unchanged = lostSend();
    unchanged.feature.resetForConnection();
    unchanged.feature.noteInstall();
    unchanged.feature.handleMessage({
      t: "receipts",
      receipts: [{ chatId: "c", actionId: "a1", outcome: "sent" }],
      rejected: [],
    });
    assert.deepEqual(states(unchanged), ["accepted"]);
    assert.ok(unchanged.posts.some((message) => message.command === "receipt/ack" && message.actionId === "a1"));

    const changed = lostSend();
    changed.input.value = "kept draft";
    changed.feature.resetForConnection();
    changed.feature.noteInstall();
    changed.feature.handleMessage({
      t: "receipts",
      receipts: [{ chatId: "c", actionId: "a1", outcome: "sent" }],
      rejected: [],
    });
    assert.deepEqual(states(changed), ["refused"]);
    assert.equal(changed.input.value, "kept draft");
  });

  it("failed is refused, keeps the draft and lists the rejected row once", () => {
    const f = lostSend();
    f.feature.resetForConnection();
    f.feature.noteInstall();
    f.feature.handleMessage({
      t: "receipts",
      receipts: [{ chatId: "c", actionId: "a1", outcome: "failed", reason: "the agent refused it" }],
      rejected: [{ chatId: "c", actionId: "a1", sequence: 1, count: 1 }],
    });
    assert.deepEqual(states(f), ["refused"]);
    assert.equal(f.input.value, "do it", "the draft stays in the composer");
    assert.ok(f.raises.some((entry) => entry.code === "delivery.not-accepted"));
    assert.equal(f.regions.rejectedWorkList.children.length, 1, "the rejected row is listed once");
    assert.equal(f.regions.rejectedWork.dataset.count, "1");
  });

  it("uncertain settles the pending composer state (unchanged accepted, changed refused)", () => {
    const unchanged = lostSend();
    unchanged.feature.resetForConnection();
    unchanged.feature.noteInstall();
    unchanged.feature.handleMessage({
      t: "receipts",
      receipts: [{ chatId: "c", actionId: "a1", outcome: "uncertain" }],
      rejected: [],
    });
    assert.deepEqual(states(unchanged), ["accepted"]);
    assert.equal(unchanged.regions.deliveryNotice.hidden, false, "the uncertain notice is projected");

    const changed = lostSend();
    changed.input.value = "typed over";
    changed.feature.resetForConnection();
    changed.feature.noteInstall();
    changed.feature.handleMessage({
      t: "receipts",
      receipts: [{ chatId: "c", actionId: "a1", outcome: "uncertain" }],
      rejected: [],
    });
    assert.deepEqual(states(changed), ["refused"]);
    assert.equal(changed.input.value, "typed over");
  });

  it("a receipt for another action or chat changes nothing", () => {
    const f = lostSend();
    f.feature.resetForConnection();
    f.feature.noteInstall();
    f.feature.handleMessage({
      t: "receipts",
      receipts: [
        { chatId: "other-chat", actionId: "a1", outcome: "accepted" },
        { chatId: "other-chat", actionId: "a1", outcome: "sent" },
        { chatId: "c", actionId: "other-action", outcome: "failed" },
        { chatId: "other-chat", actionId: "a1", outcome: "failed" },
      ],
      rejected: [],
    });
    assert.deepEqual(states(f), []);
    assert.equal(f.input.value, "do it");
    // The pending send is still live for its own receipt.
    f.feature.handleMessage({
      t: "receipts",
      receipts: [{ chatId: "c", actionId: "a1", outcome: "accepted" }],
      rejected: [],
    });
    assert.deepEqual(states(f), ["accepted"]);
  });

  it("an offline restore activation releases the row instead of leaving it busy", () => {
    let asked = 0;
    const f = setup({
      snapshot: { cards: [{ chatId: "other", title: "Other" }] },
      requestRootActivation: () => { asked += 1; return false; },
    });
    f.feature.handleMessage({
      t: "receipts",
      receipts: [],
      rejected: [{ chatId: "other", actionId: "a1", sequence: 1, count: 1 }],
    });
    const restore = f.regions.rejectedWorkList.find((el: { classList: { contains(c: string): boolean } }) => el.classList.contains("rejected-work-restore"));
    assert.ok(restore, "the rejected row renders its Restore control");
    restore!.click();
    assert.equal(asked, 1);
    const item = f.regions.rejectedWorkList.children[0]!;
    assert.equal(item.getAttribute("aria-busy"), null, "the row is not left busy");
    assert.equal(item.getAttribute("aria-disabled"), null);
  });

  it("cancels the pending restore and its busy row when another root activation supersedes it", () => {
    const f = setup({
      snapshot: { cards: [{ chatId: "other", title: "Other" }] },
    });
    f.feature.handleMessage({
      t: "receipts",
      receipts: [],
      rejected: [{ chatId: "other", actionId: "a1", sequence: 1, count: 1 }],
    });
    const restore = f.regions.rejectedWorkList.find((el: { classList: { contains(c: string): boolean } }) => el.classList.contains("rejected-work-restore"));
    assert.ok(restore, "the rejected row renders its Restore control");
    restore!.click();
    const item = f.regions.rejectedWorkList.children[0]!;
    assert.equal(item.getAttribute("aria-busy"), "true", "the requested activation marks the row");
    assert.equal(f.navigation.requestedChatId(), "other");
    f.navigation.request("another");
    assert.equal(item.getAttribute("aria-busy"), null, "a superseding activation releases the row");
    assert.equal(item.getAttribute("aria-disabled"), null);
  });

  it("uncertain clears the stale unconfirmed-acceptance sentence", () => {
    const f = lostSend();
    f.feature.resetForConnection();
    f.feature.noteInstall();
    f.feature.handleMessage({
      t: "receipts",
      receipts: [{ chatId: "c", actionId: "a1", outcome: "uncertain" }],
      rejected: [],
    });
    assert.deepEqual(states(f), ["accepted"]);
    assert.ok(f.clears.includes("delivery:local:unconfirmed:c"), "the lost-round-trip sentence is cleared");
    assert.ok(f.clears.includes("delivery:local:c"), "the local delivery sentence is cleared");
  });

  it("a live failed-work uncertain receipt also clears the stale unconfirmed sentence", () => {
    const f = lostSend();
    f.feature.handleMessage({ t: "receipt", chatId: "c", actionId: "a1", outcome: "uncertain", failedWork: true });
    assert.deepEqual(states(f), ["accepted"]);
    assert.ok(f.clears.includes("delivery:local:unconfirmed:c"));
  });

  it("live accepted also clears only an unchanged draft and stays silent when not unconfirmed", () => {
    const live = setup();
    live.input.value = "hello";
    live.feature.noteSend("c", "a1", "hello");
    live.feature.handleMessage({ t: "receipt", chatId: "c", actionId: "a1", outcome: "accepted" });
    assert.deepEqual(states(live), ["accepted"]);
    assert.equal(live.raises.some((entry) => entry.code === "delivery.accepted"), false,
      "a normal live acceptance raises no resumed-acceptance sentence");

    const changed = setup();
    changed.input.value = "edited";
    changed.feature.noteSend("c", "a1", "hello");
    changed.feature.handleMessage({ t: "receipt", chatId: "c", actionId: "a1", outcome: "accepted" });
    assert.deepEqual(states(changed), ["refused"]);
    assert.equal(changed.input.value, "edited");
  });
});
