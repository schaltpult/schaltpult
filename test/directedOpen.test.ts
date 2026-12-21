// 35-03 (SC-2/SC-5): the `directed/open` intent — host-side counterpart
// resolution at click time at ZERO RPCs. Host-trace rows through the shared
// panelHarness plus validator-level shape rows.

import assert from "node:assert/strict";
import { loadHostPanel, startChat, waitFor as waitForHost, flushTwice } from "./support/panelHostHarness.js";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";
import { MAX_CHILD_ID_LENGTH } from "../src/subagents/restrictedActions.js";
import { DIRECTED_LINK_TITLES } from "../src/subagents/directedMessages.js";

function validatorState(over: Partial<PanelHostState> = {}): PanelHostState {
  return {
    view: "show-chat",
    chatId: "c",
    live: true,
    crashed: false,
    openChatIds: ["c"],
    pendingCloseChatId: undefined,
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: undefined,
    pendingInteractions: [],
    ...over,
  };
}

const lastOf = (posts: Record<string, unknown>[], pred: (p: Record<string, unknown>) => boolean) =>
  [...posts].reverse().find(pred);

async function linkedRootFixture() {
  const h = loadHostPanel();
  try {
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "root turn" }); // session s1 settles
    await waitForHost(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
    const childId = await waitForHost(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    // Linked root-side entry: known sender (announced child), known recipient
    // (root session), distinct reference ids → references.state "linked".
    tools.mock.emitSessionMessage("s1", {
      messageId: "dm-nav",
      senderSessionId: "child-1",
      recipientSessionId: "s1",
      senderMessageId: "cm-1",
      recipientMessageId: "rm-1",
      content: [{ type: "text", text: "peer report" }],
    });
    const item = await waitForHost(() => {
      const entry = h.registry.get(chatId)!.chat as never as {
        snapshot(): { items: Record<string, unknown>[] };
      };
      return entry.snapshot().items.find(
        (i) => i.type === "sessionMessage" && i.messageId === "dm-nav",
      );
    });
    assert.equal((item.references as Record<string, unknown>).state, "linked");
    assert.deepEqual(item.link, { linkable: true, linkTitle: "" }, "anchored root↔child stays a live link");
    return { h, chatId, tools, childId };
  } catch (err) {
    await h.dispose();
    throw err;
  }
}

