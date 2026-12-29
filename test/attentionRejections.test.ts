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

// --- Construction failure at the wire seam (no resolver parked) -------------

describe("attention reachability: construction failure at the wire seam", () => {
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
      }).then((r) => { responses.push(["bad", r]); return r; });
      const good = agent.requestPermission({
        sessionId: "s1",
        toolCall: { toolCallId: "good", title: "Fine", kind: "execute" },
        options: [],
      }).then((r) => { responses.push(["good", r]); return r; });
      const badResult = await bad;
      assert.deepEqual(badResult, { outcome: { outcome: "cancelled" } }, "the broken card settles cancelled, never parks a resolver");
      await settleTicks();
      assert.deepEqual(responses.map(([id]) => id), ["bad"], "the sibling request stays pending — no blanket teardown");
      void good;
    } finally {
      connection.close();
    }
  });
});
