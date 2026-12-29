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

// --- Aggregate-level: specific-interaction cancellation through the tracker --

describe("attention reachability: aggregate-level cancellation", () => {
  function aggregateFixture(): { chat: ReturnType<typeof createChatAggregate>; mock: ReturnType<typeof createMockAgent>; answers: [string, unknown][]; hooks(): ChatHooks } {
    const answers: [string, unknown][] = [];
    let hooks!: ChatHooks;
    const mock = createMockAgent();
    const chat = createChatAggregate({ chatId: "c", agentDefinition: { command: "mock" }, cwd: "/ws", deps: {
      spawnAgent: () => fakeSpawned(),
      createConnection: (_child, h) => {
        hooks = h;
        const conn: ClientConnection = client({ name: "reach" }).connect(mock.app);
        return testV1Connection(conn);
      },
      initialize: (peer) => peer.initialize(),
      isAuthIntent: () => false,
      isAuthRequired: () => false,
      log: noopLog, emit() {}, onStateChange() {},
    } });
    return { chat, mock, answers, hooks: () => hooks };
  }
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
    await f.chat.dispose();
  });
});
