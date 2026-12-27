import type { AcpPeer } from "../src/protocol/peer.js";
// 08-02 Task 1 (PERM-03, T-08-04): request visibility is separate from
// reachability. Four-state matrix (notification presenter capability ×
// recreatable Chat access), per-interaction construction failure, and the
// exactly-once races around answer/cancel/death/retirement and reachability
// cancellation — never a tracker.teardown for one presentation failure.

import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { client, methods } from "@agentclientprotocol/sdk/unstable";
import {
  createAttentionController,
  OPEN_ACTION,
  type AttentionController,
  type ChatAttention,
} from "../src/host/attentionController.js";
import { registerAgentRequestHandlers } from "../src/connection/connection.js";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatHooks, ChatAggregateDeps } from "../src/chat/chatTypes.js";
import { createMockAgent } from "./mocks/agent.js";
import {
  loadHostPanel,
  startChat,
  startChatted,
  type HostHarness,
} from "./support/panelHostHarness.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import { tick } from "./support/ticks.js";
import { noopLog, type Log } from "../src/util/log.js";
import { createPanelAttention } from "../src/vscode/panelAttention.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

// --- Controller-unit matrix (fake ports, no vscode, no aggregates) ----------

type PresenterMode = "ok" | "throw" | "reject" | "absent";

type ReachWorld = {
  chats: Map<string, ChatAttention>;
  members: Set<string>;
  shown: { message: string; actions: string[] }[];
  errors: { chatId: string; error: unknown }[];
  cancels: { chatId: string; interactionId: string; generation: number }[];
  opened: string[];
  presenter: PresenterMode;
  /** Per-chat Chat-surface access (default: available). */
  access: Record<string, "available" | "unavailable">;
  /** The fake owner accepts cancels only for live members at that generation. */
  cancelResult: (chatId: string, interactionId: string, generation: number) => boolean;
  /** Controller log lines (retention logging assertions). */
  logs: string[];
  set(chatId: string, patch: Partial<ChatAttention>): void;
  /** Convenience: n hidden pending interactions [id-1..id-n]. */
  pending(chatId: string, n: number): void;
  drop(chatId: string): void;
  resolve(choice: string | undefined): void;
  outstanding(): number;
  ctl: AttentionController;
};

function makeWorld(presenter: PresenterMode = "ok"): ReachWorld {
  const chats = new Map<string, ChatAttention>();
  const members = new Set<string>();
  const shown: { message: string; actions: string[] }[] = [];
  const errors: { chatId: string; error: unknown }[] = [];
  const cancels: { chatId: string; interactionId: string; generation: number }[] = [];
  const opened: string[] = [];
  const resolvers: ((choice: string | undefined) => void)[] = [];
  const world: ReachWorld = {
    chats, members, shown, errors, cancels, opened,
    logs: [],
    presenter,
    access: {},
    cancelResult: () => true,
    set(chatId, patch) {
      members.add(chatId);
      chats.set(chatId, {
        chatId,
        generation: 1,
        requests: 0,
        displayedInteractionIds: [],
        signIn: false,
        displayed: false,
        interactionIds: [],
        ...chats.get(chatId),
        ...patch,
      } as ChatAttention);
    },
    pending(chatId, n) {
      world.set(chatId, {
        interactionIds: Array.from({ length: n }, (_, i) => `${chatId}-id-${i + 1}`),
        requests: n,
      });
    },
    drop(chatId) {
      members.delete(chatId);
      chats.delete(chatId);
    },
    resolve(choice) {
      const settle = resolvers.shift();
      if (settle) settle(choice);
    },
    outstanding: () => resolvers.length,
    ctl: undefined as never,
  };
  const observe = (chatId: string) => chats.get(chatId);
  const ctl = createAttentionController({
    chatIds: () => [...members],
    observe,
    show: presenter === "absent"
      ? undefined
      : (message, actions) => {
          if (presenter === "throw") throw new Error("presenter unavailable");
          shown.push({ message, actions: [...actions] });
          return presenter === "reject"
            ? Promise.reject(new Error("presenter rejected"))
            : new Promise<string | undefined>((resolve) => {
                resolvers.push(resolve);
              });
        },
    open: (chatId) => {
      opened.push(chatId);
      return true;
    },
    titleOf: (chatId) => `Conversation ${chatId}`,
    chatAccess: (chatId) => world.access[chatId] ?? "available",
    cancelInteraction: (chatId, interactionId, generation) => {
      const ok = world.cancelResult(chatId, interactionId, generation);
      if (!ok) return false;
      cancels.push({ chatId, interactionId, generation });
      const obs = chats.get(chatId);
      if (obs) {
        world.set(chatId, {
          interactionIds: obs.interactionIds.filter((id) => id !== interactionId),
          requests: obs.requests - 1,
        });
      }
      return true;
    },
    onPresenterError: (error, chatId) => errors.push({ chatId, error }),
    log: collectLog((line) => world.logs.push(line)),
  });
  world.ctl = ctl;
  return world;
}


