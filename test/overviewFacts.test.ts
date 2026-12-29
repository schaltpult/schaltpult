// P08: one builder for the overview root facts and attention inputs —
// descendant nesting/order, root attention projection and shared root facts.

import assert from "node:assert/strict";
import { descendantAttentionFromRows, type DescendantAttentionRow } from "../src/agentOverview/childRows.js";
import { projectionInputOf, rootFactsFrom } from "../src/agentOverview/rootFacts.js";
import { rootAttentionInputOf } from "../src/agentOverview/rootsProjection.js";
import { pendingOwners } from "../src/subagents/attention.js";
import { provisionalBinding } from "../src/connection/sessionBinding.js";
import type { ChatRegistryEntry } from "../src/chat/chatRegistry.js";
import type { PendingInteraction } from "../src/wire/interactionTypes.js";

function fakeEntry(options: {
  state?: Record<string, unknown>;
  queued?: number;
  scheduled?: number;
  pending?: readonly PendingInteraction[];
} = {}): ChatRegistryEntry {
  const chat = {
    state: () => ({
      lifecycle: { phase: "ready" },
      turn: { phase: "idle" },
      binding: provisionalBinding(),
      background: [],
      ...options.state,
    }),
    queuedProjection: () => ({
      count: options.queued ?? 0,
      items: Array.from({ length: options.scheduled ?? 0 }, (_, i) => ({
        id: `scheduled-${i}`,
        preview: "later",
        attachments: 0,
        state: "scheduled",
        sendAt: 1,
      })),
    }),
    pendingInteractions: () => options.pending ?? [],
  };
  return { chatId: "chat-1", agentName: "demo-agent", cwd: "/work", chat: chat as unknown as ChatRegistryEntry["chat"] };
}

const row = (childId: string, extra: Partial<DescendantAttentionRow> = {}): DescendantAttentionRow => ({
  childId,
  needsInput: false,
  unread: false,
  ancestorIds: [],
  ...extra,
});

describe("overview facts builders", () => {
  it("nests descendant attention pre-order and drops synthesized idle-group rows", () => {
    const rows: DescendantAttentionRow[] = [
      row("a", { needsInput: true }),
      row("b", { needsInput: true, unread: true }),
      row("c", { ancestorIds: ["a"], needsInput: true }),
      { childId: "ig:root", needsInput: false, unread: false, idleGroup: { groupId: "ig:root", count: 1 } },
    ];
    const descendants = descendantAttentionFromRows(rows);
    assert.deepEqual(descendants, [
      {
        childId: "a",
        pendingRequests: 1,
        unread: false,
        children: [{ childId: "c", pendingRequests: 1, unread: false }],
      },
      { childId: "b", pendingRequests: 1, unread: true },
    ]);
    // Pre-order: a, its child c, then b — not the flat row order a, b, c.
    assert.deepEqual(
      pendingOwners({
        chatId: "root",
        generation: 1,
        ownPrimary: "ready",
        ownPendingRequests: 0,
        ownUnread: false,
        descendants,
      }),
      [
        { chatId: "root", childId: "a" },
        { chatId: "root", childId: "c" },
        { chatId: "root", childId: "b" },
      ],
    );
  });

  it("projectionInputOf fills the explicit provisional binding and keeps live flags", () => {
    assert.deepEqual(
      projectionInputOf({
        lifecycle: { phase: "ready" },
        turn: { phase: "idle" },
        creatingSession: true,
        stopping: false,
        pendingRequests: [],
      }).binding,
      provisionalBinding(),
    );
    const established = { state: "established" as const, sessionId: "s1", intent: { kind: "first-send" as const } };
    const input = projectionInputOf({
      lifecycle: { phase: "ready" },
      turn: { phase: "idle" },
      binding: established,
      creatingSession: false,
      stopping: true,
      pendingRequests: [],
    });
    assert.equal(input.binding, established);
    assert.equal(input.stopping, true);
  });

  it("rootAttentionInputOf derives the root primary and counts only unsettled requests", () => {
    const base = {
      chatId: "root",
      lifecycle: { phase: "ready" as const },
      turn: { phase: "idle" as const },
      binding: provisionalBinding(),
      pendingRequests: [{ kind: "permission" as const }, { kind: "permission" as const, settled: true as const }],
      unread: true,
    };
    assert.deepEqual(
      rootAttentionInputOf(base, { generation: 4, creatingSession: true, stopping: false }),
      {
        chatId: "root",
        generation: 4,
        ownPrimary: "creating-session",
        ownPendingRequests: 1,
        ownUnread: true,
        descendants: [],
      },
    );
    const overridden = rootAttentionInputOf(base, {
      generation: 4,
      creatingSession: true,
      stopping: false,
      ownPrimary: "ready",
      ownPendingRequests: 2,
    });
    assert.equal(overridden.ownPrimary, "ready");
    assert.equal(overridden.ownPendingRequests, 2);
  });

  it("rootFactsFrom assembles the shared facts from hooks and omits host transients", () => {
    const entry = fakeEntry({
      state: { sessionId: "s1", lastActivityAt: 42 },
      queued: 2,
      scheduled: 1,
      pending: [{ kind: "permission" } as PendingInteraction],
    });
    const facts = rootFactsFrom(entry, {
      userTitle: "Mine",
      sessionTitle: "Agent's",
      ordinal: 3,
      pendingInteractions: [{ kind: "permission" } as PendingInteraction],
    }, {
      displayName: "Demo Agent",
      creatingSession: true,
      pinned: true,
      historicalTitle: "Old",
      health: {
        state: "possibly-stalled",
        thresholdSeconds: 60,
        secondsSinceProgress: 61,
        dismissed: false,
        generation: 1,
        turnToken: 2,
      },
    });
    assert.deepEqual(facts, {
      chatId: "chat-1",
      agentName: "demo-agent",
      agentDisplayName: "Demo Agent",
      cwd: "/work",
      lifecycle: { phase: "ready" },
      turn: { phase: "idle" },
      binding: provisionalBinding(),
      creatingSession: true,
      pendingRequests: [{ kind: "permission" }],
      userTitle: "Mine",
      sessionTitle: "Agent's",
      historicalTitle: "Old",
      pinned: true,
      ordinal: 3,
      queued: 2,
      scheduled: 1,
      background: 0,
      health: {
        state: "possibly-stalled",
        thresholdSeconds: 60,
        secondsSinceProgress: 61,
        dismissed: false,
        generation: 1,
        turnToken: 2,
      },
      lastActivityAt: 42,
      sessionId: "s1",
    });
    assert.equal("stopping" in facts, false);
    assert.equal("unread" in facts, false);
    assert.equal("hasDraft" in facts, false);
  });
});
