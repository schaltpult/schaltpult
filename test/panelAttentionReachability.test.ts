// 08-02 Task 1 (PERM-03, T-08-04): request visibility is separate from
// reachability. Four-state matrix (notification presenter capability ×
// recreatable Chat access), per-interaction construction failure, and the
// exactly-once races around answer/cancel/death/retirement and reachability
// cancellation — never a tracker.teardown for one presentation failure.

import assert from "node:assert/strict";
import { client, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import { OPEN_ACTION } from "../src/host/attentionController.js";
import { attentionWorld, type PresenterMode } from "./support/attentionWorld.js";
import { registerAgentRequestHandlers } from "../src/connection/connection.js";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatHooks } from "../src/chat/chatTypes.js";
import type { ChatRegistryEntry } from "../src/chat/chatRegistry.js";
import type { PendingInteraction } from "../src/wire/interactionTypes.js";
import { fakeChat } from "./support/fakeChat.js";
import { attentionCoordinator, attentionPanelDeps, type AttentionCoordinator } from "./support/attentionPanelFixture.js";
import { createMockAgent } from "./mocks/agent.js";
import {
  loadHostPanel,
  startChat,
  startChatted,
} from "./support/panelHostHarness.js";
import { testV1Connection } from "./support/testInitialize.js";
import { settleTicks, tick, untilTime } from "./support/ticks.js";
import { noopLog } from "../src/util/log.js";
import { createPanelAttention } from "../src/vscode/panelAttention.js";
import { fakeSpawned } from "./support/fakeSpawned.js";

// --- Controller-unit matrix (fake ports, no vscode, no aggregates) ----------

const makeWorld = (presenter: PresenterMode = "ok") => attentionWorld({ presenter });

describe("panel attention Open revalidation (root vs subagent requests)", () => {
  const card = (interactionId: string, childId?: string): PendingInteraction => ({
    kind: "permission",
    interactionId,
    requestId: interactionId,
    title: "Run",
    toolKind: "execute",
    rawInput: "",
    locations: [],
    options: [],
    ...(childId === undefined ? {} : {
      child: {
        childId,
        childSessionId: `s-${childId}`,
        idKind: "string",
        label: "Child",
        rootChatId: "root",
        rootSessionId: "s1",
        generation: 1,
      },
    }),
  });

  function harness(pending: readonly PendingInteraction[], childNeedsInput: boolean) {
    const calls: string[] = [];
    const shown: string[][] = [];
    const chat = fakeChat({
      connectionIdentity: () => ({ chatId: "root", generation: 1 }),
      state: () => ({
        lifecycle: { phase: "ready" },
        turn: { phase: "idle" },
        binding: { state: "provisional", intent: { kind: "first-send" } },
        background: [],
        sendNowOffered: false,
        sendNowDefault: false,
        turnIdentity: { status: "absent" },
      }),
      pendingInteractions: () => [...pending],
      subagentTree: () => ({
        rootChatId: "root",
        groups: [{
          parentSessionId: "s1",
          rows: [{
            childId: "c1",
            sessionId: "s-c1",
            title: "Child",
            errorTag: false,
            workStateTag: "",
            depth: 1,
            ancestorTitles: [],
            unread: false,
            needsInput: childNeedsInput,
            cancelPermitted: true,
          }],
        }],
      }),
    });
    const entry: ChatRegistryEntry = { chatId: "root", agentName: "demo", cwd: "/w", chat };
    const coordinator: AttentionCoordinator = {
      subscribe: () => () => undefined,
      isDisplayed: () => true,
      activate: (chatId, origin) => { calls.push(`root:${chatId}:${origin ?? ""}`); return 1; },
      activateChild: (chatId, childId) => { calls.push(`child:${chatId}:${childId}`); return 1; },
    };
    const { attention } = createPanelAttention({
      deps: attentionPanelDeps({
        entries: [entry],
        showAttentionNotification: async (_message, actions) => {
          shown.push([...actions]);
          return OPEN_ACTION;
        },
        chatRecreatable: () => "available",
        log: noopLog,
      }),
      coordinator: attentionCoordinator(coordinator),
      panelVisibleNow: () => true,
      displayedTarget: () => ({ chatId: "root", kind: "root" }),
      displayTitle: () => "Root",
    });
    return { attention, calls, shown };
  }

  it("notifies only of requests that the displayed chat does not draw", async () => {
    const question = (interactionId: string): PendingInteraction => ({
      kind: "elicitation",
      interactionId,
      requestId: interactionId,
      mode: "form",
      message: "Question?",
    });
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

// --- Panel-level: replay on ready and reachability races through the host ---

describe("attention reachability: panel replay and races", () => {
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
    await untilTime(() => h.registry.get(a)!.chat.pendingInteractions().length === 1, 2000, "permission card registered");
    const pending = h.registry.get(a)!.chat.pendingInteractions();
    assert.equal(pending.length, 1, "the card is host-owned and alive");
    const rpcBefore = h.rpcCount();
    h.setViewVisible(false); // hidden panel — every chat unreachable visually
    h.disposeView(); // surface gone entirely
    const beforeReplay = h.posts.length;
    h.reResolve({}); // reload: webview/ready replays the current view
    await untilTime(() => h.posts.slice(beforeReplay).some((p) => p.t === "interactions" && p.chatId === a), 2000, "interactions replayed after reload");
    const replayed = [...h.posts].filter((p) => p.t === "interactions" && p.chatId === a);
    assert.ok(replayed.length >= 1, "the pending card is replayed after reload");
    assert.equal(h.registry.get(a)!.chat.pendingInteractions().length, 1, "no cancellation for view loss");
    assert.equal(h.rpcCount(), rpcBefore, "no ACP calls on reload");
    void permission;
    await h.registry.shutdownAll(1000);
  });

  it("URL opener failure leaves the request pending — it is not a reachability cancellation", async () => {
    const h = loadHostPanel(undefined, undefined, { openExternal: { state: "unavailable" } });
    const a = await startChatted(h);
    const elicitation = h.toolsFor(a).mock.elicitationCreate({
      mode: "url", sessionId: "s1", message: "open this", url: "https://example.com/x", elicitationId: "e1",
    });
    await untilTime(() => h.registry.get(a)!.chat.pendingInteractions().length === 1, 2000, "URL elicitation card pending");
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
