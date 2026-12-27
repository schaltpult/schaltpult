// F16: the stop guard decides whether a close needs confirmation (so queued
// prompts ask), the coordinator only arms the pending card, and the card names
// the queued prompts it will discard.

import assert from "node:assert/strict";
import { captureChatStop, captureStop, createStopGuard } from "../src/application/stopGuard.js";
import { createOverviewCoordinator } from "../src/agentOverview/coordinator.js";
import { closeWarningText } from "../src/presentation/backgroundText.js";
import { createPanelClose, type PanelCloseCtx } from "../src/vscode/panelClose.js";
import { overviewRenderer } from "./support/fakeDom.js";

type QueueItem = { id: string; preview: string; state?: "next" };

function chatWith(options: { queue?: QueueItem[]; turn?: string; background?: string[]; childRequests?: string[] }) {
  const items = options.queue ?? [];
  const base: Record<string, unknown> = {
    state: () => ({
      lifecycle: { phase: "ready" },
      turn: { phase: options.turn ?? "idle" },
      binding: { state: "bound" },
      background: (options.background ?? []).map((key) => ({ key })),
      sessionId: "s",
    }),
    turnIdentity: () => ({ status: "absent" }),
    connectionIdentity: () => ({ generation: 1 }),
    pendingInteractions: () => (options.childRequests ?? []).map((interactionId) => ({ interactionId, child: { childId: "k" } })),
    childNodes: () => [],
    sessionTitle: () => "t",
    queuedProjection: () => ({ count: items.length, items }),
  };
  return new Proxy(base, {
    get: (target, key: string) => key in target ? target[key] : () => undefined,
  });
}

function fixture(options: {
  queue?: QueueItem[];
  turn?: string;
  background?: string[];
  childRequests?: string[];
  draft?: string;
} = {}) {
  const chatId = "c";
  const chat = chatWith(options);
  const entry = { chatId, agentName: "a", cwd: "/w", chat };
  const registry = {
    get: (id: string) => (id === chatId ? entry : undefined),
    all: () => [entry],
    focus: () => {},
    focused: () => entry,
    onChatsChange: () => () => {},
  };
  const facts = {
    subscribe: () => () => {},
    chat: () => undefined,
    all: () => [{ chatId }],
    refresh: () => {},
  };
  const coordinator = createOverviewCoordinator({
    registry: registry as never,
    facts: facts as never,
    opRouter: { revOf: () => 0 } as never,
    agentDisplayName: (name) => name,
  });
  if ((options.draft ?? "") !== "") coordinator.display().setDraft(chatId, options.draft!);
  const stopGuard = createStopGuard();
  const posts: Record<string, unknown>[] = [];
  let closed = 0;
  const ctx = {
    deps: {
      registry: { get: (id: string) => (id === chatId ? entry : undefined) },
      setTurnInProgress: () => {},
      log: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} },
      chatService: { closeConversation: async () => { closed += 1; } },
    },
    stopGuard,
    coordinator,
    recoveryState: { pendingNewSessionChatId: undefined },
    display: {
      setAttachments: () => {},
      anchorOf: () => undefined,
      draftOf: (id: string) => coordinator.display().draftOf(id),
    },
    messageCenter: { clearScope: () => 0 },
    opRouter: { forget: () => false },
    statusSink: { raise: () => undefined, clear: () => false },
    STATUS_ID: "panel",
    viewState: { track: () => undefined },
    panelInitiatedClose: new Set<string>(),
    flow: { epoch: 0 },
    composerHeight: 120,
    stopCaptureOf: (id: string, e: { chat: ReturnType<typeof chatWith> }) => {
      const draft = coordinator.display().draftOf(id);
      return captureChatStop(id, e.chat as never, draft === "" ? { kind: "absent" } : { kind: "present", text: draft });
    },
    ui: () => ({ view: "show-chat", chatId }),
    focusedChatId: () => "",
    applyFlow: () => false,
    post: (frame: Record<string, unknown>) => { posts.push(frame); },
    displayTitle: () => "Title",
    commandsOf: () => null,
    optionsOf: () => null,
    favoritesOf: () => ({}),
    clearAttachmentMessages: () => {},
    logError: () => 1,
    refreshWelcome: () => {},
    focusChat: () => {},
    showWelcome: () => {},
  } as unknown as PanelCloseCtx;
  return {
    coordinator,
    stopGuard,
    posts,
    close: createPanelClose(ctx),
    closed: () => closed,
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
});
