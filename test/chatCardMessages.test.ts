// Messages refactor 4D: the real aggregate raises the stalled warning and the
// recovery headline through the host's message port. Real aggregate, the v1 mock
// agent, a watchdog double the test drives directly, and the real MessageCenter
// behind the port (the dismissal store is in memory).
import assert from "node:assert/strict";
import type { PromptResponse } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { OutEnvelope } from "../src/chat/chatTypes.js";
import { CARD_RECOVERY, CARD_STALLED, recoveryCardKey, stalledKey } from "../src/messages/cardMessages.js";
import { chatMessagePort } from "../src/messages/chatPort.js";
import { createMemoryDismissalStore } from "./support/memoryDismissals.js";
import { createMessageCenter } from "../src/messages/messageCenter.js";
import type { MessageFrame } from "../src/messages/messageCenter.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import type { TurnHealth, TurnWatchdog } from "../src/host/turnWatchdog.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { isAuthRequired } from "../src/util/errors.js";
import { createMockAgent } from "./mocks/agent.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { settle, until } from "./support/ticks.js";
import { noopLog } from "../src/util/log.js";

function inertWatchdog(): TurnWatchdog {
  return {
    configure: () => {},
    turnState: () => {},
    progress: () => {},
    descendantWait: () => {},
    settle: () => {},
    retire: () => {},
    health: () => ({ state: "healthy" }),
    dispose: () => {},
  } as unknown as TurnWatchdog;
}

function fixture(mock = createMockAgent()) {
  const frames: MessageFrame[] = [];
  const dismissals = createMemoryDismissalStore();
  const center = createMessageCenter({ now: () => Date.now(), dismissals, publish: (frame) => frames.push(frame) });
  const events: string[] = [];
  let publish!: (health: TurnHealth) => void;
  const definition: AgentDefinition = { command: "mock", args: [], displayName: "Claude Code" };
  const chat = createChatAggregate({
    agentDefinition: definition,
    cwd: "/ws",
    chatId: "chat-card",
    deps: {
      spawnAgent: () => fakeSpawned(),
      createConnection: connectMockAgent(mock),
      initialize: (peer: AcpPeer) => peer.initialize(),
      isAuthIntent: isAuthRequired,
      isAuthRequired,
      log: noopLog,
      messages: chatMessagePort(center),
      createWatchdog: ({ onHealthChange }) => { publish = onHealthChange; return inertWatchdog(); },
      onTurnHealth: (health) => events.push(`health:${health.state}`),
      onHealthDismissal: (dismissed) => events.push(`dismissed:${dismissed}`),
      emit: (_envelope: OutEnvelope) => {},
      onStateChange: () => {},
    },
  });
  return { chat, center, frames, dismissals, events, stall: (seconds: number) => publish({ state: "possibly-stalled", thresholdSeconds: 120, secondsSinceProgress: seconds }), healthy: () => publish({ state: "healthy" }) };
}

const KEY = stalledKey("chat-card");

