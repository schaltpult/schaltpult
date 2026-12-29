import { createProjectFacts } from "../src/application/projectFacts.js";
// 06.3-05 Task 1 (§16.2 group 2): host coordinator races/selection/unread/
// neighbor/draft-preservation/publication tests. All against the factory
// seam with injected registry/chatService/display-store fakes — no webview.

import assert from "node:assert/strict";
import type { ChatRegistry } from "../src/chat/chatRegistry.js";
import { createChatOpRouter, createChatRegistry } from "../src/chat/chatRegistry.js";
import type { LifecycleState } from "../src/connection/lifecycle.js";
import { provisionalBinding } from "../src/connection/sessionBinding.js";
import { createOverviewCoordinator } from "../src/agentOverview/coordinator.js";
import { noopLog } from "../src/util/log.js";
import {
  chatOf,
  createHostHarness,
  makeFakeChat as makeChat,
  makeFakeChatService as makeChatService,
  makeFakeRegistry as makeRegistry,
  treeRowOf,
  type FakeChat,
  type FakeInteraction,
  type TreeRowIn,
} from "./support/overviewCoordinatorFakes.js";


type Harness = ReturnType<typeof createHostHarness>;
const harness = createHostHarness;

const statePayload = (over: Partial<{ lifecycle: LifecycleState["phase"]; turn: TurnState["phase"]; creatingSession: boolean }> = {}) => ({
  lifecycle: { phase: over.lifecycle ?? "ready" } as LifecycleState,
  turn: { phase: over.turn ?? "idle" } as TurnState,
  binding: provisionalBinding(),
  creatingSession: over.creatingSession ?? false,
  turnIdentity: { status: "absent" } as TurnIdentity,
});

const env = (chatId: string, rev: number, itemId: string) =>
  ({ chatId, rev, op: { kind: "append", item: { id: itemId } } }) as never;

import { createExpansionState as createExpansionStateForTest } from "../src/agentOverview/expansion.js";
import { createIdleGroupExpansionState as createIdleGroupExpansionStateForTest } from "../src/agentOverview/expansion.js";
import type { TurnIdentity, TurnState } from "../src/domain/turn.js";

// --- 06.3-07 (§15.3 step 4): routing/capture race group ----------------------
// The Chat webview is modelled as a capture-port dependency (§11.3 seam):
// tests simulate live, absent, and late-reply renderers through it.

/** The 06.3-07 activation surface (cast until Task 2 lands the types). */
type RoutedCoordinator = {
  activate(chatId: string, origin?: string): number | false;
  acceptCapture(reply: unknown): boolean;
  completeActivation(chatId: string): number | false;
};
const routed = (h: Harness): RoutedCoordinator => h.coordinator as unknown as RoutedCoordinator;

const captureReply = (over: Record<string, unknown>): unknown => ({
  t: "chat-capture",
  chatId: "x",
  navigationGeneration: -1,
  ...over,
});

// 21-05 (ATTN-05): nextInput consumes the RequestOwner traversal — root-own
// first, then descendants pre-order, round-robin across owner shapes.
describe("agentOverviewCoordinator nextInput over pendingOwners (21-05, ATTN-05)", () => {
  type OwnerChat = FakeChat & {
    tree: TreeRowIn[] | undefined;
    pending: FakeInteraction[];
  };
  function chatWith(opts: { pending?: FakeInteraction[]; tree?: TreeRowIn[] }): OwnerChat {
    const chat = makeChat() as OwnerChat;
    chat.pending = opts.pending ?? [];
    chat.tree = opts.tree ?? [];
    return chat;
  }
  function register(h: Harness, chat: FakeChat): string {
    const { chatId } = h.registry.register("demo-agent", chat);
    h.seams.set(chatId, h.service.attached[0].makeView(chatId, "demo-agent", "/w"));
    return chatId;
  }

  it("root-own request first, then descendants pre-order; a descendant-only pending owner opens the CHILD transcript", () => {
    const h = harness();
    const rootChat = chatWith({
      pending: [{ interactionId: "p1", kind: "permission" }],
      tree: [
        { childId: "c1", parentSessionId: "root", announcementOrder: 1, needsInput: true },
        { childId: "c2", parentSessionId: "root", announcementOrder: 2, needsInput: true },
      ],
    });
    register(h, rootChat);
    // First visit: the ROOT's own request.
    assert.equal(h.coordinator.nextInput(), h.coordinator.currentChatId());
    assert.equal(h.coordinator.currentChildId(), undefined, "root-own request opens the root");
    // Second: the first descendant pre-order (c1) — the CHILD target.
    assert.equal(h.coordinator.nextInput(), h.coordinator.currentChatId());
    assert.equal(h.coordinator.currentChildId(), "c1", "the c1 child transcript opens");
    // Third: c2; then wraps back to the root's own request.
    h.coordinator.nextInput();
    assert.equal(h.coordinator.currentChildId(), "c2");
    h.coordinator.nextInput();
    assert.equal(h.coordinator.currentChildId(), undefined, "wraps to the root owner");
    assert.deepEqual(h.activations.at(-1), { t: "chat", chatId: h.coordinator.currentChatId()!, generation: h.coordinator.navigationGeneration() });
  });

  it("walks descendants in nested pre-order rather than flat row order (native/browser parity)", () => {
    const h = harness();
    const chat = chatWith({
      tree: [
        { childId: "a", parentSessionId: "root", announcementOrder: 1, needsInput: true },
        { childId: "b", parentSessionId: "root", announcementOrder: 2, needsInput: true },
        { childId: "c", parentSessionId: "a-s", announcementOrder: 3, ancestorIds: ["a"], depth: 2, needsInput: true },
      ],
    });
    register(h, chat);
    h.coordinator.nextInput();
    assert.equal(h.coordinator.currentChildId(), "a");
    h.coordinator.nextInput();
    assert.equal(h.coordinator.currentChildId(), "c", "a's child follows its parent before the next root child");
    h.coordinator.nextInput();
    assert.equal(h.coordinator.currentChildId(), "b");
  });

  it("round-robin continuity across owner shapes: a settled child drops out and the cycle continues after the last visited", () => {
    const h = harness();
    const chat = chatWith({
      tree: [
        { childId: "c1", parentSessionId: "root", announcementOrder: 1, needsInput: true },
        { childId: "c2", parentSessionId: "root", announcementOrder: 2, needsInput: true },
      ],
    });
    register(h, chat);
    h.coordinator.nextInput(); // → c1
    assert.equal(h.coordinator.currentChildId(), "c1");
    // c1 settles: the traversal continues from the LAST VISITED owner.
    chat.tree = chat.tree!.map((r) => r.childId === "c1" ? { ...r, needsInput: false } : r);
    h.coordinator.nextInput();
    assert.equal(h.coordinator.currentChildId(), "c2", "the settled owner dropped; the next pending owner follows");
    // c2 settles too: no owner remains → false (command disabled at zero).
    chat.tree = chat.tree!.map((r) => ({ ...r, needsInput: false }));
    assert.equal(h.coordinator.nextInput(), false, "zero pending owners → no target");
  });
});