describe("directed/open host-trace (35-03)", () => {
  it("one directed frame delivered to the root produces exactly ONE op post and no view/snapshot re-post (SC-2)", async () => {
    const { h, chatId, tools } = await linkedRootFixture();
    try {
      const opPosts = () =>
        h.posts.filter(
          (p) => p.t === "op" &&
            ((p.op as Record<string, unknown>)?.item as Record<string, unknown> | undefined)?.type === "sessionMessage" &&
            ((p.op as Record<string, unknown>)?.item as Record<string, unknown> | undefined)?.messageId === "dm-op",
        );
      const viewOrSnapshotBefore = () => h.posts.filter((p) => p.t === "view" || p.t === "snapshot").length;
      const baseline = viewOrSnapshotBefore();
      tools.mock.emitSessionMessage("s1", {
        messageId: "dm-op",
        senderSessionId: "child-1",
        recipientSessionId: "s1",
        content: [{ type: "text", text: "one frame" }],
      });
      await waitForHost(() => opPosts().length === 1);
      await flushTwice();
      assert.equal(opPosts().length, 1, "exactly one op post for the frame");
      assert.equal(viewOrSnapshotBefore(), baseline, "no view or snapshot re-post for an op-only frame");
    } finally {
      await h.dispose();
    }
  });

  it("WR-01: a child↔child session_message on the root commits NOT linkable and directed/open stays inert for it", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChat(h);
      const tools = h.toolsFor(chatId);
      await h.receive({ command: "chat/send", chatId, text: "root turn" });
      await waitForHost(() => tools.mock.received.prompt.length === 1);
      tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
      tools.mock.announceSubagent("s1", "child-2", { title: "Writer" });
      await waitForHost(() => (h.panel.overview.childIdsByChat()[chatId] ?? []).length === 2);
      tools.mock.emitSessionMessage("s1", {
        messageId: "dm-peer",
        senderSessionId: "child-1",
        recipientSessionId: "child-2",
        senderMessageId: "c1-m",
        recipientMessageId: "c2-m",
        content: [{ type: "text", text: "peer note" }],
      });
      const item = await waitForHost(() => {
        const entry = h.registry.get(chatId)!.chat as never as {
          snapshot(): { items: Record<string, unknown>[] };
        };
        return entry.snapshot().items.find(
          (i) => i.type === "sessionMessage" && i.messageId === "dm-peer",
        );
      });
      assert.equal((item.references as Record<string, unknown>).state, "linked");
      assert.deepEqual(item.link, { linkable: false, linkTitle: DIRECTED_LINK_TITLES.unlinked },
        "child↔child on the root renders the muted inert label, never a live button");
      // Fail-closed at click time too: even a forged directed/open for the
      // bystander entry changes nothing (host handler no-ops, zero RPCs).
      const viewBefore = lastOf(h.posts, (p) => p.t === "view");
      const framesBefore = h.rpcCount();
      await h.receive({ command: "directed/open", chatId, messageId: "dm-peer" });
      await flushTwice();
      assert.equal(lastOf(h.posts, (p) => p.t === "view"), viewBefore, "no view switch");
      assert.equal(h.rpcCount(), framesBefore, "stays local");
    } finally {
      await h.dispose();
    }
  });

  it("directed/open resolves the counterpart child and switches views at ZERO RPCs (SC-5)", async () => {
    const { h, chatId, childId } = await linkedRootFixture();
    try {
      const framesBefore = h.rpcCount();
      await h.receive({ command: "directed/open", chatId, messageId: "dm-nav" });
      const view = lastOf(h.posts, (p) => p.t === "view" && p.view === "show-child") as Record<string, unknown>;
      assert.ok(view, "the show-child view message was posted");
      assert.equal(view.chatId, chatId);
      assert.equal(view.childId, childId, "the counterpart child's view");
      assert.equal(h.rpcCount(), framesBefore, "navigation sent zero ACP RPCs");
    } finally {
      await h.dispose();
    }
  });

  it("directed/open with an unknown/stale messageId is inert — no view post, no diagnostic row, no RPC (T-35-04)", async () => {
    const { h, chatId } = await linkedRootFixture();
    try {
      const postsBefore = h.posts.length;
      const viewBefore = lastOf(h.posts, (p) => p.t === "view");
      const framesBefore = h.rpcCount();
      await h.receive({ command: "directed/open", chatId, messageId: "no-such-message" });
      await flushTwice();
      assert.equal(lastOf(h.posts, (p) => p.t === "view"), viewBefore, "no view switch");
      assert.equal(h.rpcCount(), framesBefore, "fail-closed stays local");
      const newPosts = h.posts.slice(postsBefore);
      assert.equal(
        newPosts.some((p) => p.t === "op" && ((p.op as Record<string, unknown>)?.item as Record<string, unknown> | undefined)?.type === "notice"),
        false,
        "no diagnostic row",
      );
    } finally {
      await h.dispose();
    }
  });

  it("validator: accepted in both chat-surface views; rejected outside them (SC-5)", () => {
    const ok = validatePanelIntent({ command: "directed/open", chatId: "c", messageId: "m1" }, validatorState());
    assert.deepEqual(ok, { accepted: true, intent: { command: "directed/open", chatId: "c", messageId: "m1" } });
    assert.equal(
      validatePanelIntent({ command: "directed/open", chatId: "c", messageId: "m1" }, validatorState({ view: "show-child" })).accepted,
      true,
      "show-child is a chat-surface view",
    );
    assert.equal(
      validatePanelIntent({ command: "directed/open", chatId: "c", messageId: "m1" }, validatorState({ view: "welcome" })).accepted,
      false,
      "rejected outside the chat surface",
    );
  });

  it("validator: non-string, empty and oversized messageIds are rejected (T-35-04)", () => {
    assert.equal(validatePanelIntent({ command: "directed/open", chatId: "c", messageId: 5 }, validatorState()).accepted, false);
    assert.equal(validatePanelIntent({ command: "directed/open", chatId: "c", messageId: "" }, validatorState()).accepted, false);
    assert.equal(
      validatePanelIntent({ command: "directed/open", chatId: "c", messageId: "x".repeat(MAX_CHILD_ID_LENGTH + 1) }, validatorState()).accepted,
      false,
      "oversized messageId rejected",
    );
  });
});