describe("aggregate card messages (4D)", () => {
  describe("stalled warning", () => {
    async function running(f: ReturnType<typeof fixture>, finish?: (resolve: (response: PromptResponse) => void) => void): Promise<void> {
      void finish;
      await f.chat.start();
      void f.chat.prompt("hold").catch(() => {});
      await until(() => f.chat.state().turn.phase === "running", "a running turn");
    }
    const hold = () => createMockAgent({ prompt: () => new Promise<PromptResponse>(() => {}) });

    it("raises a sticky dismissible chat message with the approved copy, an episode and a Go to anchor", async () => {
      const f = fixture(hold());
      await running(f);
      f.stall(450);
      const message = f.center.get(KEY)!;
      assert.equal(message.code, "turn.stalled");
      assert.equal(message.text, "No agent activity for 450s (inactivity warning after 120s). The agent may still be working — this is not proof of a problem.");
      assert.equal(message.lifetime, "sticky");
      assert.equal(message.severity, "warning");
      assert.equal(message.dismissible, true);
      assert.deepEqual(message.scope, { kind: "chat", chatId: "chat-card" });
      assert.deepEqual(message.anchor, { kind: "card", cardId: CARD_STALLED });
      assert.equal(typeof message.episode, "number");
      assert.equal(message.silent, undefined, "the first sentence of an episode is announced");
      await f.chat.dispose();
    });

    it("refreshes the sentence in place without announcing it again, and ends with the stall", async () => {
      const f = fixture(hold());
      await running(f);
      f.stall(450);
      const first = f.center.get(KEY)!;
      f.stall(450);
      assert.equal(f.frames.filter((frame) => frame.t === "message/set").length, 1, "the same sentence again publishes nothing");
      f.stall(460);
      const refreshed = f.center.get(KEY)!;
      assert.match(refreshed.text, /^No agent activity for 460s/);
      assert.equal(refreshed.silent, true);
      assert.equal(refreshed.episode, first.episode);
      assert.equal(refreshed.count, undefined);
      f.healthy();
      assert.equal(f.center.get(KEY), undefined);
      assert.deepEqual(f.frames.at(-1), { t: "message/clear", key: KEY });
      await f.chat.dispose();
    });

    it("the chat/dismiss-health route marks the episode dismissed in the center and keeps it dismissed", async () => {
      const f = fixture(hold());
      await running(f);
      f.stall(450);
      const episode = f.center.get(KEY)!.episode!;
      assert.equal(f.chat.dismissHealth(), "dismissed");
      assert.equal(f.center.get(KEY), undefined);
      assert.equal(f.dismissals.has(KEY, episode), true, "the episode is saved as dismissed");
      f.stall(500);
      assert.equal(f.center.get(KEY), undefined, "a refreshed count does not bring a dismissed warning back");
      f.healthy();
      // A later stall of the same turn is a new episode and shows again.
      f.stall(130);
      const next = f.center.get(KEY)!;
      assert.ok(next.episode! > episode);
      await f.chat.dispose();
    });

    it("the message/dismiss route marks the same episode dismissed on the chat, so the card goes too", async () => {
      const f = fixture(hold());
      await running(f);
      f.stall(450);
      const message = f.center.get(KEY)!;
      assert.equal(f.center.dismiss(KEY, message.episode), true);
      assert.equal(f.chat.healthDismissed(), true);
      assert.deepEqual(f.events.filter((e) => e.startsWith("dismissed")), ["dismissed:true"], "the card is told once");
      assert.equal(f.center.get(KEY), undefined);
      assert.equal(f.dismissals.has(KEY, message.episode!), true);
      f.stall(520);
      assert.equal(f.center.get(KEY), undefined);
      await f.chat.dispose();
    });

    it("a stale or healthy dismissal changes nothing", async () => {
      const f = fixture(hold());
      await running(f);
      assert.equal(f.chat.dismissHealth(), "no-stall");
      f.stall(450);
      const identity = f.chat.state().turnIdentity;
      assert.equal(identity.status, "active");
      if (identity.status !== "active") return;
      assert.equal(f.chat.dismissHealth({ generation: identity.generation, turnToken: identity.turnToken + 1 }), "stale");
      assert.ok(f.center.get(KEY), "a stale route leaves the live warning alone");
      await f.chat.dispose();
    });

    it("settling the turn, and closing the chat, withdraw the warning", async () => {
      let finish!: (response: PromptResponse) => void;
      const f = fixture(createMockAgent({ prompt: () => new Promise<PromptResponse>((resolve) => { finish = resolve; }) }));
      await running(f);
      f.stall(450);
      assert.ok(f.center.get(KEY));
      finish({ stopReason: "end_turn" } as PromptResponse);
      await until(() => f.chat.state().turn.phase === "idle", "the settled turn");
      assert.equal(f.center.get(KEY), undefined);

      const g = fixture(hold());
      await running(g);
      g.stall(450);
      assert.ok(g.center.get(KEY));
      await g.chat.dispose();
      assert.equal(g.center.get(KEY), undefined);
    });

    it("numbers episodes from the clock, so a dismissal saved by an earlier run never hides a later stall", async () => {
      const a = fixture(hold());
      await running(a);
      a.stall(450);
      const old = a.center.get(KEY)!.episode!;
      a.chat.dismissHealth();
      await a.chat.dispose();
      // A fresh run (a new aggregate, turn tokens restart) with the saved dismissal store.
      const b = fixture(hold());
      for (const record of a.dismissals.records()) b.dismissals.add(record.key, record.episode, record.expiresAt);
      await running(b);
      // Runs are separate processes: the later run's stall begins at a later millisecond.
      for (const at = Date.now(); Date.now() === at;) { /* wait for the clock to move */ }
      b.stall(450);
      const shown = b.center.get(KEY);
      assert.ok(shown, "the new run's stall is shown");
      assert.notEqual(shown!.episode, old);
      await b.chat.dispose();
    });
  });

  describe("recovery headline", () => {
    it("is raised while the binding needs recovery and withdrawn when the chat is closed", async () => {
      const f = fixture();
      await assert.rejects(f.chat.loadExisting("s-gone"));
      const message = f.center.get(recoveryCardKey("chat-card"))!;
      assert.equal(message.code, "recovery.unsupported");
      assert.equal(message.text, "This agent cannot restore the previous session. Start a new session to continue with new agent context.");
      assert.equal(message.needsAction, true);
      assert.equal(message.lifetime, "sticky");
      assert.deepEqual(message.anchor, { kind: "card", cardId: CARD_RECOVERY });
      assert.deepEqual(f.center.snapshot({}).map((m) => m.key), [recoveryCardKey("chat-card")]);
      // The open failed and tore the connection down, but the chat stays with its card until it is closed.
      await f.chat.dispose();
      assert.equal(f.center.get(recoveryCardKey("chat-card")), undefined);
    });

    it("a provisional or established chat raises nothing", async () => {
      const f = fixture();
      await f.chat.start();
      assert.deepEqual(f.center.snapshot({}), []);
      assert.equal(f.frames.length, 0);
      await f.chat.dispose();
    });
  });
});
