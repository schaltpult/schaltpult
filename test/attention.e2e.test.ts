// 08-01 Task 1 tracer (PERM-03/CON-06/AO-05): hidden-permission attention →
// ONE public-API notification → Open conversation → the existing request card,
// driven through the real panel host + mock ACP agents with a deferred
// showInformationMessage promise (the public toast contract: message +
// items, resolves with the chosen item or undefined on dismissal).

import assert from "node:assert/strict";
import type { RequestPermissionResponse } from "@agentclientprotocol/sdk/unstable";
import { flushTwice, loadHostPanel, startChat, startChatted, waitFor, type HostHarness } from "./support/panelHostHarness.js";

/** Bounded wall-clock wait (the toast pipeline has an ~1 s in-process hop
 * through the vscode window stub; setTimeout(0)-polling starves it). */
async function waitForToast(shown: readonly unknown[], ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (shown.length === 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Deterministic public-notification API stub: records argument shape and
 * settles only when the test resolves (deferred native promise). */
function deferredNotifications() {
  const shown: { message: string; items: string[] }[] = [];
  const resolvers: ((choice: string | undefined) => void)[] = [];
  const rejecters: ((error: unknown) => void)[] = [];
  return {
    shown,
    outstanding: () => resolvers.length,
    resolve: (choice: string | undefined) => {
      const settle = resolvers.shift();
      if (settle) settle(choice);
    },
    reject: (error: unknown) => {
      const reject = rejecters.shift();
      if (reject) reject(error);
    },
    api: async (message: string, items: readonly string[]) => {
      shown.push({ message, items: [...items] });
      return new Promise<string | undefined>((resolve, reject) => {
        resolvers.push(resolve);
        rejecters.push(reject);
      });
    },
  };
}

const OPTIONS = [
  { optionId: "allow", name: "Allow", kind: "allow_once" as const },
  { optionId: "deny", name: "Deny", kind: "reject_once" as const },
];

/** One hidden permission request on the named chat (allow/deny options). */
function requestPermission(h: HostHarness, chatId: string, tag = "t1") {
  return h.toolsFor(chatId).mock.requestPermission({
    sessionId: "s1",
    toolCall: { toolCallId: tag, title: `Run ${tag}`, kind: "execute", status: "pending" },
    options: OPTIONS,
  });
}

function lastView(h: HostHarness): Record<string, unknown> | undefined {
  return [...h.posts].reverse().find((p) => p.t === "view");
}

function pendingInteractionId(h: HostHarness, chatId: string): string {
  const post = [...h.posts]
    .reverse()
    .find((p) => p.t === "interactions" && p.chatId === chatId) as
    { interactions?: { interactionId: string }[] } | undefined;
  const id = post?.interactions?.[0]?.interactionId;
  assert.ok(typeof id === "string", "pending interaction card posted");
  return id;
}

async function answerPermission(h: HostHarness, chatId: string, tag: string): Promise<void> {
  const interactionId = h.registry.get(chatId)!.chat.pendingInteractions()[0]!.interactionId;
  await h.receive({ command: "chat/permission-answer", chatId, interactionId, optionId: "allow" });
  void tag;
}

describe("attention end-to-end", () => {
  it("one hidden permission opens its existing card through one public notification without answering, spawning or replaying", async () => {
    const notif = deferredNotifications();
    const h = loadHostPanel(undefined, undefined, { showInformationMessage: notif.api });
    const a = await startChatted(h); // a has a live session
    const b = await startChat(h); // registration activates b — a is hidden
    assert.equal(lastView(h)!.chatId, b);

    const rpcBefore = h.rpcCount();
    const answer = requestPermission(h, a, "t1");
    let answered = false;
    void answer.then(() => { answered = true; });
    await flushTwice();

    // Exactly one non-modal toast: conversation identity + snapshot request
    // count only, with Open conversation as the only action.
    assert.equal(notif.shown.length, 1, "one notification for the hidden permission");
    assert.deepEqual(notif.shown[0]!.items, ["Open conversation"]);
    assert.match(notif.shown[0]!.message, /1 request/);

    // Click → the existing conversation is displayed with its existing card.
    notif.resolve("Open conversation");
    await flushTwice();
    assert.equal(lastView(h)!.view, "show-chat");
    assert.equal(lastView(h)!.chatId, a);
    const card = pendingInteractionId(h, a);
    void card;
    assert.equal(answered, false, "Open never answers the request");
    assert.equal(h.rpcCount(), rpcBefore, "no RPC replay or spawn");

    // The user answers in-chat; the request settles through the tracker.
    await answerPermission(h, a, "t1");
    const outcome = (await answer) as { outcome: { outcome: string; optionId: string } };
    assert.equal(outcome.outcome.outcome, "selected");
    assert.equal(outcome.outcome.optionId, "allow");
    await flushTwice();
    assert.equal(notif.shown.length, 1, "no follow-up toast once attention cleared");
  });

  it("a visible chat needs no toast; hiding it later offers the same episode exactly once", async () => {
    const notif = deferredNotifications();
    const h = loadHostPanel(undefined, undefined, { showInformationMessage: notif.api });
    const a = await startChatted(h); // a is the displayed conversation
    const answer = requestPermission(h, a, "t1");
    void answer;
    await flushTwice();
    assert.equal(notif.shown.length, 0, "displayed attention produces no toast");

    const b = await startChat(h); // navigate away — a's card becomes hidden
    assert.equal(lastView(h)!.chatId, b);
    await flushTwice();
    assert.equal(notif.shown.length, 1, "the still-unanswered episode is offered once hidden");
    notif.resolve(undefined); // dismissed — the episode stays suppressed
    await flushTwice();
    assert.equal(notif.shown.length, 1, "dismissal never resurfaces the unchanged episode");
  });

  it("A-2: a displayed root chat with only a child-owned request pending offers the full-count toast", async () => {
    const notif = deferredNotifications();
    const h = loadHostPanel(undefined, undefined, {
      showInformationMessage: notif.api,
      chatRecreatable: () => "available",
    });
    try {
      const a = await startChatted(h);
      const tools = h.toolsFor(a);
      tools.mock.announceSubagent("s1", "child-1", {
        title: "Researcher",
        state: { state: "running" },
      });
      await waitFor(() => (h.registry.get(a)!.chat.subagentTree().groups[0]?.rows.length ?? 0) > 0);
      await flushTwice();

      h.toolsFor(a).mock.requestPermission({
        sessionId: "child-1", // child-owned card, not displayed on the root view
        toolCall: { toolCallId: "t-child", title: "Run child", kind: "execute", status: "pending" },
        options: OPTIONS,
      });
      await waitFor(() => h.registry.get(a)!.chat.pendingInteractions().length > 0);
      await flushTwice();
      await waitForToast(notif.shown);

      assert.equal(notif.shown.length, 1, "the child card is NOT displayed on the root view");
      assert.match(notif.shown[0]!.message, /1 request/);
      assert.equal(lastView(h)!.view, "show-chat");
      assert.equal(h.registry.get(a)!.chat.pendingInteractions().length, 1);
      notif.resolve(undefined);
      await flushTwice();
    } finally {
      await h.registry.shutdownAll(1000);
    }
  });

  it("A-2 cancellation: an unreachable chat cancels exactly its hidden child request once, with one audit record", async () => {
    const notif = deferredNotifications();
    const h = loadHostPanel(undefined, undefined, {
      showInformationMessage: notif.api,
      chatRecreatable: () => "unavailable",
    });
    try {
      const a = await startChatted(h);
      const tools = h.toolsFor(a);
      tools.mock.announceSubagent("s1", "child-1", {
        title: "Researcher",
        state: { state: "running" },
      });
      await waitFor(() => (h.registry.get(a)!.chat.subagentTree().groups[0]?.rows.length ?? 0) > 0);
      await flushTwice();

      const answer = tools.mock.requestPermission({
        sessionId: "child-1",
        toolCall: { toolCallId: "t-child", title: "Run child", kind: "execute", status: "pending" },
        options: OPTIONS,
      });
      answer.catch(() => undefined);
      await waitFor(() => h.registry.get(a)!.chat.pendingInteractions().length > 0);
      let settled: unknown;
      answer.then((r) => { settled = r; }, (e) => { settled = e; });
      // The presenter records and rejects (correctly-intentful voice; the
      // plan's Row 1 contract: the presenter rejects — a presenter failure is
      // never a dismissal, so the unreachable decision cancels the hidden id.
      await waitForToast(notif.shown);
      notif.reject(new Error("presenter rejected"));

      // Wait for the hidden child card to settle cancelled via the
      // unreachable reachability decision.
      await waitFor(() => h.registry.get(a)!.chat.pendingInteractions().length === 0, 2000).catch(() => undefined);
      assert.equal(h.registry.get(a)!.chat.pendingInteractions().length, 0, "the hidden child card is cancelled");
      const audits = h.registry.get(a)!.chat.answeredPermissions();
      assert.equal(audits.filter((r) => r.outcome === "cancelled" && r.child?.childId !== undefined).length, 1,
        "exactly one Cancelled audit record for the child request");
      await flushTwice();
      assert.equal(h.registry.get(a)!.chat.pendingInteractions().length, 0, "a second flush settles nothing more");
      void settled;
    } finally {
      await h.registry.shutdownAll(1000);
    }
  });

  it("A-2 child view: a displayed child card offers no toast and is never cancelled by unreachable fallback", async () => {
    const h = loadHostPanel(undefined, undefined, {
      chatRecreatable: () => "unavailable",
    });
    try {
      const a = await startChatted(h);
      const tools = h.toolsFor(a);
      tools.mock.announceSubagent("s1", "child-1", {
        title: "Researcher",
        state: { state: "running" },
      });
      const childId = await waitFor(() => h.panel.overview.childIdsByChat()[a]?.[0]);
      await h.receive({ command: "child/select", chatId: a, childId });
      await flushTwice();

      const answer = tools.mock.requestPermission({
        sessionId: "child-1",
        toolCall: { toolCallId: "t-child", title: "Run child", kind: "execute", status: "pending" },
        options: OPTIONS,
      });
      answer.catch(() => undefined);
      await waitFor(() => h.registry.get(a)!.chat.pendingInteractions().length > 0);
      await flushTwice();

      assert.equal(h.infoMessages.length, 0, "a displayed child card offers no toast");
      assert.equal(h.registry.get(a)!.chat.pendingInteractions().length, 1, "the displayed card stays pending");
    } finally {
      await h.registry.shutdownAll(1000);
    }
  });

  it("A-2 inverse: a root-owned request under a displayed child view is hidden — notified then cancelled when unreachable", async () => {
    const notif = deferredNotifications();
    const h = loadHostPanel(undefined, undefined, {
      showInformationMessage: notif.api,
      chatRecreatable: () => "unavailable",
    });
    try {
      const a = await startChatted(h);
      const tools = h.toolsFor(a);
      tools.mock.announceSubagent("s1", "child-1", {
        title: "Researcher",
        state: { state: "running" },
      });
      const childId = await waitFor(() => h.panel.overview.childIdsByChat()[a]?.[0]);
      await h.receive({ command: "child/select", chatId: a, childId });
      await flushTwice();

      const answer = h.toolsFor(a).mock.requestPermission({
        sessionId: "s1", // root-owned — never displayed on the child view
        toolCall: { toolCallId: "t-root", title: "Run root", kind: "execute", status: "pending" },
        options: OPTIONS,
      });
      answer.catch(() => undefined);
      await waitFor(() => h.registry.get(a)!.chat.pendingInteractions().length > 0);
      await waitForToast(notif.shown);
      assert.equal(notif.shown.length, 1, "the root card is hidden behind the child view");
      notif.reject(new Error("presenter rejected")); // unreachable decision cancels the hidden id

      await waitFor(() => h.registry.get(a)!.chat.pendingInteractions().length === 0, 2000).catch(() => undefined);
      assert.equal(h.registry.get(a)!.chat.pendingInteractions().length, 0, "the hidden root card is cancelled");
      assert.equal(notif.shown.length, 1, "exactly one toast for the hidden root card");
    } finally {
      await h.registry.shutdownAll(1000);
    }
  });
});