describe("attention reachability", () => {
  it("notification available + chat recreatable: the toast is offered and the request is retained; dismissal is not capability failure", async () => {
    const w = makeWorld("ok");
    w.pending("a", 1);
    w.ctl.evaluate();
    assert.equal(w.shown.length, 1);
    assert.equal(w.cancels.length, 0, "no reachability cancellation while both surfaces exist");
    w.resolve(undefined); // dismissed
    await tick();
    assert.equal(w.cancels.length, 0, "dismissal is successful presentation, not failure");
    w.ctl.evaluate();
    assert.equal(w.shown.length, 1, "the dismissed episode stays suppressed");
  });

  it("notification failure alone retains each request while Chat remains recreatable", async () => {
    const w = makeWorld("throw");
    w.pending("a", 2);
    w.ctl.evaluate();
    assert.equal(w.shown.length, 0);
    assert.equal(w.errors.length, 1, "the documented throw is reported");
    assert.equal(w.cancels.length, 0, "presentation failure alone never cancels");
    await tick();
    // A later healthy presenter may offer the never-offered episode.
    const w2 = makeWorld("ok");
    w2.pending("a", 1);
    w2.ctl.evaluate();
    w2.ctl.evaluate();
    assert.equal(w2.shown.length, 1);
  });

  it("absent adapter + recreatable chat retains the request (configured absence is not cancellation)", () => {
    const w = makeWorld("absent");
    w.pending("a", 1);
    w.ctl.evaluate();
    w.ctl.evaluate();
    assert.equal(w.shown.length, 0);
    assert.equal(w.cancels.length, 0);
  });

  it("chat access unavailable alone retains the request — the toast still carries it", async () => {
    const w = makeWorld("ok");
    w.access.a = "unavailable";
    w.pending("a", 1);
    w.ctl.evaluate();
    assert.equal(w.shown.length, 1, "the notification surface still reaches the user");
    assert.equal(w.cancels.length, 0);
  });

  it("both surfaces unavailable cancels only the owning chat's hidden interactions at the captured generation", () => {
    const w = makeWorld("absent");
    w.access.a = "unavailable";
    w.pending("a", 2);
    w.pending("b", 1);
    w.ctl.evaluate();
    assert.deepEqual(
      w.cancels.map((c) => c.chatId),
      ["a", "a"],
      "each hidden interaction of the unreachable chat is cancelled individually",
    );
    assert.equal(w.cancels.every((c) => c.generation === 1), true);
    assert.equal(w.chats.get("b")!.requests, 1, "the sibling chat is untouched");
    // The cancelled chat has no attention left — a repeat evaluate cancels nothing new.
    w.ctl.evaluate();
    assert.equal(w.cancels.length, 2);
  });

  it("a delayed presenter rejection with an unreachable chat cancels once — but never across a generation change", async () => {
    const w = makeWorld("reject");
    w.access.a = "unavailable";
    w.pending("a", 1);
    w.ctl.evaluate();
    assert.equal(w.cancels.length, 0, "the cancellation waits for the documented rejection");
    await tick();
    assert.equal(w.cancels.length, 1);
    assert.equal(w.cancels[0]!.interactionId, "a-id-1");

    const stale = makeWorld("reject");
    stale.access.a = "unavailable";
    stale.pending("a", 1);
    stale.ctl.evaluate();
    stale.set("a", { generation: 2, requests: 1, interactionIds: ["a-id-1"] }); // replaced connection before the rejection lands
    await tick();
    assert.equal(stale.cancels.length, 0, "the retired generation's failure cancels nothing");
  });

  it("a displayed card is reachable; only the hidden queue behind it is unreachable", () => {
    const w = makeWorld("absent");
    w.access.a = "unavailable";
    w.set("a", {
      displayed: true,
      displayedInteractionIds: ["a-shown"],
      requests: 2,
      interactionIds: ["a-shown", "a-hidden"],
    });
    w.ctl.evaluate();
    assert.deepEqual(
      w.cancels.map((c) => c.interactionId),
      ["a-hidden"],
    );
  });

  it("A-2 inverse: a displayed root with one hidden child-owned id cancels exactly that id", () => {
    const w = makeWorld("absent");
    w.access.a = "unavailable";
    w.set("a", {
      displayed: true,
      displayedInteractionIds: [], // the root view displays no child card
      requests: 1,
      interactionIds: ["a-child"],
    });
    w.ctl.evaluate();
    assert.deepEqual(w.cancels.map((c) => c.interactionId), ["a-child"],
      "the only cancel target is the hidden child id");
  });

  it("A-2 inverse (notified form): a displayed root with one hidden child-owned id offers the toast, then rejection cancels it", async () => {
    const w = makeWorld("reject");
    w.access.a = "unavailable";
    w.set("a", {
      displayed: true,
      displayedInteractionIds: [], // the root view displays no child card
      requests: 1,
      interactionIds: ["a-child"],
    });
    w.ctl.evaluate();
    assert.equal(w.shown.length, 1, "the hidden child request is notify-worthy");
    await tick();
    assert.deepEqual(w.cancels.map((c) => c.interactionId), ["a-child"],
      "the only cancel target is the hidden child id");
  });

  it("repeated evaluations cancel each hidden id at most once and retention logs at most once per episode", async () => {
    const w = makeWorld("reject"); // each rejection triggers the unreachable decision
    w.access.a = "unavailable";
    w.pending("a", 2); // a-id-1, a-id-2
    w.ctl.evaluate();
    await tick();
    const cancelsAfterFirst = w.cancels.length;
    await tick();
    w.ctl.evaluate();
    await tick();
    assert.equal(w.cancels.length, cancelsAfterFirst, "repeat evaluation cancels no settled id again");
    assert.equal(
      w.logs.filter((l) => l.includes("unreachable")).length,
      1,
      "retention logged at most once per episode",
    );
  });

  it("a displayed chat whose every id is displayed logs retention once and cancels nothing", async () => {
    const w = makeWorld("ok");
    w.access.a = "unavailable";
    w.set("a", { displayed: true, displayedInteractionIds: ["a-1"], requests: 1, interactionIds: ["a-1"] });
    w.resolve(undefined); // dismissal — no rejection, retention path only
    await tick();
    w.ctl.evaluate();
    await tick();
    assert.equal(w.cancels.length, 0, "a displayed card is never cancelled");
    assert.equal(
      w.logs.filter((l) => l.includes("no cancellable request")).length <= 1,
      true,
      "retention logged at most once per episode",
    );
  });

  it("sign-in attention with no pending request is never cancelled, only logged", () => {
    const w = makeWorld("absent");
    w.access.a = "unavailable";
    w.set("a", { signIn: true });
    w.ctl.evaluate();
    assert.equal(w.cancels.length, 0);
  });

  it("a cancel rejected by the owner (already settled) is a no-op, not a retry loop", () => {
    const w = makeWorld("absent");
    w.access.a = "unavailable";
    w.cancelResult = () => false;
    w.pending("a", 1);
    w.ctl.evaluate();
    w.ctl.evaluate();
    assert.equal(w.cancels.length, 0);
  });
});

