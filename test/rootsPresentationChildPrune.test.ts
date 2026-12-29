// 56-12 (SUB-16): pure roots-presentation read-model pruning for child unread.
// The roots presentation reads only facts.all and registry.get, so a structural
// runtime double isolates the read model from the server.
import assert from "node:assert/strict";
import { createRootsPresentation } from "../src/server/rootsPresentation.js";
import type { ProjectRuntime } from "../src/server/projectTypes.js";
import type { ChildRowSummary } from "../src/agentOverview/contract.js";

type FakeRoot = { chatId: string };

/** A structural runtime double for the read-model prune: the roots
 * presentation reads only facts.all and registry.get. */
function fakeRuntime(root: FakeRoot) {
  const facts = [{
    chatId: root.chatId,
    agentName: "demo-agent",
    cwd: "/work",
    ordinal: 1,
    pendingInteractions: [],
    state: { lifecycle: { phase: "ready" }, turn: { phase: "idle" }, creatingSession: false, turnIdentity: { status: "absent" } },
  }];
  const entries = new Map([[root.chatId, {
    chatId: root.chatId,
    agentName: "demo-agent",
    cwd: "/work",
    chat: {
      state: () => ({ background: [], lifecycle: { phase: "ready" }, turn: { phase: "idle" }, creatingSession: false }),
      queuedProjection: () => ({ count: 0, items: [] }),
      pendingInteractions: () => [],
      connectionIdentity: () => undefined,
      sessionTitle: () => undefined,
    },
  }]]);
  return {
    application: () => ({ facts: { all: () => facts }, registry: { get: (chatId: string) => entries.get(chatId) } }),
    titles: () => ({ titleOf: () => undefined }),
  } as unknown as Pick<ProjectRuntime, "application" | "titles">;
}

function childRow(childId: string, unread: boolean): ChildRowSummary {
  return {
    childId,
    title: childId,
    workStateTag: "running",
    errorTag: false,
    unread,
    needsInput: false,
    cancelPermitted: false,
    depth: 1,
    ancestorTitles: [],
    ancestorIds: [],
    hidden: false,
  };
}

describe("phase 56 child read model pruning (pure)", () => {
  it("prunes retired child keys with the live child set and never the root read states", () => {
    const presentation = createRootsPresentation({
      runtime: fakeRuntime({ chatId: "one" }),
      childRows: (_chatId, unreadOf) => [childRow("a", unreadOf("a"))],
    });

    presentation.noteAppend("one", 1, "root-message");
    presentation.noteChildAppend("one", "a", 1, "child-a-message");
    presentation.noteChildAppend("one", "b", 1, "child-b-message");
    const snapshot = presentation.snapshot() as {
      cards: readonly { children?: readonly ChildRowSummary[]; descendantSummary?: string }[];
    };
    const card = snapshot.cards[0]!;

    assert.equal(card.children?.[0]?.unread, true, "the live child row follows the read model");
    assert.equal(card.descendantSummary, "1 with new activity");
    assert.equal(presentation.childFirstUnseen("one", "a")?.itemId, "child-a-message");
    assert.equal(presentation.childFirstUnseen("one", "b"), undefined, "a retired child's read state is pruned");
    assert.equal(presentation.firstUnseen("one")?.itemId, "root-message", "the root read states survive the child prune");
  });
});
