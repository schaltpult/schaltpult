// 06.3-08 (§15.3 step 5, Task 3): the unified §10.1 launcher behind every New
// entry point and the AO-11 palette/card close-guard parity — driven through
// the shared host harness (real panel controller + real registry).

import assert from "node:assert/strict";
import { flushTwice, attachFiles, loadHostPanel, startChatted, startChat, activateChat, waitUntil, type HostHarness } from "./support/panelHostHarness.js";
import { overviewRenderer, textOf, type Element as FakeElement } from "./support/fakeDom.js";
import { DEFAULT_INACTIVITY_WARNING_SECONDS } from "../src/host/turnWatchdog.js";
import type { OverviewPermittedAction } from "../src/agentOverview/contract.js";
import { snapshotOf, workingCard } from "./support/overviewFixtures.js";
import { validateOverviewIntent } from "../src/agentOverview/overviewIntentValidator.js";
import { BROWSER_ROOTS_ACTIONS } from "../src/agentOverview/rootsProjection.js";
import { createRootsPresentation } from "../src/server/rootsPresentation.js";
import { manualPorts } from "./support/manualTimer.js";
import { createChatApplication } from "../src/application/chatApplication.js";
import { fakeChat } from "./support/fakeChat.js";
import { hostDepsStub, registryStub } from "./support/panelStubs.js";
import { noopLog } from "../src/util/log.js";
import type { TurnState } from "../src/domain/turn.js";

type PanelHandle = HostHarness["panel"];

function lastView(h: HostHarness, view: string): Record<string, unknown> | undefined {
  return [...h.posts].reverse().find((p) => p.t === "view" && p.view === view);
}
// 52-04 (HEALTH-02): the browser's per-root action hints. The channel injects
// the narrowing callback; the presentation stays a pure consumer of facts.
describe("browser per-root action hints (52-04, HEALTH-02)", () => {
  type FakeRoot = { chatId: string; turn: TurnState };

  function browserRuntime(roots: readonly FakeRoot[]): Parameters<typeof createRootsPresentation>[0]["runtime"] {
    const entries = new Map(roots.map(root => [root.chatId, {
      chatId: root.chatId,
      agentName: "demo-agent",
      cwd: "/w",
      chat: fakeChat({
        state: () => ({
          background: [],
          lifecycle: { phase: "ready" },
          turn: root.turn,
          binding: { state: "established", sessionId: `s-${root.chatId}`, intent: { kind: "first-send" } },
          sendNowOffered: false,
          sendNowDefault: false,
          turnIdentity: root.turn.phase === "idle"
            ? { status: "absent" }
            : { status: "active", generation: 1, turnToken: 1 },
        }),
        queuedProjection: () => ({ count: 0, items: [] }),
        pendingInteractions: () => [],
        connectionIdentity: () => undefined,
        sessionTitle: () => undefined,
      }),
    }]));
    const registry = registryStub({
      get: id => entries.get(id),
      all: () => [...entries.values()],
    });
    const application = createChatApplication({
      registry,
      catalog: () => [],
      consent: { has: () => true },
      resolveCwd: async () => ({ dir: "/w" }),
      createHostDeps: () => hostDepsStub(),
      log: noopLog,
    });
    return {
      application: () => application,
      titles: () => ({ titleOf: () => undefined, setTitle: () => {} }),
    };
  }

  it("applies the per-root narrowing ahead of the injected set and browser default", () => {
    const presentation = createRootsPresentation({
      runtime: browserRuntime([
        { chatId: "running", turn: { phase: "running" } },
        { chatId: "waiting", turn: { phase: "waiting", pending: 1 } },
      ]),
      permittedActions: ["rename"],
      permittedActionsFor: (root) => {
        const actions: OverviewPermittedAction[] = ["rename", "stop-and-close", "new-with-agent"];
        if (root.turn.phase === "running" || root.turn.phase === "waiting" || root.turn.phase === "cancelRequested") {
          actions.push("cancel-turn");
        }
        if (root.chatId === "running") actions.push("restart-request");
        return actions;
      },
    });
    const cards = presentation.snapshot()!.cards;
    assert.deepEqual(
      cards.find(card => card.chatId === "running")!.permittedActions,
      ["rename", "stop-and-close", "new-with-agent", "cancel-turn", "restart-request"],
    );
    assert.deepEqual(
      cards.find(card => card.chatId === "waiting")!.permittedActions,
      ["rename", "stop-and-close", "new-with-agent", "cancel-turn"],
      "waiting can cancel but is not restart-eligible",
    );
  });

  it("falls back to the injected set, then to the browser default", () => {
    const roots: FakeRoot[] = [{ chatId: "one", turn: { phase: "idle" } }];
    const injected = createRootsPresentation({ runtime: browserRuntime(roots), permittedActions: ["rename"] });
    assert.deepEqual(injected.snapshot()!.cards[0].permittedActions, ["rename"]);
    const fallback = createRootsPresentation({ runtime: browserRuntime(roots) });
    assert.deepEqual(fallback.snapshot()!.cards[0].permittedActions, BROWSER_ROOTS_ACTIONS);
  });
});