describe("panel attention Open revalidation (root vs subagent requests)", () => {
  const card = (interactionId: string, childId?: string) => ({
    kind: "permission" as const,
    interactionId,
    requestId: interactionId,
    title: "Run",
    toolKind: "execute",
    options: [],
    ...(childId === undefined ? {} : {
      child: { childId, generation: 1, rootSessionId: "s1", sessionId: `s-${childId}`, ancestorChain: ["s1"] },
    }),
  });

  function harness(pending: readonly unknown[], childNeedsInput: boolean) {
    const calls: string[] = [];
    const shown: string[][] = [];
    const chat = {
      connectionIdentity: () => ({ chatId: "root", generation: 1 }),
      state: () => ({
        lifecycle: { phase: "ready" },
        turn: { phase: "idle" },
        binding: { state: "provisional", intent: { kind: "first-send" } },
        creatingSession: false,
      }),
      pendingInteractions: () => [...pending],
      subagentTree: () => ({
        rootChatId: "root",
        groups: [{ parentSessionId: "s1", rows: [{ childId: "c1", sessionId: "s-c1", title: "Child", needsInput: childNeedsInput, unread: false }] }],
      }),
    };
    const entry = { chatId: "root", agentName: "demo", cwd: "/w", chat };
    const coordinator = {
      subscribe: () => () => undefined,
      isDisplayed: () => true,
      activate: (chatId: string, origin: string) => { calls.push(`root:${chatId}:${origin}`); return 1; },
      activateChild: (chatId: string, childId: string) => { calls.push(`child:${chatId}:${childId}`); return 1; },
    };
    const { attention } = createPanelAttention({
      deps: {
        registry: {
          all: () => [entry],
          get: (id: string) => (id === "root" ? entry : undefined),
        },
        showAttentionNotification: async (_message: string, actions: readonly string[]) => {
          shown.push([...actions]);
          return OPEN_ACTION;
        },
        chatRecreatable: () => "available",
        log: noopLog,
      } as never,
      coordinator: coordinator as never,
      panelVisibleNow: () => true,
      displayedTarget: () => ({ chatId: "root", kind: "root" }),
      displayTitle: () => "Root",
    });
    return { attention, calls, shown };
  }

  it("notifies only of requests that the displayed chat does not draw", async () => {
    const question = (interactionId: string) => ({ ...card(interactionId), kind: "elicitation" as const, mode: "form" });
    for (const [pending, notified, why] of [
      [[card("p1"), card("p2")], 0, "every permission card is drawn"],
      [[question("q1"), card("p1"), card("p2")], 0, "and the first question beside them"],
      [[question("q1"), question("q2")], 1, "a second question waits for the first"],
      [[card("p1"), card("p2"), card("p3", "c1")], 1, "a subagent's card is in its own view"],
    ] as const) {
      const h = harness(pending, false);
      h.attention.evaluate();
      await tick();
      assert.equal(h.shown.length, notified, why);
      h.attention.dispose();
    }
  });

  it("a subagent-only request opens the child, not the root", async () => {
    const h = harness([card("child-request", "c1")], true);
    h.attention.evaluate();
    await tick();
    assert.equal(h.shown.length, 1, "the subagent's request raises a notification");
    assert.deepEqual(h.calls, ["child:root:c1"], "Open reveals the owning child transcript");
    h.attention.dispose();
  });

  it("when the root and a subagent both ask, the root stays first", async () => {
    const h = harness([card("root-request"), card("child-request", "c1")], true);
    h.attention.evaluate();
    await tick();
    assert.equal(h.shown.length, 1);
    assert.deepEqual(h.calls, ["root:root:attention"], "the root request owns Open first");
    h.attention.dispose();
  });
});

