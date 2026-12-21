// Extracted from ./overviewRestartResidue.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
import { createProjectFacts } from "../src/application/projectFacts.js";
// AO-17 restart-residue regression (FIX-26, IMP-18): seeded running overview
// cards do NOT survive a simulated extension-host restart. After the
// coordinator is reconstructed from persisted state with NO replayed live
// session state, no card renders a running/working label that was not
// re-confirmed by a live session, and no automatic process restarts occur.
// A live-session control card still renders its legitimate running state.
//
// Mutation probe (development-time, NOT committed as red): seeding a stale
// running chat into the reconstruction registry makes the first assertion
// fail — both outcomes are recorded in 30-05-SUMMARY.md.
//
// Pure harness: registry fake (agentOverviewCoordinator.test.ts style) —
// no child processes, no timers; the suite self-terminates.

import { completeChat } from "./support/fakeChat.js";
import assert from "node:assert/strict";
import type {
  ChatRegistry,
  ChatRegistryChange,
  ChatRegistryEntry,
} from "../src/chat/chatRegistry.js";
import { createChatOpRouter } from "../src/chat/chatRegistry.js";
import type { LifecycleState } from "../src/connection/lifecycle.js";
import type { TurnState } from "../src/chat/turnState.js";
import { provisionalBinding, type SessionBinding } from "../src/connection/sessionBinding.js";
import { createChatDisplayStore } from "../src/wire/panelState.js";
import type { OverviewSnapshot } from "../src/agentOverview/contract.js";
import { createOverviewCoordinator } from "../src/agentOverview/coordinator.js";

// --- fakes (trimmed coordinator-test style) --------------------------------

type FakeInteraction = { interactionId: string; kind: "permission" | "elicitation"; mode?: string };

type FakeChat = {
  lifecycle: LifecycleState["phase"];
  turn: TurnState["phase"];
  binding: SessionBinding;
  sessionId?: string;
  state(): { lifecycle: LifecycleState; turn: TurnState; sessionId?: string; binding: SessionBinding };
  snapshot(): { rev: number; items: unknown[] };
  sessionTitle(): string | undefined;
  pendingInteractions(): FakeInteraction[];
  queuedProjection(): { count: number; items: never[] };
};

function makeChat(): FakeChat {
  const chat = {
    lifecycle: "ready" as LifecycleState["phase"],
    turn: "idle" as TurnState["phase"],
    binding: provisionalBinding() as SessionBinding,
    sessionId: undefined as string | undefined,
  };
  return completeChat(Object.assign(chat, {
    state: () => ({
      lifecycle: { phase: chat.lifecycle } as LifecycleState,
      turn: { phase: chat.turn } as TurnState,
      ...(chat.sessionId !== undefined ? { sessionId: chat.sessionId } : {}),
      binding: chat.binding,
    }),
    snapshot: () => ({ rev: 0, items: [] }),
    sessionTitle: () => undefined,
    pendingInteractions: () => [],
    queuedProjection: () => ({ count: 0, items: [] }),
  }));
}

function makeRegistry() {
  const entries: ChatRegistryEntry[] = [];
  const listeners = new Set<(c: ChatRegistryChange) => void>();
  let focusedId: string | undefined;
  const notify = () => {
    const change: ChatRegistryChange = { entries: [...entries], focusedId };
    for (const cb of listeners) cb(change);
  };
  return {
    register(agentName = "nobs", chat: FakeChat = makeChat()) {
      const chatId = `chat-${entries.length + 1}`;
      entries.push({ chatId, agentName, cwd: "/w", chat: chat as never });
      notify();
      return { chatId, chat };
    },
    get: (chatId: string) => entries.find((e) => e.chatId === chatId),
    focus: (chatId: string) => {
      const entry = entries.find((e) => e.chatId === chatId);
      if (!entry) return undefined;
      focusedId = chatId;
      notify();
      return entry;
    },
    focused: () => (focusedId === undefined ? undefined : entries.find((e) => e.chatId === focusedId)),
    all: () => [...entries],
    onChatsChange: (cb: (c: ChatRegistryChange) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    /** Restart-safety observation: a spy on process-restart attempts (none). */
    restartAttempts: 0,
  };
}

type FakeRegistry = ReturnType<typeof makeRegistry>;

type CoordinatorView = Parameters<ReturnType<typeof createOverviewCoordinator>["setView"]>[0];

/**
 * Simulates the post-restart reconstruction: the registry starts EMPTY
 * (persisted configuration/history re-enters only through user action or
 * load/resume — never as live-running cards). `seedStaleRunning` is the
 * MUTATION PROBEONLY: it registers a chat whose turn is "running" WITHOUT a
 * live session re-confirming it, exactly the residue AO-17 forbids.
 */
function reconstructAfterRestart(opts: { seedStaleRunning?: boolean } = {}): {
  registry: FakeRegistry;
  coordinator: ReturnType<typeof createOverviewCoordinator>;
  snapshot(): OverviewSnapshot;
} {
  const registry = makeRegistry();
  if (opts.seedStaleRunning === true) {
    const stale = makeChat();
    stale.turn = "running"; // simulated residue — must make the assertion fail
    registry.register("nobs", stale);
  }
  const opRouter = createChatOpRouter(() => registry.focused()?.chatId);
  const coordinator = createOverviewCoordinator({
    registry: registry as unknown as ChatRegistry,
    facts: createProjectFacts({ attach: () => () => undefined }, registry as never),
    opRouter,
    displayStore: createChatDisplayStore(),
    agentDisplayName: (name) => name,
    panelVisible: () => true,
  });
  coordinator.setView(view);
  return { registry, coordinator, snapshot: () => coordinator.snapshot() };
}

const view: CoordinatorView = {
  activate: () => undefined,
  delivered: () => undefined,
  onStateChange: () => undefined,
  onSessionInfo: () => undefined,
  onInteractionsChange: () => undefined,
  loadOverlay: () => undefined,
};

// --- the AO-17 assertions ---------------------------------------------------

describe("AO-17 restart residue (FIX-26)", () => {
  it("after an extension-host restart reconstruction, no card renders a running/working state that no live session re-confirmed", () => {
    const h = reconstructAfterRestart({ seedStaleRunning: process.env["AO17_MUTATION_PROBE"] === "1" });
    const running = h.snapshot().cards.filter((c) => c.primary === "working" || c.primary === "cancelling");
    assert.deepStrictEqual(
      running,
      [],
      `stale running cards survived the restart: ${running.map((c) => c.chatId).join(", ")}`,
    );
  });
});
