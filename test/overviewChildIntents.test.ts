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
// 21-02 (T-21-01): the three child-targeted overview intents — memberChatId +
// announced-child membership + childTargetOf shape + strict key allowlist,
// all BEFORE any host mutation. Forged payloads are inert.
describe("overview child intents (21-02 OVER-01/02, T-21-01)", () => {
  const state = {
    openChatIds: ["chat-1", "chat-2"],
    childIdsByChat: { "chat-1": ["c1", "c2"], "chat-2": ["c9"] } as Record<string, readonly string[]>,
  };
  const childCommands = ["overview/select-child", "overview/toggle-expand", "overview/child-cancel"] as const;

  it("accepts a member chat + announced child with the strict key set", () => {
    for (const command of childCommands) {
      assert.deepEqual(
        validateOverviewIntent({ command, chatId: "chat-1", childId: "c1" }, state),
        { accepted: true, intent: { command, chatId: "chat-1", childId: "c1" } },
        command,
      );
    }
  });

  it("rejects a childId belonging to ANOTHER root", () => {
    for (const command of childCommands) {
      assert.equal(
        validateOverviewIntent({ command, chatId: "chat-1", childId: "c9" }, state).accepted,
        false,
        `${command}: another root's child is not this chat's member`,
      );
    }
  });

  it("rejects an over-length childId (MAX_CHILD_ID_LENGTH shape bound)", () => {
    for (const command of childCommands) {
      assert.equal(
        validateOverviewIntent({ command, chatId: "chat-1", childId: "c".repeat(129) }, state).accepted,
        false,
        command,
      );
    }
  });

  it("rejects unexpected extra fields (restart-request-style strict allowlist)", () => {
    for (const command of childCommands) {
      assert.equal(
        validateOverviewIntent(
          { command, chatId: "chat-1", childId: "c1", method: "session/prompt", file: "/etc/passwd" },
          state,
        ).accepted,
        false,
        command,
      );
    }
  });

  it("still gates on memberChatId first — unknown chat rejects", () => {
    for (const command of childCommands) {
      assert.equal(
        validateOverviewIntent({ command, chatId: "chat-9", childId: "c1" }, state).accepted,
        false,
        command,
      );
    }
  });
});