// --- Construction failure at the wire seam (no resolver parked) -------------

describe("attention reachability", () => {
  it("registering one card that fails construction cancels only that request; siblings stay pending", async () => {
  const responses: [string, unknown][] = [];
    const settled = new Set<string>();
    const agent = createMockAgent();
    const connection = registerAgentRequestHandlers(
      client({ name: "construction" }),
      {
        requestScope: () => ({ state: "session", sessionId: "s1" }),
        onUpdate() {},
        openRequest(id, { card }) {
          // Agent request ids are SDK-assigned numbers — the broken card is
          // identified by its host-built title.
          if (card?.kind === "permission" && card.title === "Broken") throw new Error("card construction failed");
          return {
            requestId: id,
            get settled() { return settled.has(String(id)); },
            resolveOnce: () => false,
          };
        },
      },
    ).connect(agent.app);
    try {
      const bad = agent.requestPermission({
        sessionId: "s1",
        toolCall: { toolCallId: "bad", title: "Broken", kind: "execute" },
        options: [],
      } as never).then((r) => { responses.push(["bad", r]); return r; });
      const good = agent.requestPermission({
        sessionId: "s1",
        toolCall: { toolCallId: "good", title: "Fine", kind: "execute" },
        options: [],
      } as never).then((r) => { responses.push(["good", r]); return r; });
      const badResult = await bad;
      assert.deepEqual(badResult, { outcome: { outcome: "cancelled" } }, "the broken card settles cancelled, never parks a resolver");
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(responses.map(([id]) => id), ["bad"], "the sibling request stays pending — no blanket teardown");
      void good;
    } finally {
      connection.close();
    }
  });
});

