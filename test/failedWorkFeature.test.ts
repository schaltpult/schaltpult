// Finding 24: two live-route Recover clicks are both pending until the chat is
// presented; both recoveries run then, and without a presentation one timeout
// or a socket close releases every row.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom.js";

type Post = Record<string, unknown>;

type FailedWorkFeature = {
  mount(): void;
  handleMessage(message: Record<string, unknown>): void;
  onChatPresented(chatId: string | undefined): void;
  onSocketClosed(): void;
};

type Harness = {
  feature: FailedWorkFeature;
  list: Element;
  status: Element;
  posts: Post[];
  activations: string[];
  session: { currentChatId: string | undefined };
  timers: Map<number, () => void>;
};

function setup(): Harness {
  const env = minimalContext();
  const doc = env.context.document as { createElement(tag: string): Element };
  const section = doc.createElement("section");
  section.id = "failed-work";
  section.hidden = true;
  const list = doc.createElement("ul");
  list.id = "failed-work-list";
  const overflow = doc.createElement("p");
  overflow.hidden = true;
  const status = doc.createElement("p");
  section.append(list, overflow);
  env.root.append(section, status);

  const posts: Post[] = [];
  const activations: string[] = [];
  const stack = new Set<string>();
  const session: { currentChatId: string | undefined } = { currentChatId: "X" };
  const snapshot = { cards: [{ chatId: "X" }, { chatId: "Y" }] };
  let nextTimer = 1;
  const timers = new Map<number, () => void>();
  const context = {
    ...env.context,
    setTimeout: (run: () => void) => {
      const id = nextTimer++;
      timers.set(id, run);
      return id;
    },
    clearTimeout: (id: number) => { timers.delete(id); },
  };
  const module = loadWebviewModule(
    context,
    join(__dirname, "..", "src", "webapp", "features", "failedWorkFeature.js"),
  ) as { createFailedWorkFeature(ctx: Record<string, unknown>): FailedWorkFeature };
  const feature = module.createFailedWorkFeature({
    shell: {
      regions: {
        failedWork: section,
        failedWorkList: list,
        failedWorkOverflow: overflow,
        failedWorkStatus: status,
      },
    },
    escapeStack: {
      open: (surface: string) => { stack.add(surface); },
      close: (surface: string) => { stack.delete(surface); },
      isOpen: (surface: string) => stack.has(surface),
      topmost: () => undefined,
    },
    recoveredText: () => null,
    session,
    stoppedChatId: () => undefined,
    lastOverviewSnapshot: () => snapshot,
    presentedComposer: () => null,
    requestRootActivation: (chatId: string) => { activations.push(chatId); return true; },
    postToHost: (message: Post) => { posts.push(message); },
    deliverLocal: () => undefined,
    connectionIsLive: () => true,
    renderRecovered: () => undefined,
  });
  feature.mount();
  return { feature, list, status, posts, activations, session, timers };
}

const row = (itemId: string, sequence: number) => ({
  itemId,
  sequence,
  text: `message ${sequence}`,
  attachments: [],
  outcome: "failed" as const,
});

function renderTwoRows(h: Harness): Element[] {
  h.feature.handleMessage({
    t: "failed-work",
    chatId: "X",
    rows: [row("i1", 1), row("i2", 2)],
  });
  return h.list.querySelectorAll(".failed-work-recover");
}

function clickBothLiveRoute(h: Harness): Element[] {
  const recoveries = renderTwoRows(h);
  assert.equal(recoveries.length, 2);
  h.session.currentChatId = "Y";
  for (const recover of recoveries) recover.click();
  assert.deepEqual(h.activations, ["X", "X"]);
  assert.deepEqual(h.posts, [], "nothing is sent before the chat is presented");
  return recoveries;
}

describe("failed-work feature: two live-route recoveries (finding 24)", () => {
  it("runs both recoveries once the chat is presented", () => {
    const h = setup();
    clickBothLiveRoute(h);
    h.feature.onChatPresented("X");
    const recoveries = h.posts.filter(post => post.command === "failed/recover");
    assert.equal(recoveries.length, 2, "both rows' recoveries are sent");
    assert.deepEqual(recoveries.map(post => post.itemId).sort(), ["i1", "i2"]);
    assert.equal(new Set(recoveries.map(post => post.recoveryId)).size, 2, "each row keeps its own recovery id");
    for (const post of recoveries) {
      h.feature.handleMessage({
        t: "failed-work-outcome",
        chatId: "X",
        recoveryId: post.recoveryId,
        itemId: post.itemId,
        kind: "failed",
        reason: "destination busy",
      });
    }
    const rows = h.list.querySelectorAll(".failed-work-row");
    assert.deepEqual(rows.map(item => item.getAttribute("aria-busy")), [null, null], "neither row stays busy");
    assert.equal(h.timers.size, 0, "presentation clears every pending timeout");
  });

  it("gives each pending recovery its own timeout and expires only the row that waited", () => {
    const h = setup();
    clickBothLiveRoute(h);
    assert.equal(h.timers.size, 2, "each pending recovery has its own timeout");
    const [firstId, first] = [...h.timers.entries()][0]!;
    h.timers.delete(firstId);
    first();
    const rows = h.list.querySelectorAll(".failed-work-row");
    assert.deepEqual(rows.map(item => item.getAttribute("aria-busy")), [null, "true"], "only the expired row is released");
    assert.equal(h.timers.size, 1, "the other row keeps its timeout");
    assert.equal(h.status.textContent, "That conversation is no longer open. The failed message is still listed.");
    h.session.currentChatId = "X";
    h.feature.onChatPresented("X");
    const recoveries = h.posts.filter(post => post.command === "failed/recover");
    assert.equal(recoveries.length, 1);
    assert.equal(recoveries[0]!.itemId, "i2", "the surviving recovery is sent when its chat is presented");
    assert.equal(h.timers.size, 0, "presentation clears the remaining timeout");
  });

  it("expires each pending recovery only on its own timeout", () => {
    const h = setup();
    clickBothLiveRoute(h);
    const entries = [...h.timers.entries()];
    assert.equal(entries.length, 2);
    for (const [id, fire] of entries) {
      h.timers.delete(id);
      fire();
    }
    const rows = h.list.querySelectorAll(".failed-work-row");
    assert.deepEqual(rows.map(item => item.getAttribute("aria-busy")), [null, null], "both rows are released");
    assert.equal(h.timers.size, 0);
    assert.equal(h.status.textContent, "That conversation is no longer open. The failed message is still listed.");
  });

  it("a socket close releases every pending recovery", () => {
    const h = setup();
    clickBothLiveRoute(h);
    h.feature.onSocketClosed();
    const rows = h.list.querySelectorAll(".failed-work-row");
    assert.deepEqual(rows.map(item => item.getAttribute("aria-busy")), [null, null], "neither row stays busy");
    assert.equal(h.timers.size, 0, "the timeout is cleared");
  });
});
