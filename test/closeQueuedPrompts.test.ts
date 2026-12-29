// F16: the stop guard decides whether a close needs confirmation (so queued
// prompts ask), the coordinator only arms the pending card, and the card names
// the queued prompts it will discard.

import assert from "node:assert/strict";
import { captureChatStop, captureStop } from "../src/application/stopGuard.js";
import { createOverviewCoordinator } from "../src/agentOverview/coordinator.js";
import { panelCloseFixture } from "./support/panelCloseFixture.js";
import { closeWarningText } from "../src/presentation/backgroundText.js";
import { overviewRenderer } from "./support/fakeDom.js";
import type { OverviewSnapshot } from "../src/agentOverview/contract.js";
import type { ChatViewState } from "../src/chat/chatTypes.js";
import type { ChatRegistryEntry, ChatOpRouter } from "../src/chat/chatRegistry.js";
import type { TurnState } from "../src/domain/turn.js";
import type { PendingInteraction } from "../src/wire/interactionTypes.js";
import type { QueuedPromptView } from "../src/wire/protocol.js";
import { fakeChat } from "./support/fakeChat.js";

type QueueItem = { id: string; preview: string; state?: "next" };

type OverviewDeps = Parameters<typeof createOverviewCoordinator>[0];

function chatWith(options: { queue?: QueueItem[]; turn?: TurnState["phase"]; background?: string[]; childRequests?: string[] }) {
  const items = options.queue ?? [];
  const turnOf = (): TurnState => options.turn === "running"
    ? { phase: "running" }
    : options.turn === "waiting"
      ? { phase: "waiting", pending: 0 }
      : options.turn === "cancelRequested"
        ? { phase: "cancelRequested", pending: 0 }
        : { phase: "idle" };
  const state = (): ChatViewState => ({
    lifecycle: { phase: "ready" },
    turn: turnOf(),
    binding: { state: "established", sessionId: "s", intent: { kind: "first-send" } },
    background: (options.background ?? []).map((key) => ({ key, kind: "other" as const, label: "", status: "" })),
    sessionId: "s",
    sendNowOffered: false,
    sendNowDefault: false,
    turnIdentity: turnIdentity(),
  });
  const turnIdentity = () => (options.turn !== undefined && options.turn !== "idle"
    ? { status: "active" as const, generation: 1, turnToken: 7 }
    : { status: "absent" as const });
  const pendingInteractions = (): PendingInteraction[] => (options.childRequests ?? []).map((interactionId) => ({
    kind: "permission",
    interactionId,
    requestId: interactionId,
    title: "Run",
    toolKind: "other",
    rawInput: "",
    locations: [],
    options: [],
    child: { childId: "k", childSessionId: "s-k", idKind: "string", label: "K", rootChatId: "c", rootSessionId: "s", generation: 1 },
  }));
  const queuedItems = (): QueuedPromptView[] => items.map((item) => ({
    id: item.id,
    preview: item.preview,
    truncated: false,
    attachments: 0,
    ...(item.state === undefined ? {} : { state: item.state }),
  }));
  return fakeChat({
    state,
    turnIdentity,
    connectionIdentity: () => ({ chatId: "c", generation: 1 }),
    pendingInteractions,
    childNodes: () => [],
    sessionTitle: () => "t",
    queuedProjection: () => ({ count: items.length, items: queuedItems() }),
  });
}

function fixture(options: {
  queue?: QueueItem[];
  turn?: TurnState["phase"];
  background?: string[];
  childRequests?: string[];
  draft?: string;
} = {}) {
  const chatId = "c";
  const chat = chatWith(options);
  const entry: ChatRegistryEntry = { chatId, agentName: "a", cwd: "/w", chat };
  const registry: OverviewDeps["registry"] = {
    get: (id: string) => (id === chatId ? entry : undefined),
    all: () => [entry],
    focus: () => undefined,
    focused: () => entry,
    onChatsChange: () => () => undefined,
  };
  const facts: OverviewDeps["facts"] = {
    subscribe: () => () => undefined,
    chat: () => undefined,
    all: () => [{ chatId, agentName: "a", cwd: "/w", revision: 0, timelineRevision: 0, ordinal: 1, childRevisions: {} }],
    refresh: () => {},
  };
  const opRouter: ChatOpRouter = {
    deliver: () => false,
    snapshotted: () => {},
    deliverChild: () => false,
    snapshottedChild: () => {},
    revOf: () => 0,
    forget: () => {},
  };
  const coordinator = createOverviewCoordinator({
    registry,
    facts,
    opRouter,
    agentDisplayName: (name) => name,
  });
  if ((options.draft ?? "") !== "") coordinator.display().setDraft(chatId, options.draft!);
  const base = panelCloseFixture({
    chatId,
    chat,
    coordinator,
    display: { draftOf: (id) => coordinator.display().draftOf(id) },
    stopCaptureOf: (id, e) => {
      const draft = coordinator.display().draftOf(id);
      return captureChatStop(id, e.chat, draft === "" ? { kind: "absent" } : { kind: "present", text: draft });
    },
  });
  return {
    coordinator,
    stopGuard: base.stopGuard,
    posts: base.posts,
    close: base.close,
    closed: base.closed,
    setTurn: (turn: TurnState["phase"]) => { options.turn = turn; },
  };
}