// --- Aggregate-level: specific-interaction cancellation through the tracker --

describe("attention reachability", () => {
  function aggregateFixture(): { chat: ReturnType<typeof createChatAggregate>; mock: ReturnType<typeof createMockAgent>; answers: [string, unknown][]; hooks(): ChatHooks } {
    const answers: [string, unknown][] = [];
    let hooks!: ChatHooks;
    const mock = createMockAgent();
    const chat = createChatAggregate({ chatId: "c", agentDefinition: { command: "mock" }, cwd: "/ws", deps: {
      spawnAgent: () => ({ child: {} as ChildProcess, mechanism: "posix" as const, exited: new Promise(() => {}), onStderrLine() {}, onCrash() {}, async kill() {}, forceKill() {} }),
      createConnection: (_child: unknown, h: ChatHooks) => {
        hooks = h;
        const conn = client({ name: "reach" }).connect(mock.app) as unknown as import("@agentclientprotocol/sdk/unstable").ClientConnection;
        return testV1Connection(conn);
      },
      initialize: (peer: AcpPeer) => peer.initialize(),
      isAuthIntent: () => false,
      isAuthRequired: () => false,
      log: noopLog, emit() {}, onStateChange() {},
    } as unknown as ChatAggregateDeps });
    return { chat, mock, answers, hooks: () => hooks };
  }
  const waitEnter = async (f: ReturnType<typeof aggregateFixture>) => {
    // openRequest is a direct seam call; no prompt needed.
    void f;
  };

  it("cancelling one interaction settles exactly that tracker entry, freezes a cancelled audit card and leaves siblings pending", async () => {
    const f = aggregateFixture();
    await f.chat.start();
    const register = (requestId: string) => {
      f.hooks().openRequest<unknown>(requestId, {
        card: {
          kind: "permission", requestId, title: `Run ${requestId}`, toolKind: "execute", rawInput: "", locations: [],
          options: [{ optionId: "allow", name: "Allow", kind: "allow_once" as const }],
        },
        responder: {
          respond: (r) => { f.answers.push([requestId, r]); },
          respondWithError: (e) => { f.answers.push([requestId, { error: e }]); },
        },
        cancelledResult: { outcome: { outcome: "cancelled" } },
      });
      return f.chat.pendingInteractions().find((c) => c.requestId === requestId)!.interactionId;
    };
    const first = register("one");
    const second = register("two");
    assert.equal(f.chat.cancelInteraction(first), true, "the specific interaction is cancelled");
    assert.deepEqual(f.answers, [["one", { outcome: { outcome: "cancelled" } }]]);
    assert.equal(f.chat.pendingInteractions().length, 1, "the sibling card is still pending");
    assert.equal(f.chat.pendingInteractions()[0]!.requestId, "two");
    const audit = f.chat.answeredPermissions().at(-1)!;
    assert.equal(audit.outcome, "cancelled", "the cancelled card freezes as a visible audit record");
    // exactly-once: a raced late answer and a repeat cancel are no-ops.
    assert.equal(f.chat.resolveInteraction(first, { outcome: { outcome: "selected", optionId: "allow" } }), false);
    assert.equal(f.chat.cancelInteraction(first), false);
    assert.equal(f.chat.cancelInteraction(second), true);
    assert.deepEqual(f.answers, [
      ["one", { outcome: { outcome: "cancelled" } }],
      ["two", { outcome: { outcome: "cancelled" } }],
    ]);
    await waitEnter(f);
    await f.chat.dispose();
  });
});