describe("F16 close with queued prompts", () => {
  const queued: QueueItem[] = [
    { id: "q1", preview: "a" },
    { id: "q2", preview: "b" },
  ];

  it("coordinator.requestClose arms the confirmation for an idle chat with queued prompts", () => {
    const h = fixture({ queue: queued });
    assert.equal(h.coordinator.requestClose("c"), "confirm");
    assert.deepEqual(h.coordinator.snapshot().confirmations, [{ chatId: "c", hasDraft: false, queued: 2 }]);
  });

  it("closing an idle chat with queued prompts asks and names them; nothing closes", async () => {
    const h = fixture({ queue: queued });
    await h.close.closeChat("c");
    assert.equal(h.closed(), 0, "nothing closed without approval");
    const confirm = h.posts.find((p) => p.t === "close/confirm") as { chatId?: string; text?: string } | undefined;
    assert.ok(confirm, "inline Stop/Keep card is posted");
    assert.equal(confirm!.chatId, "c");
    assert.match(confirm!.text ?? "", /2 queued prompts will be lost/);
  });

  it("closing an idle chat whose subagent waits for an answer asks and says so", async () => {
    const h = fixture({ childRequests: ["r1"] });
    await h.close.closeChat("c");
    assert.equal(h.closed(), 0, "nothing closed without approval");
    assert.deepEqual(h.posts.filter((p) => p.t === "close/confirm"), [
      { t: "close/confirm", chatId: "c", text: "1 request is still waiting for your answer." },
    ]);
  });

  it("the shared close warning names waiting requests only beside an idle turn", () => {
    const quiet = { chatId: "c", generation: 1, lifecycle: "ready" as const, turn: { phase: "idle" }, requests: ["r1", "r2"], queue: [], draft: { kind: "absent" as const } };
    assert.equal(closeWarningText(captureStop({ ...quiet, background: ["b"] })), "2 requests are still waiting for your answer. 1 background task is still running.");
    assert.equal(
      closeWarningText(captureStop({ ...quiet, draft: { kind: "present", text: "x" } })),
      "This chat has a running turn or an unsent draft. 2 requests are still waiting for your answer.",
    );
    assert.equal(closeWarningText(captureStop({ ...quiet, turn: { phase: "waiting", turnToken: 1 } })), undefined, "the card's own sentence covers a live turn");
  });

  it("a draft still asks before closing", async () => {
    const h = fixture({ draft: "unsent" });
    await h.close.closeChat("c");
    assert.equal(h.closed(), 0);
    assert.ok(h.posts.some((p) => p.t === "close/confirm"));
  });

  it("the shared close warning names queued and next prompts", () => {
    const quiet = { chatId: "c", generation: 1, lifecycle: "ready" as const, turn: { phase: "idle" }, requests: [], queue: [], draft: { kind: "absent" as const } };
    assert.equal(closeWarningText(captureStop({ ...quiet, queue: ["q1", "q2"] })), "2 queued prompts will be lost.");
    assert.equal(
      closeWarningText(captureStop({ ...quiet, queue: ["q1"], queueNext: ["n1"] })),
      "1 queued prompt and 1 prompt about to send will be lost.",
    );
  });

  it("the overview card confirmation names the queued prompts", () => {
    const r = overviewRenderer();
    const card = {
      chatId: "a",
      title: "Conversation a",
      agentDisplayName: "Demo",
      agentKey: "demo",
      directoryLabel: "ws",
      directoryFull: "/ws",
      primary: "ready" as const,
      unread: false,
      draft: false,
      permittedActions: [],
    };
    r.receive({
      t: "overview",
      snapshot: {
        overviewRev: 1,
        selection: { t: "none" },
        cards: [card],
        counts: { open: 1 },
        confirmations: [{ chatId: "a", hasDraft: false, queued: 2 }],
      },
    });
    const item = r.root.find((e) => e.dataset.chatId === "a")!;
    const conf = item.find((e) => e.classList.contains("card-confirm"));
    assert.ok(conf, "confirmation card rendered");
    const text = conf!.children.map((e) => e.textContent).join(" ");
    assert.match(text, /2 queued prompts will be lost/);
  });

  it("a turn that ended between question and click renews the confirmation number and publishes it", async () => {
    const h = fixture({ turn: "running" });
    const seen: OverviewSnapshot[] = [];
    h.coordinator.subscribe((snap) => seen.push(snap));
    await h.close.closeChat("c");
    const first = h.coordinator.snapshot().confirmations?.[0];
    assert.ok(first !== undefined && typeof first.question === "number", "the initial confirmation is numbered");
    const publishedBefore = seen.length;
    // The turn ends between asking and clicking; the displayed counts stay equal.
    h.setTurn("idle");
    await h.close.confirmStopAndClose("c");
    assert.equal(h.closed(), 0, "changed consequences renew instead of closing");
    const renewed = h.coordinator.snapshot().confirmations?.[0];
    assert.ok(renewed !== undefined && typeof renewed.question === "number", "the renewed confirmation is numbered");
    assert.notEqual(renewed.question, first.question, "the renewed question has a new number");
    assert.deepEqual(
      { ...renewed, question: undefined },
      { ...first, question: undefined },
      "the displayed confirmation fields are equal",
    );
    assert.ok(
      seen.slice(publishedBefore).some((snap) => snap.confirmations?.[0]?.question === renewed.question),
      "the renewed number is published as a new overview snapshot",
    );
  });
});