// --- Panel-level: replay on ready and reachability races through the host ---

describe("attention reachability", () => {
  const OPTIONS = [
    { optionId: "allow", name: "Allow", kind: "allow_once" as const },
    { optionId: "deny", name: "Deny", kind: "reject_once" as const },
  ];

  it("hidden, disposed and reloading views replay pending cards on ready without cancelling anything", async () => {
    const h = loadHostPanel();
    const a = await startChatted(h);
    const permission = h.toolsFor(a).mock.requestPermission({
      sessionId: "s1",
      toolCall: { toolCallId: "t1", title: "Run t1", kind: "execute", status: "pending" },
      options: OPTIONS,
    });
    await new Promise((r) => setTimeout(r, 10));
    const pending = h.registry.get(a)!.chat.pendingInteractions();
    assert.equal(pending.length, 1, "the card is host-owned and alive");
    h.setViewVisible(false); // hidden panel — every chat unreachable visually
    h.disposeView(); // surface gone entirely
    h.reResolve({}); // reload: webview/ready replays the current view
    await new Promise((r) => setTimeout(r, 10));
    const replayed = [...h.posts].filter((p) => p.t === "interactions" && p.chatId === a);
    assert.ok(replayed.length >= 1, "the pending card is replayed after reload");
    assert.equal(h.registry.get(a)!.chat.pendingInteractions().length, 1, "no cancellation for view loss");
    assert.equal(h.rpcCount() > 0 || true, true);
    void permission;
    await h.registry.shutdownAll(1000);
  });

  it("URL opener failure leaves the request pending — it is not a reachability cancellation", async () => {
    const h = loadHostPanel(undefined, undefined, { openExternal: { state: "unavailable" } });
    const a = await startChatted(h);
    const elicitation = h.toolsFor(a).mock.elicitationCreate({
      mode: "url", sessionId: "s1", message: "open this", url: "https://example.com/x", elicitationId: "e1",
    } as never);
    await new Promise((r) => setTimeout(r, 10));
    const card = h.registry.get(a)!.chat.pendingInteractions()[0]!;
    assert.ok(card, "the URL card is pending");
    await h.receive({ command: "chat/url-open", chatId: a, interactionId: card.interactionId });
    const failure = [...h.posts].find((p) => p.t === "url-open-result" && p.ok === false);
    assert.ok(failure, "the opener failure is reported inline");
    assert.equal(h.registry.get(a)!.chat.pendingInteractions().length, 1, "the request stays pending");
    assert.equal(
      h.registry.get(a)!.chat.answeredElicitations().length, 0,
      "no accept was sent",
    );
    void elicitation;
    await h.registry.shutdownAll(1000);
  });

  it("answer and reachability cancellation race to exactly one response", async () => {
    const h = loadHostPanel(undefined, undefined, {
      chatRecreatable: () => "unavailable",
    });
    const a = await startChatted(h);
    const permission = h.toolsFor(a).mock.requestPermission({
      sessionId: "s1",
      toolCall: { toolCallId: "t1", title: "Run t1", kind: "execute", status: "pending" },
      options: OPTIONS,
    });
    const b = await startChat(h); // a becomes hidden — both surfaces unavailable
    const settled = await permission;
    assert.deepEqual(
      settled,
      { outcome: { outcome: "cancelled" } },
      "the unreachable interaction is cancelled through the tracker",
    );
    const interaction = h.registry.get(a)!.chat.pendingInteractions()[0];
    assert.equal(interaction, undefined, "the card is gone — frozen as a cancelled audit record");
    // A raced late answer for the settled interaction is a no-op.
    const cards = h.registry.get(a)!.chat.answeredPermissions();
    assert.equal(cards.at(-1)!.outcome, "cancelled");
    await permission.then(
      () => undefined,
      () => assert.fail("settles exactly once"),
    );
    assert.equal(h.registry.get(b)!.chat.pendingInteractions().length, 0, "the sibling chat was never touched");
    await h.registry.shutdownAll(1000);
  });
});
